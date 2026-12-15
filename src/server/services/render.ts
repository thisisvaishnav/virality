import { clipMetadataColumns } from "../db/clip-metadata-query.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  PAID_CLIP_RETENTION_DAYS,
  addDaysIso,
  computeRetentionMetrics
} from "../../shared/retention.js";
import {
  APPROVAL_STATUSES,
  CLIP_RESOLUTIONS,
  RENDER_STATUSES,
  type AspectRatio,
  type ClipAppearanceDto,
  type ClipDto,
  type ClipResolution,
  type ProjectClipsResultDto,
  type RenderBatchSummaryDto,
  type TranscriptCueDto
} from "../../shared/types.js";
import type {
  ClipMediaStoragePort,
  Clock,
  RenderPort,
  RenderClipInput
} from "../adapters/ports.js";
import {
  isUuid,
  pgNullableTimestampSchema,
  pgTimestampSchema,
  requirePg,
  runPgTransaction,
  toPgJsonValue,
  type PgSql
} from "../db/pg-client.js";
import type { AnalyticsService } from "./analytics.js";
import { AppError } from "./errors.js";
import type { LedgerService } from "./ledger.js";
import type { SourceService } from "./source.js";
import type { TrialService } from "./trial.js";
import type { WorkspaceService } from "./workspace.js";

const captionCueSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  text: z.string()
});

const appearanceSchema = z.object({
  captionStyle: z.string().min(1),
  fontFamily: z.string().min(1),
  primaryColor: z.string().min(1),
  accentColor: z.string().min(1)
});

const clipRowSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  workspace_id: z.string(),
  moment_id: z.string().nullable(),
  title: z.string(),
  start_sec: z.number(),
  end_sec: z.number(),
  caption_cues: z.unknown(),
  crop_offset_x: z.number(),
  appearance: z.unknown(),
  resolution: z.enum(CLIP_RESOLUTIONS),
  watermarked: z.boolean(),
  render_status: z.enum(RENDER_STATUSES),
  auto_retry_count: z.number(),
  render_error: z.string().nullable(),
  approval_status: z.enum(APPROVAL_STATUSES),
  media_url: z.string().nullable(),
  retention_expires_at: pgNullableTimestampSchema.optional(),
  created_at: pgTimestampSchema
});

const renderCountRowSchema = z.object({
  pending_cnt: z.coerce.number().nullable(),
  failed_cnt: z.coerce.number().nullable(),
  total_cnt: z.coerce.number()
});

const countRowSchema = z.object({
  cnt: z.coerce.number()
});

interface MomentCandidateRow {
  id: string;
  project_id: string;
  rank_order: number;
  start_sec: number;
  end_sec: number;
  summary: string;
  selected: boolean;
  is_weaker_candidate: boolean;
  transcript_excerpt: string;
}

function unwrapJson(raw: unknown): unknown {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw;
}

function parseJsonSafe<T>(raw: unknown, schema: z.ZodType<T>, fallback: T): T {
  const parsed = schema.safeParse(unwrapJson(raw));
  return parsed.success ? parsed.data : fallback;
}

export function toClipDto(raw: unknown, nowMs = Date.now()): ClipDto {
  const row = clipRowSchema.parse(raw);
  const captionCues = parseJsonSafe(row.caption_cues, z.array(captionCueSchema), []);
  const appearance = parseJsonSafe(row.appearance, appearanceSchema, {
    captionStyle: "bold_lime",
    fontFamily: "Geist",
    primaryColor: "#f8f8f0",
    accentColor: "#c5fa52"
  });
  const isReady = row.render_status === "ready";
  const retentionExpiresAt = row.retention_expires_at ?? null;
  const retentionMetrics = computeRetentionMetrics(retentionExpiresAt, nowMs);
  return {
    id: row.id,
    projectId: row.project_id,
    workspaceId: row.workspace_id,
    momentId: row.moment_id,
    title: row.title,
    startSec: row.start_sec,
    endSec: row.end_sec,
    durationSec: Math.max(0, Math.round(row.end_sec - row.start_sec)),
    captionCues,
    cropOffsetX: row.crop_offset_x,
    appearance,
    resolution: row.resolution,
    watermarked: row.watermarked,
    renderStatus: row.render_status,
    autoRetryCount: row.auto_retry_count,
    renderError: row.render_error,
    approvalStatus: row.approval_status,
    mediaUrl: isReady ? (row.media_url ?? `/api/clips/${row.id}/download`) : null,
    vttUrl: isReady ? `/api/clips/${row.id}/captions.vtt` : null,
    retentionExpiresAt,
    isExpired: retentionMetrics.isExpired,
    remainingDays: retentionMetrics.remainingDays,
    remainingHours: retentionMetrics.remainingHours,
    createdAt: row.created_at
  };
}

function summarizeClips(clips: ClipDto[]): RenderBatchSummaryDto {
  let queued = 0;
  let rendering = 0;
  let ready = 0;
  let failed = 0;
  for (const clip of clips) {
    if (clip.renderStatus === "queued") queued++;
    else if (clip.renderStatus === "rendering") rendering++;
    else if (clip.renderStatus === "ready") ready++;
    else if (clip.renderStatus === "failed") failed++;
  }
  return {
    total: clips.length,
    queued,
    rendering,
    ready,
    failed
  };
}

export interface UpdateClipInput {
  clipId: string;
  userId: string;
  title?: string;
  startSec?: number;
  endSec?: number;
  captionCues?: TranscriptCueDto[];
  cropOffsetX?: number;
  appearance?: Partial<ClipAppearanceDto>;
}

/**
 * Owns progressive per-clip rendering, single auto-retry + manual retry recovery,
 * 720p watermarked vs 1080p clean export rules, and post-render lightweight edits.
 */
type RenderSource = Awaited<ReturnType<SourceService["getProjectDetails"]>>["source"];
type YouTubeRenderDescriptor = NonNullable<RenderClipInput["youtubeSource"]>;
type ClipRenderWork = {
  clipId: string;
  userId: string;
  sourceId: string;
  aspectRatio: AspectRatio;
  allowAutoRetry: boolean;
  youtubeSource?: YouTubeRenderDescriptor;
};

export class RenderService {
  private readonly pg: PgSql | null;
  private readonly clock: Clock;
  private readonly renderPort: RenderPort;
  private readonly mediaStorage: ClipMediaStoragePort;
  private readonly sourceService: SourceService;
  private readonly ledger: LedgerService;
  private readonly analytics: AnalyticsService;
  private readonly trial: TrialService;
  private readonly workspaces?: WorkspaceService;
  private readonly activeTasks = new Set<Promise<void>>();
  private isClosed = false;
  private readonly renderAbort = new AbortController();

  constructor(
    pg: PgSql | null,
    clock: Clock,
    renderPort: RenderPort,
    mediaStorage: ClipMediaStoragePort,
    sourceService: SourceService,
    ledger: LedgerService,
    analytics: AnalyticsService,
    trial: TrialService,
    private readonly readSourceCues: (sourceId: string, language: string) => Promise<TranscriptCueDto[]>,
    workspaces?: WorkspaceService,
    private readonly stagedYouTubeRender = false
  ) {
    this.pg = pg;
    this.clock = clock;
    this.renderPort = renderPort;
    this.mediaStorage = mediaStorage;
    this.sourceService = sourceService;
    this.ledger = ledger;
    this.analytics = analytics;
    this.trial = trial;
    this.workspaces = workspaces;
  }

  shutdown(): void {
    this.isClosed = true;
    this.renderAbort.abort();
  }

  async waitForIdle(): Promise<void> {
    while (this.activeTasks.size > 0) {
      await Promise.allSettled(Array.from(this.activeTasks));
    }
  }

  /** Recover the previous worker's committed clip rows while holding the native lease. */
  async recoverInterruptedRenders(verifyOwner: () => Promise<void>): Promise<void> {
    const sql = requirePg(this.pg);
    const rows = await sql<Array<{ clip_id: string; user_id: string }>>`
      SELECT c.id AS clip_id, p.account_id AS user_id FROM clips c
      JOIN projects p ON p.id = c.project_id
      WHERE c.deleted_at IS NULL AND p.deleted_at IS NULL
        AND c.render_status IN ('queued', 'rendering')
      ORDER BY c.created_at, c.seq
    `;
    for (const row of rows) {
      if (this.isClosed) return;
      await verifyOwner();
      const project = await this.getOwnedClipContext(row.clip_id, row.user_id).catch((error: unknown) => {
        if (error instanceof AppError && [404, 410].includes(error.status)) return null;
        throw error;
      });
      if (!project) continue;
      await this.executeClipRender({
        clipId: row.clip_id, userId: row.user_id, sourceId: project.sourceId,
        aspectRatio: project.aspectRatio, allowAutoRetry: false,
        youtubeSource: this.describeYouTubeSource(project.source, project.language)
      });
    }
  }

  private async resolveOutputTierForUser(userId: string): Promise<{
    resolution: ClipResolution;
    watermarked: boolean;
  }> {
    if (!isUuid(userId)) {
      return { resolution: "720p", watermarked: true };
    }
    const sql = requirePg(this.pg);
    const rows = await sql<Array<{ plan: string }>>`
      SELECT plan FROM accounts WHERE id = ${userId} LIMIT 1
    `;
    const plan = rows[0]?.plan;
    if (plan === "pro" || plan === "agency") {
      return { resolution: "1080p", watermarked: false };
    }
    return { resolution: "720p", watermarked: true };
  }

  private buildInitialCues(
    cachedCues: TranscriptCueDto[],
    moment: MomentCandidateRow
  ): TranscriptCueDto[] {
    // Keep the original source timing for later edits. The renderer alone shifts
    // it into the final clip's clock; a boundary-touching cue has zero overlap.
    return cachedCues.filter((cue) =>
      cue.endSec > moment.start_sec && cue.startSec < moment.end_sec
    );
  }

  private describeYouTubeSource(source: RenderSource, language: string): YouTubeRenderDescriptor | undefined {
    return this.stagedYouTubeRender && source.kind === "youtube" && source.youtubeVideoId
      ? { videoId: source.youtubeVideoId, language } : undefined;
  }

  private async requireRenderSource(
    source: RenderSource, language: string, accountId: string, workspaceId: string
  ): Promise<YouTubeRenderDescriptor | undefined> {
    const youtube = this.describeYouTubeSource(source, language);
    if (!youtube) {
      await this.sourceService.assertMediaAvailable(source.id, accountId);
      return undefined;
    }
    if (!(await this.renderPort.authorizeYouTubeSource?.({
      sourceId: source.id, videoId: youtube.videoId, accountId, workspaceId
    }))) {
      throw new AppError(403, "YOUTUBE_NOT_PERMITTED", "This source is no longer approved for YouTube exports. Upload the original to continue.", {
        fallbackAction: "manual_upload"
      });
    }
    return youtube;
  }

  private async getOwnedClipContext(
    clipId: string,
    userId: string
  ): Promise<{
    clip: ClipDto;
    sourceId: string;
    sourceDurationSec: number;
    source: RenderSource;
    language: string;
    aspectRatio: AspectRatio;
    projectUserId: string;
  }> {
    if (!isUuid(clipId) || !isUuid(userId)) {
      throw new AppError(404, "CLIP_NOT_FOUND", "Clip not found.");
    }
    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT ${clipMetadataColumns(sql)}, p.account_id AS owner_user_id, p.source_id AS source_id
      FROM clips c
      JOIN projects p ON p.id = c.project_id
      WHERE c.id = ${clipId}
        AND p.account_id = ${userId}
        AND c.deleted_at IS NULL
        AND p.deleted_at IS NULL
      LIMIT 1
    `;
    const row = rows[0] as
      | (Record<string, unknown> & { owner_user_id: string; source_id: string })
      | undefined;

    if (!row) {
      throw new AppError(404, "CLIP_NOT_FOUND", "Clip not found.");
    }

    const clip = toClipDto(row, this.clock.now().getTime());
    const details = await this.sourceService.getProjectDetails(clip.projectId, userId);
    return {
      clip,
      sourceId: row.source_id,
      sourceDurationSec: details.source.durationSec,
      source: details.source,
      language: details.config.language,
      aspectRatio: details.config.aspectRatio,
      projectUserId: row.owner_user_id
    };
  }

  private async executeClipRender(input: ClipRenderWork): Promise<void> {
    if (this.isClosed || !this.pg || !isUuid(input.clipId)) return;
    const sql = this.pg;

    const loadClipRow = async (): Promise<ClipDto | null> => {
      if (this.isClosed) return null;
      try {
        const rows = await sql`
          SELECT ${clipMetadataColumns(sql)} FROM clips c
          WHERE c.id = ${input.clipId} AND c.deleted_at IS NULL LIMIT 1
        `;
        return rows[0] ? toClipDto(rows[0], this.clock.now().getTime()) : null;
      } catch {
        return null;
      }
    };

    const current = await loadClipRow();
    if (!current || this.isClosed) return;

    try {
      await sql`
        UPDATE clips
        SET render_status = 'rendering', render_error = NULL
        WHERE id = ${input.clipId}
      `;
    } catch {
      return;
    }

    const runAttempt = async (clip: ClipDto) => {
      try {
        return await this.renderPort.renderClip({
          clipId: clip.id,
          momentId: clip.momentId,
          sourceId: input.sourceId,
          accountId: input.userId,
          workspaceId: clip.workspaceId,
          title: clip.title,
          startSec: clip.startSec,
          endSec: clip.endSec,
          aspectRatio: input.aspectRatio,
          resolution: clip.resolution,
          watermarked: clip.watermarked,
          captionCues: clip.captionCues,
          cropOffsetX: clip.cropOffsetX,
          appearance: clip.appearance,
          ...(input.youtubeSource ? { youtubeSource: input.youtubeSource } : {}),
          signal: this.renderAbort.signal
        });
      } catch (err) {
        return {
          ok: false as const,
          reason:
            err instanceof Error ? err.message : "Render adapter failed unexpectedly."
        };
      }
    };

    let result = await runAttempt(current);
    let autoRetryCount = current.autoRetryCount;

    if (!result.ok && input.allowAutoRetry && !input.youtubeSource && !this.isClosed) {
      autoRetryCount += 1;
      try {
        await sql`
          UPDATE clips SET auto_retry_count = ${autoRetryCount} WHERE id = ${input.clipId}
        `;
      } catch {
        return;
      }
      result = await runAttempt(current);
    }

    if (this.isClosed) return;

    try {
      if (result.ok && input.youtubeSource) {
        const allowed = await this.renderPort.authorizeYouTubeSource?.({
          sourceId: input.sourceId, accountId: input.userId, workspaceId: current.workspaceId, videoId: input.youtubeSource.videoId
        }).catch(() => false);
        if (!allowed) result = { ok: false, reason: "The source is no longer approved for YouTube exports." };
      }
      if (result.ok) {
        const mediaUrl = `/api/clips/${input.clipId}/download`;
        const renderOutput = result;
        const shouldTrackFirstClip = await runPgTransaction(sql, async (tx) => {
          // Lock in the same clip → source order as project deletion.
          const [liveClip] = await tx<Array<{ id: string }>>`
            SELECT id FROM clips WHERE id = ${input.clipId} AND deleted_at IS NULL
              AND render_status = 'rendering' FOR UPDATE
          `;
          if (!liveClip) return false;
          const [liveSource] = await tx<Array<{ id: string }>>`
            SELECT id FROM sources WHERE id = ${input.sourceId} AND account_id = ${input.userId}
              AND workspace_id = ${current.workspaceId} AND deleted_at IS NULL AND status = 'ready'
              AND (retention_expires_at IS NULL OR retention_expires_at > ${this.clock.now().toISOString()}::timestamptz)
            FOR SHARE
          `;
          if (!liveSource) {
            await tx`
              UPDATE clips SET render_status = 'failed', render_error = 'Source media is no longer available.'
              WHERE id = ${input.clipId}
            `;
            return false;
          }
          const [updated] = await tx<Array<{ id: string }>>`
            UPDATE clips
            SET render_status = 'ready',
                auto_retry_count = ${autoRetryCount},
                render_error = NULL,
                media_url = ${mediaUrl},
                vtt_content = ${renderOutput.vttContent}
            WHERE id = ${input.clipId} AND deleted_at IS NULL AND render_status = 'rendering'
              AND (retention_expires_at IS NULL OR retention_expires_at > ${this.clock.now().toISOString()}::timestamptz)
              AND EXISTS (
                SELECT 1 FROM projects p WHERE p.id = clips.project_id AND p.account_id = ${input.userId}
                  AND p.source_id = ${input.sourceId} AND p.workspace_id = ${current.workspaceId} AND p.status NOT IN ('expired', 'deleted') AND p.deleted_at IS NULL
              )
            RETURNING id
          `;
          if (!updated) return false;
          await this.mediaStorage.putRenderedMedia(
            input.clipId,
            renderOutput.mediaBytes,
            tx
          );

          const alreadyTracked = await tx`
            SELECT 1 FROM analytics_events
            WHERE project_id = ${current.projectId}
              AND event_name = 'first_clip_rendered'
            LIMIT 1
          `;

          return !alreadyTracked[0];
        });

        if (shouldTrackFirstClip && !this.isClosed) {
          await this.analytics.track({
            userId: input.userId,
            workspaceId: current.workspaceId,
            projectId: current.projectId,
            eventName: "first_clip_rendered",
            properties: {
              clipId: current.id,
              resolution: current.resolution,
              watermarked: current.watermarked
            }
          });
        }
      } else {
        await sql`
          UPDATE clips
          SET render_status = 'failed',
              auto_retry_count = ${autoRetryCount},
              render_error = ${result.reason}
          WHERE id = ${input.clipId}
        `;

        if (!this.isClosed) {
          await this.analytics.track({
            userId: input.userId,
            workspaceId: current.workspaceId,
            projectId: current.projectId,
            eventName: "processing_failed",
            properties: {
              stage: "render",
              clipId: current.id,
              reason: result.reason
            }
          });
        }
      }

      if (this.isClosed) return;

      // One moment may have a standard export and a 4K variant. A failed
      // alternative must not count as a failed moment when one export succeeded.
      const countRows = await sql`
        WITH moments AS (
          SELECT bool_or(render_status = 'ready') AS ready,
                 bool_or(render_status IN ('queued', 'rendering')) AS pending,
                 bool_or(render_status = 'failed') AS failed
          FROM clips
          WHERE project_id = ${current.projectId} AND deleted_at IS NULL
          GROUP BY COALESCE(moment_id, id)
        )
        SELECT COUNT(*) FILTER (WHERE NOT ready AND pending)::int AS pending_cnt,
               COUNT(*) FILTER (WHERE NOT ready AND NOT pending AND failed)::int AS failed_cnt,
               COUNT(*)::int AS total_cnt
        FROM moments
      `;
      const counts = countRows[0] ? renderCountRowSchema.parse(countRows[0]) : undefined;

      if (
        counts &&
        (counts.pending_cnt ?? 0) === 0 &&
        (counts.failed_cnt ?? 0) > 0 &&
        counts.total_cnt > 0
      ) {
        await this.ledger.reconcileRenderBatchFailure({
          userId: input.userId,
          projectId: current.projectId,
          failedCount: counts.failed_cnt ?? 0,
          totalCount: counts.total_cnt
        });
      }
    } catch {
      // Ignore DB writes if closed during shutdown
    }
  }

  private scheduleClipRender(input: ClipRenderWork): void {
    const task = this.executeClipRender(input).finally(() => {
      this.activeTasks.delete(task);
    });
    this.activeTasks.add(task);
  }

  /**
   * Queues selected (or top N) candidate moments into `clips` rows and starts
   * progressive asynchronous rendering so completed clips surface immediately.
   */
  async startRenderBatch(input: {
    projectId: string;
    userId: string;
    momentIds?: string[];
    topN?: number;
    resolution?: "2160p";
  }): Promise<ProjectClipsResultDto> {
    await this.trial.assertProjectNotExpired(input.projectId, input.userId);
    const details = await this.sourceService.getProjectDetails(input.projectId, input.userId);
    await this.trial.assertSourceNotExpiredOrDeleted(details.source.id, input.userId);
    const youtubeSource = await this.requireRenderSource(
      details.source, details.config.language, input.userId, details.project.workspaceId
    );

    const tier = await this.resolveOutputTierForUser(input.userId);
    const requested4k = input.resolution === "2160p";
    if (requested4k && tier.watermarked) {
      throw new AppError(403, "TRIAL_UPGRADE_REQUIRED", "4K export requires Pro or Agency.", { feature: "resolution_1080p" });
    }
    if (requested4k && !this.renderPort.supports4k) {
      throw new AppError(503, "CLIP_4K_UNAVAILABLE", "4K export is not enabled on this worker.");
    }
    if (requested4k && (input.topN !== undefined || input.momentIds?.length !== 1)) {
      throw new AppError(400, "CLIP_4K_LIMIT", "Select exactly one moment to export in 4K.");
    }
    const sql = requirePg(this.pg);
    const latestJobRows = await sql<Array<{ id: string }>>`
      SELECT id
      FROM analysis_jobs
      WHERE project_id = ${input.projectId} AND account_id = ${input.userId}
      ORDER BY created_at DESC, seq DESC
      LIMIT 1
    `;
    const latestJob = latestJobRows[0];

    if (!latestJob) {
      throw new AppError(
        404,
        "ANALYSIS_NOT_FOUND",
        "Run moment analysis before rendering clips."
      );
    }

    const allMomentsRows = await sql`
      SELECT id, project_id, rank_order, start_sec, end_sec, summary,
             selected, is_weaker_candidate, transcript_excerpt
      FROM candidate_moments
      WHERE project_id = ${input.projectId} AND job_id = ${latestJob.id}
      ORDER BY is_weaker_candidate ASC, rank_order ASC
    `;
    const allMoments = allMomentsRows as unknown as MomentCandidateRow[];

    let targetMoments: MomentCandidateRow[];
    if (input.topN !== undefined) {
      await this.trial.assertRenderCountAllowed(input.userId, input.topN);
      const qualifying = allMoments.filter((m) => !m.is_weaker_candidate);
      targetMoments = qualifying.slice(0, Math.max(1, Math.min(20, input.topN)));
      const targetIds = targetMoments.map((m) => m.id).filter((id) => isUuid(id));

      await runPgTransaction(sql, async (tx) => {
        await tx`
          UPDATE candidate_moments
          SET selected = false
          WHERE project_id = ${input.projectId} AND job_id = ${latestJob.id}
        `;
        if (targetIds.length > 0) {
          await tx`
            UPDATE candidate_moments
            SET selected = true
            WHERE id = ANY(${targetIds}::uuid[])
          `;
        }
      });
    } else if (input.momentIds && input.momentIds.length > 0) {
      const requested = new Set(input.momentIds);
      targetMoments = allMoments.filter((m) => requested.has(m.id));
      if (targetMoments.length !== requested.size) {
        throw new AppError(
          404,
          "MOMENT_NOT_FOUND",
          "One or more selected moments were not found in this project."
        );
      }
    } else {
      targetMoments = allMoments.filter((m) => m.selected);
    }

    if (targetMoments.length === 0) {
      throw new AppError(
        400,
        "NO_MOMENTS_SELECTED",
        "Select at least one moment to render."
      );
    }

    await this.trial.assertRenderCountAllowed(input.userId, targetMoments.length);

    if (requested4k && targetMoments.some((moment) => moment.end_sec - moment.start_sec > 60)) {
      throw new AppError(400, "CLIP_4K_LIMIT", "4K exports are limited to 60 seconds.");
    }
    const resolution: ClipResolution = requested4k ? "2160p" : tier.resolution;
    const { watermarked } = tier;
    const cachedCues = await this.readSourceCues(details.source.id, details.config.language);
    const defaultAppearance: ClipAppearanceDto = {
      captionStyle: details.config.captionStyle,
      fontFamily: details.config.fontFamily,
      primaryColor: details.config.primaryColor,
      accentColor: details.config.accentColor
    };
    const now = this.clock.now();
    const nowIso = now.toISOString();
    const isTrial = await this.trial.isTrialUser(input.userId);
    const clipRetentionExpiresAt = isTrial
      ? details.project.expiresAt
      : addDaysIso(now, PAID_CLIP_RETENTION_DAYS);

    const queuedClipIds: string[] = [];

    await runPgTransaction(sql, async (tx) => {
      if (!isTrial && clipRetentionExpiresAt) {
        await tx`
          UPDATE projects
          SET clip_retention_expires_at = ${clipRetentionExpiresAt}
          WHERE id = ${input.projectId} AND account_id = ${input.userId}
        `;
      }

      for (const moment of targetMoments) {
        const existingRows = await tx<Array<{ id: string; render_status: string }>>`
          SELECT id, render_status FROM clips
          WHERE project_id = ${input.projectId}
            AND moment_id = ${moment.id}
            AND (resolution = '2160p') = ${requested4k}
            AND deleted_at IS NULL
          ORDER BY seq LIMIT 1
        `;
        const existing = existingRows[0];
        const cues = this.buildInitialCues(cachedCues, moment);

        // Keep the earlier render intact while a distinct 4K variant is made.
        if (requested4k && existing && existing.render_status !== "failed") continue;
        if (existing) {
          await tx`
            UPDATE clips
            SET title = ${moment.summary},
                start_sec = ${moment.start_sec},
                end_sec = ${moment.end_sec},
                caption_cues = ${tx.json(toPgJsonValue(cues))},
                resolution = ${resolution},
                watermarked = ${watermarked},
                render_status = 'queued',
                auto_retry_count = 0,
                render_error = NULL,
                media_url = NULL,
                vtt_content = NULL,
                retention_expires_at = COALESCE(retention_expires_at, ${clipRetentionExpiresAt})
            WHERE id = ${existing.id}
          `;
          await this.mediaStorage.deleteRenderedMedia(existing.id, tx);
          queuedClipIds.push(existing.id);
        } else {
          const clipId = randomUUID();
          await tx`
            INSERT INTO clips (
              id, project_id, workspace_id, moment_id, title,
              start_sec, end_sec, caption_cues, crop_offset_x, appearance,
              resolution, watermarked, render_status, auto_retry_count, render_error,
              approval_status, media_url, retention_expires_at, deleted_at, created_at
            ) VALUES (
              ${clipId},
              ${input.projectId},
              ${details.project.workspaceId},
              ${moment.id},
              ${moment.summary},
              ${moment.start_sec},
              ${moment.end_sec},
              ${tx.json(toPgJsonValue(cues))},
              0,
              ${tx.json(toPgJsonValue(defaultAppearance))},
              ${resolution},
              ${watermarked},
              'queued',
              0,
              NULL,
              'ready',
              NULL,
              ${clipRetentionExpiresAt},
              NULL,
              ${nowIso}
            )
          `;
          queuedClipIds.push(clipId);
        }
      }
    });

    for (const clipId of queuedClipIds) {
      this.scheduleClipRender({
        clipId,
        userId: input.userId,
        sourceId: details.source.id,
        aspectRatio: details.config.aspectRatio,
        allowAutoRetry: true, youtubeSource
      });
    }

    if (this.workspaces && !isTrial) {
      await this.workspaces.recordProjectRunObservation({
        workspaceId: details.project.workspaceId,
        projectId: details.project.id,
        userId: input.userId
      });
    }

    return await this.listProjectClips(input.projectId, input.userId);
  }

  async listProjectClips(
    projectId: string,
    userId: string
  ): Promise<ProjectClipsResultDto> {
    await this.sourceService.getProjectDetails(projectId, userId);
    const sql = requirePg(this.pg);

    const rows = await sql`
      SELECT ${clipMetadataColumns(sql)}
      FROM clips c
      LEFT JOIN candidate_moments m ON m.id = c.moment_id
      WHERE c.project_id = ${projectId} AND c.deleted_at IS NULL
      ORDER BY COALESCE(m.rank_order, 9999) ASC, c.created_at ASC, c.seq ASC
    `;

    const nowMs = this.clock.now().getTime();
    const clips = rows.map((row) => toClipDto(row, nowMs));
    return {
      projectId,
      clips,
      summary: summarizeClips(clips)
    };
  }

  async getClip(clipId: string, userId: string): Promise<{ clip: ClipDto }> {
    const { clip } = await this.getOwnedClipContext(clipId, userId);
    return { clip };
  }

  async updateClip(input: UpdateClipInput): Promise<{ clip: ClipDto }> {
    const { clip, sourceId, sourceDurationSec, source, language, aspectRatio, projectUserId } =
      await this.getOwnedClipContext(input.clipId, input.userId);

    await this.trial.assertClipNotExpired(clip.id, clip.projectId, input.userId);
    const youtubeSource = await this.requireRenderSource(source, language, input.userId, clip.workspaceId);
    await this.trial.assertClipEditAllowed({
      userId: input.userId,
      currentCropOffsetX: clip.cropOffsetX,
      nextCropOffsetX: input.cropOffsetX,
      currentAppearance: clip.appearance,
      nextAppearance: input.appearance
    });

    const nextTitle =
      input.title !== undefined && input.title.trim().length > 0
        ? input.title.trim()
        : clip.title;
    const nextStart = input.startSec ?? clip.startSec;
    const nextEnd = input.endSec ?? clip.endSec;

    if (!Number.isFinite(nextStart) || !Number.isFinite(nextEnd) || nextStart < 0 || nextEnd <= nextStart) {
      throw new AppError(
        400,
        "INVALID_BOUNDARIES",
        "Clip end time must be greater than start time."
      );
    }
    if (sourceDurationSec > 0 && nextEnd > sourceDurationSec) {
      throw new AppError(
        400,
        "INVALID_BOUNDARIES",
        `Clip end time cannot exceed source duration (${sourceDurationSec}s).`
      );
    }

    const nextCropOffsetX = input.cropOffsetX ?? clip.cropOffsetX;
    if (!Number.isFinite(nextCropOffsetX) || nextCropOffsetX < -50 || nextCropOffsetX > 50) {
      throw new AppError(
        400,
        "INVALID_CROP",
        "Crop horizontal offset must be between -50 and 50."
      );
    }

    const nextCues = input.captionCues ?? clip.captionCues;
    for (const cue of nextCues) {
      if (cue.startSec < 0 || cue.endSec <= cue.startSec || cue.text.trim().length === 0) {
        throw new AppError(
          400,
          "INVALID_CAPTIONS",
          "Each caption cue must have valid timing and non-empty text."
        );
      }
    }

    const nextAppearance: ClipAppearanceDto = {
      captionStyle: input.appearance?.captionStyle ?? clip.appearance.captionStyle,
      fontFamily: input.appearance?.fontFamily ?? clip.appearance.fontFamily,
      primaryColor: input.appearance?.primaryColor ?? clip.appearance.primaryColor,
      accentColor: input.appearance?.accentColor ?? clip.appearance.accentColor
    };

    const tier = await this.resolveOutputTierForUser(projectUserId);
    if (clip.resolution === "2160p" && tier.watermarked) {
      throw new AppError(403, "TRIAL_UPGRADE_REQUIRED", "Editing a 4K export requires Pro or Agency.", { feature: "resolution_1080p" });
    }
    if (clip.resolution === "2160p" && !this.renderPort.supports4k) {
      throw new AppError(503, "CLIP_4K_UNAVAILABLE", "4K export is not enabled on this worker.");
    }
    const resolution: ClipResolution = !tier.watermarked && clip.resolution === "2160p" ? "2160p" : tier.resolution;
    const { watermarked } = tier;
    if (resolution === "2160p" && nextEnd - nextStart > 60) {
      throw new AppError(400, "CLIP_4K_LIMIT", "4K exports are limited to 60 seconds.");
    }
    const sql = requirePg(this.pg);

    await sql`
      UPDATE clips
      SET title = ${nextTitle},
          start_sec = ${nextStart},
          end_sec = ${nextEnd},
          caption_cues = ${sql.json(toPgJsonValue(nextCues))},
          crop_offset_x = ${nextCropOffsetX},
          appearance = ${sql.json(toPgJsonValue(nextAppearance))},
          resolution = ${resolution},
          watermarked = ${watermarked},
          auto_retry_count = 0,
          render_error = NULL
      WHERE id = ${clip.id}
    `;

    await this.executeClipRender({
      clipId: clip.id,
      userId: input.userId,
      sourceId,
      aspectRatio,
      allowAutoRetry: true, youtubeSource
    });

    if (
      this.workspaces &&
      (input.startSec !== undefined ||
        input.endSec !== undefined ||
        input.cropOffsetX !== undefined ||
        input.appearance !== undefined)
    ) {
      await this.workspaces.markProjectAltered({
        projectId: clip.projectId,
        userId: input.userId,
        workspaceId: clip.workspaceId
      });
    }

    return await this.getClip(clip.id, input.userId);
  }

  async retryClip(clipId: string, userId: string): Promise<{ clip: ClipDto }> {
    const { clip, sourceId, source, language, aspectRatio } = await this.getOwnedClipContext(clipId, userId);
    await this.trial.assertClipNotExpired(clip.id, clip.projectId, userId);
    if (clip.resolution === "2160p") {
      await this.trial.assertDownloadOptionAllowed({ userId, requestedResolution: "2160p" });
      if (!this.renderPort.supports4k) {
        throw new AppError(503, "CLIP_4K_UNAVAILABLE", "4K export is not enabled on this worker.");
      }
    }
    const youtubeSource = await this.requireRenderSource(source, language, userId, clip.workspaceId);
    const sql = requirePg(this.pg);

    // A retry is a state transition, not a force re-encode. Only the caller
    // that claims a failed row can schedule native work for it.
    const [claimed] = await sql<Array<{ id: string }>>`
      UPDATE clips
      SET render_status = 'queued',
          render_error = NULL
      WHERE id = ${clip.id} AND render_status = 'failed' AND deleted_at IS NULL
      RETURNING id
    `;

    if (claimed) {
      this.scheduleClipRender({
        clipId: claimed.id,
        userId,
        sourceId,
        aspectRatio,
        allowAutoRetry: false, youtubeSource
      });
    }

    return await this.getClip(clip.id, userId);
  }

  async getClipDownload(
    clipId: string,
    userId: string,
    options?: {
      inline?: boolean;
      requestedResolution?: string;
      requestedClean?: boolean;
    }
  ): Promise<{
    clip: ClipDto;
    mediaBytes: Uint8Array;
  }> {
    const { clip } = await this.getOwnedClipContext(clipId, userId);
    await this.trial.assertClipNotExpired(clip.id, clip.projectId, userId);
    await this.trial.assertDownloadOptionAllowed({
      userId,
      requestedResolution: clip.resolution === "2160p" ? "2160p" : options?.requestedResolution,
      requestedClean: options?.requestedClean
    });

    if (clip.renderStatus !== "ready") {
      throw new AppError(
        409,
        "CLIP_NOT_READY",
        "Clip is not ready for download yet."
      );
    }

    if (options?.requestedResolution === "2160p" && clip.resolution !== "2160p") {
      throw new AppError(409, "CLIP_4K_NOT_RENDERED", "Render a 4K version before downloading it.");
    }
    const mediaBytes = await this.mediaStorage.getRenderedMedia(clip.id);
    if (!mediaBytes || mediaBytes.byteLength === 0) {
      throw new AppError(
        409,
        "CLIP_NOT_READY",
        "Rendered media bytes are missing for this clip."
      );
    }

    if (!options?.inline && (await this.trial.isTrialUser(userId))) {
      await this.analytics.track({
        userId,
        workspaceId: clip.workspaceId,
        projectId: clip.projectId,
        eventName: "trial_clip_downloaded",
        properties: {
          clipId: clip.id,
          resolution: clip.resolution,
          watermarked: clip.watermarked
        }
      });
    }

    return {
      clip,
      mediaBytes
    };
  }

  async getClipCaptions(clipId: string, userId: string): Promise<string> {
    const { clip } = await this.getOwnedClipContext(clipId, userId);
    await this.trial.assertClipNotExpired(clip.id, clip.projectId, userId);
    if (clip.renderStatus !== "ready") {
      throw new AppError(409, "CLIP_NOT_READY", "Clip captions are not ready yet.");
    }
    const sql = requirePg(this.pg);
    const rows = await sql<Array<{ vtt_content: string | null }>>`
      SELECT vtt_content FROM clips WHERE id = ${clip.id} LIMIT 1
    `;
    return rows[0]?.vtt_content ?? "WEBVTT\n";
  }

  async deleteClip(
    clipId: string,
    userId: string
  ): Promise<{
    ok: true;
    deleted: true;
    clipId: string;
    preservedPublishedPostsCount: number;
  }> {
    if (!isUuid(clipId) || !isUuid(userId)) {
      throw new AppError(404, "CLIP_NOT_FOUND", "Clip not found.");
    }
    const sql = requirePg(this.pg);

    const rows = await sql<Array<{ id: string }>>`
      SELECT c.id
      FROM clips c
      JOIN projects p ON p.id = c.project_id
      WHERE c.id = ${clipId}
        AND p.account_id = ${userId}
        AND c.deleted_at IS NULL
        AND p.deleted_at IS NULL
        AND p.status != 'deleted'
      LIMIT 1
    `;

    if (!rows[0]) {
      throw new AppError(404, "CLIP_NOT_FOUND", "Clip not found.");
    }

    const nowIso = this.clock.now().toISOString();
    const preservedPublishedPostsCount = await runPgTransaction(sql, async (tx) => {
      const publishedRows = await tx`
        SELECT COUNT(*)::int AS cnt
        FROM publish_jobs
        WHERE clip_id = ${clipId} AND status = 'published'
      `;
      const preserved = countRowSchema.parse(publishedRows[0]).cnt;

      await tx`
        DELETE FROM publish_jobs
        WHERE clip_id = ${clipId} AND status != 'published'
      `;

      await this.mediaStorage.deleteRenderedMedia(clipId, tx);
      await tx`
        UPDATE clips
        SET deleted_at = ${nowIso},
            media_url = NULL,
            vtt_content = NULL,
            caption_cues = '[]'::jsonb
        WHERE id = ${clipId}
      `;

      return preserved;
    });

    return {
      ok: true,
      deleted: true,
      clipId,
      preservedPublishedPostsCount
    };
  }
}
