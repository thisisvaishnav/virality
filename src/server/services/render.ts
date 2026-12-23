import { backgroundLayoutSchema, readBackgroundLayout } from "../adapters/background-layout.js";
import { clipMetadataColumns } from "../db/clip-metadata-query.js";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  defaultFramingTemplate,
  framingTemplateSchema,
  framingRenderSnapshotSchema,
  normalizeBannerText,
  normalizeFramingTemplate,
  type FramingTemplateV1
} from "../../shared/framing.js";
import {
  PAID_CLIP_RETENTION_DAYS,
  addDaysIso
} from "../../shared/retention.js";
import {
  type AspectRatio,
  type ClipAppearanceDto,
  type ClipDto,
  type ClipResolution,
  type ProjectClipsResultDto,
  type ProjectMomentsResultDto,
  type RenderBatchSummaryDto,
  type TranscriptCueDto
} from "../../shared/types.js";
import type {
  ClipMediaStoragePort,
  Clock,
  RenderPort,
  RenderClipInput,
  RenderClipOutput
} from "../adapters/ports.js";
import {
  isUuid,
  requirePg,
  runPgTransaction,
  toPgJsonValue,
  type PgSql
} from "../db/pg-client.js";
import { toClipDto } from "../db/clip-dto.js";
import type { AnalyticsService } from "./analytics.js";
import { AppError } from "./errors.js";
import type { LedgerService } from "./ledger.js";
import type { SourceService } from "./source.js";
import type { TrialService } from "./trial.js";
import type { WorkspaceService } from "./workspace.js";

const renderSnapshotSchema = framingRenderSnapshotSchema.extend({
  background: backgroundLayoutSchema.optional()
});
type FramingRenderSnapshot = z.infer<typeof renderSnapshotSchema>;

function readRenderSnapshot(raw: unknown): FramingRenderSnapshot | undefined {
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { return undefined; }
  }
  return renderSnapshotSchema.safeParse(raw).data;
}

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
  framingOverride?: FramingTemplateV1 | null;
  bannerText?: string | null;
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
  renderRevision: string;
  framingSnapshot?: FramingRenderSnapshot;
  youtubeSource?: YouTubeRenderDescriptor;
};

function renderKey(source: string, account: string, workspace: string, language: string, input: {
  startSec: number;
  endSec: number;
  resolution: ClipResolution;
  watermarked: boolean;
  aspectRatio: AspectRatio;
  cropOffsetX: number;
  captionCues: TranscriptCueDto[];
  appearance: ClipAppearanceDto;
  framingSnapshot?: FramingRenderSnapshot;
}): string {
  const { appearance, framingSnapshot } = input;
  return createHash("sha256").update(JSON.stringify([
    source, account, workspace, language, input.startSec, input.endSec, input.resolution,
    input.watermarked, input.aspectRatio, input.cropOffsetX,
    input.captionCues.map(({ startSec, endSec, text }) => [startSec, endSec, text]),
    [appearance.captionStyle, appearance.fontFamily, appearance.primaryColor, appearance.accentColor],
    framingSnapshot
      ? [
          framingSnapshot.framing.layout,
          framingSnapshot.framing.tracking,
          framingSnapshot.framing.regions.map((r) => [r.id, r.x, r.y, r.width, r.height]),
          framingSnapshot.captionEnabled,
          framingSnapshot.bannerEnabled,
          framingSnapshot.bannerText,
          ...(framingSnapshot.background
            ? [framingSnapshot.background, framingSnapshot.framing.regions.find((r) => r.id === "cam1")?.fit ?? null]
            : [])
        ]
      : null
  ])).digest("hex");
}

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
  private readonly runningRenders = new Map<string, AbortController>();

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
    await verifyOwner();
    // A crashed remote render may already have spent some of its transfer
    // budget. Never replay it with a fresh budget; allow an explicit new retry.
    await sql`
      UPDATE clips c
      SET render_status = CASE WHEN ${this.stagedYouTubeRender} AND s.kind = 'youtube' THEN 'failed' ELSE 'queued' END,
          render_error = CASE WHEN ${this.stagedYouTubeRender} AND s.kind = 'youtube'
            THEN 'The worker stopped during this export. Retry to start a new bounded export.' ELSE NULL END,
          render_revision = gen_random_uuid()
      FROM projects p JOIN sources s ON s.id = p.source_id AND s.account_id = p.account_id
      WHERE c.project_id = p.id AND c.deleted_at IS NULL AND p.deleted_at IS NULL AND c.render_status = 'rendering'
    `;
    await sql`UPDATE clips SET render_revision = gen_random_uuid()
      WHERE render_status = 'queued' AND deleted_at IS NULL AND render_revision IS NULL`;
    const rows = await sql<Array<{ clip_id: string; user_id: string; render_revision: string }>>`
      SELECT c.id AS clip_id, p.account_id AS user_id, c.render_revision FROM clips c
      JOIN projects p ON p.id = c.project_id
      WHERE c.deleted_at IS NULL AND p.deleted_at IS NULL AND c.render_status = 'queued'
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
        clipId: row.clip_id, userId: row.user_id, sourceId: project.sourceId, renderRevision: row.render_revision,
        aspectRatio: project.aspectRatio, allowAutoRetry: true, framingSnapshot: project.framingSnapshot,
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

  canPreviewYouTubeMoment(source: RenderSource): boolean {
    return Boolean(this.describeYouTubeSource(source, "auto") && this.renderPort.previewYouTubeMoment &&
      !source.isExpired && source.status === "ready");
  }

  canPreviewMoment(source: RenderSource): boolean {
    if (this.describeYouTubeSource(source, "auto")) return this.canPreviewYouTubeMoment(source);
    return Boolean(this.renderPort.previewStoredMoment && !source.isExpired && source.status === "ready");
  }

  async previewMoment(review: ProjectMomentsResultDto, momentId: string, userId: string, signal: AbortSignal) {
    const { source, project, config, job } = review;
    if (!this.canPreviewMoment(source)) {
      throw new AppError(409, "PREVIEW_UNAVAILABLE", "Video preview is unavailable. Export a clip or upload the original.");
    }
    const moment = [...review.moments, ...review.weakerMoments].find(candidate => candidate.id === momentId);
    if (!moment || job?.status !== "completed") {
      throw new AppError(404, "MOMENT_NOT_FOUND", "This moment is not available for preview.");
    }
    return this.previewSourceWindow({ source, project, userId, language: config.language,
      startSec: moment.startSec, endSec: Math.min(moment.startSec + 60, moment.endSec), signal });
  }

  async previewSourceWindow({ source, project, userId, language, startSec, endSec, signal }: {
    source: RenderSource; project: ProjectMomentsResultDto["project"]; userId: string; language: string;
    startSec: number; endSec: number; signal: AbortSignal;
  }) {
    if (!this.canPreviewMoment(source)) {
      throw new AppError(409, "PREVIEW_UNAVAILABLE", "Video preview is unavailable. Upload an accessible original or try again.");
    }
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec || endSec > source.durationSec || endSec - startSec > 60) {
      throw new AppError(400, "VALIDATION_ERROR", "Choose a valid source preview interval.");
    }
    await this.trial.assertProjectNotExpired(project.id, userId);
    await this.trial.assertSourceNotExpiredOrDeleted(source.id, userId);
    const youtube = await this.requireRenderSource(source, language, userId, project.workspaceId);
    const access = { sourceId: source.id, accountId: userId, workspaceId: project.workspaceId,
      language, startSec, endSec, signal };
    const result = youtube ? await this.renderPort.previewYouTubeMoment!({ ...access, videoId: youtube.videoId })
      : await this.renderPort.previewStoredMoment!(access);
    if (!result.ok) {
      const status = result.code === "budget_exceeded" ? 413 : result.code === "retryable" ? 503 : 422;
      throw new AppError(status, `PREVIEW_${result.code.toUpperCase()}`, result.message, { fallbackAction: "manual_upload" });
    }
    // Do not deliver bytes if retention or source permission changed in flight.
    await this.trial.assertProjectNotExpired(project.id, userId);
    await this.trial.assertSourceNotExpiredOrDeleted(source.id, userId);
    const current = await this.sourceService.getProjectAndSource(project.id, userId);
    if (current.project.workspaceId !== project.workspaceId || current.source.id !== source.id || !this.canPreviewMoment(current.source)) {
      throw new AppError(409, "PREVIEW_UNAVAILABLE", "The source is no longer available for preview.");
    }
    await this.requireRenderSource(current.source, language, userId, current.project.workspaceId);
    signal.throwIfAborted();
    return result.mediaBytes;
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
    projectConfig: Awaited<ReturnType<SourceService["getProjectDetails"]>>["config"];
    projectUserId: string;
    framingSnapshot?: FramingRenderSnapshot;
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
      projectConfig: details.config,
      projectUserId: row.owner_user_id,
      framingSnapshot: readRenderSnapshot(row.framing_snapshot)
    };
  }

  private async executeClipRender(input: ClipRenderWork): Promise<void> {
    if (this.isClosed || !this.pg || !isUuid(input.clipId)) return;
    const sql = this.pg;

    const revision = input.renderRevision;
    let current: ClipDto;
    try {
      const [claimed] = await sql`
        UPDATE clips c SET render_status = 'rendering', render_error = NULL
        WHERE c.id = ${input.clipId} AND c.render_revision = ${revision}
          AND c.render_status = 'queued' AND c.deleted_at IS NULL
        RETURNING ${clipMetadataColumns(sql)}
      `;
      if (!claimed || this.isClosed) return;
      current = toClipDto(claimed, this.clock.now().getTime());
    } catch { return; }

    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, this.renderAbort.signal]);
    this.runningRenders.set(input.clipId, abort);
    try {
      await this.runClaimedClip(input, current, signal);
    } finally {
      if (this.runningRenders.get(input.clipId) === abort) this.runningRenders.delete(input.clipId);
    }
  }

  private async runClaimedClip(input: ClipRenderWork, current: ClipDto, signal: AbortSignal): Promise<void> {
    const sql = requirePg(this.pg);
    const revision = input.renderRevision;
    let autoRetryCount = current.autoRetryCount;

    // A retry does not get a second worker deadline. Keep this inner
    // deadline separate from deletion/shutdown so it records a terminal failure.
    const deadline = AbortSignal.timeout(120_000);
    const attemptSignal = AbortSignal.any([signal, deadline]);
    const runAttempt = async (clip: ClipDto) => {
      try {
        const snapshot = input.framingSnapshot;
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
          ...(snapshot
            ? {
                framing: snapshot.framing,
                captionEnabled: snapshot.captionEnabled,
                bannerEnabled: snapshot.bannerEnabled,
                bannerText: snapshot.bannerText,
                background: snapshot.background
              }
            : {}),
          ...(input.youtubeSource ? { youtubeSource: input.youtubeSource } : {}),
          signal: attemptSignal,
          onTransferRetry: input.youtubeSource ? async () => {
            attemptSignal.throwIfAborted();
            const [live] = await sql`
              UPDATE clips SET auto_retry_count = auto_retry_count + 1
              WHERE id = ${input.clipId} AND render_revision = ${revision} AND deleted_at IS NULL
                AND render_status = 'rendering' RETURNING auto_retry_count
            `;
            if (!live) throw new Error("This export is no longer active.");
            autoRetryCount = Number(live.auto_retry_count);
          } : undefined
        });
      } catch (err) {
        return {
          ok: false as const,
          reason:
            err instanceof Error ? err.message : "Render adapter failed unexpectedly."
        };
      }
    };

    const [active] = await sql`
      SELECT 1 FROM sources s JOIN projects p ON p.source_id = s.id AND p.account_id = s.account_id
        JOIN clips c ON c.project_id = p.id AND c.workspace_id = p.workspace_id
      WHERE c.id = ${input.clipId} AND c.render_revision = ${revision} AND c.deleted_at IS NULL
        AND p.account_id = ${input.userId} AND p.workspace_id = ${current.workspaceId}
        AND p.deleted_at IS NULL AND p.status NOT IN ('expired', 'deleted')
        AND (p.expires_at IS NULL OR p.expires_at > ${this.clock.now().toISOString()}::timestamptz)
        AND s.id = ${input.sourceId} AND s.workspace_id = p.workspace_id
        AND s.status = 'ready' AND s.deleted_at IS NULL
        AND (s.retention_expires_at IS NULL OR s.retention_expires_at > ${this.clock.now().toISOString()}::timestamptz)
        AND (c.retention_expires_at IS NULL OR c.retention_expires_at > ${this.clock.now().toISOString()}::timestamptz)
    `.catch(() => []);
    let result: RenderClipOutput = active && !signal.aborted ? await runAttempt(current)
      : { ok: false as const, reason: "The clip source expired, was deleted, or is unavailable." };

    if (active && !result.ok && result.retryable !== false && input.allowAutoRetry && !input.youtubeSource && !attemptSignal.aborted) {
      autoRetryCount += 1;
      try {
        await sql`
          UPDATE clips SET auto_retry_count = ${autoRetryCount}
          WHERE id = ${input.clipId} AND render_revision = ${revision} AND deleted_at IS NULL
        `;
      } catch {
        return;
      }
      result = await runAttempt(current);
    }

    if (signal.aborted) return;
    if (deadline.aborted) result = { ok: false, reason: "The export exhausted its original time budget." };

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
              AND render_revision = ${revision} AND render_status = 'rendering' FOR UPDATE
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
                vtt_content = ${renderOutput.vttContent},
                framing_warnings = ${tx.json(toPgJsonValue(renderOutput.framingWarnings ?? []))},
                needs_rerender = false,
                framing_snapshot = COALESCE(${input.framingSnapshot ? tx.json(toPgJsonValue(input.framingSnapshot)) : null}::jsonb, framing_snapshot),
                framing_revision = COALESCE(${input.framingSnapshot?.framingRevision ?? null}::int, framing_revision)
            WHERE id = ${input.clipId} AND deleted_at IS NULL AND render_status = 'rendering'
              AND (retention_expires_at IS NULL OR retention_expires_at > ${this.clock.now().toISOString()}::timestamptz)
              AND EXISTS (
                SELECT 1 FROM projects p WHERE p.id = clips.project_id AND p.account_id = ${input.userId}
                  AND p.source_id = ${input.sourceId} AND p.workspace_id = ${current.workspaceId}
                  AND p.status NOT IN ('expired', 'deleted') AND p.deleted_at IS NULL
                  AND (p.expires_at IS NULL OR p.expires_at > ${this.clock.now().toISOString()}::timestamptz)
              )
            RETURNING id
          `;
          if (!updated) {
            await tx`UPDATE clips SET render_status = 'failed', render_error = 'The clip expired or was deleted.'
              WHERE id = ${input.clipId} AND render_revision = ${revision} AND deleted_at IS NULL`;
            return false;
          }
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
        const [failed] = await sql`
          UPDATE clips
          SET render_status = 'failed',
              auto_retry_count = ${autoRetryCount},
              render_error = ${result.reason}
          WHERE id = ${input.clipId} AND render_revision = ${revision} AND deleted_at IS NULL
            AND render_status = 'rendering' RETURNING id
        `;
        if (!failed) return;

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

      if (signal.aborted) return;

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

    const queued: Array<{ clipId: string; renderRevision: string; framingSnapshot: FramingRenderSnapshot }> = [];
    const projectFraming = details.config.framingTemplate
      ? normalizeFramingTemplate(details.config.framingTemplate)
      : defaultFramingTemplate("single", details.config.aspectRatio, "off");
    const projectCaptionEnabled = details.config.captionEnabled ?? true;
    const projectBannerEnabled =
      projectFraming.layout === "stacked" ? Boolean(details.config.bannerEnabled) : false;
    const projectFramingRevision = details.config.framingRevision ?? 1;

    await runPgTransaction(sql, async (tx) => {
      // All duplicate checks and enqueues for this authorized project share
      // one row lock, including simultaneous HTTP requests in other processes.
      await tx`SELECT id FROM projects WHERE id = ${input.projectId} AND account_id = ${input.userId} FOR UPDATE`;
      if (!isTrial && clipRetentionExpiresAt) {
        await tx`
          UPDATE projects
          SET clip_retention_expires_at = ${clipRetentionExpiresAt}
          WHERE id = ${input.projectId} AND account_id = ${input.userId}
        `;
      }

      for (const moment of targetMoments) {
        const [standard] = requested4k ? await tx`
          SELECT ${clipMetadataColumns(tx)} FROM clips c
          WHERE c.project_id = ${input.projectId} AND c.moment_id = ${moment.id}
            AND c.resolution <> '2160p' AND c.deleted_at IS NULL
          ORDER BY c.seq DESC LIMIT 1
        ` : [];
        const edited = standard ? toClipDto(standard, now.getTime()) : undefined;
        const startSec = edited?.startSec ?? moment.start_sec;
        const endSec = edited?.endSec ?? moment.end_sec;
        if (requested4k && endSec - startSec > 60) {
          throw new AppError(400, "CLIP_4K_LIMIT", "4K exports are limited to 60 seconds.");
        }
        const cues = edited?.captionCues ?? this.buildInitialCues(cachedCues, moment);
        const cropOffsetX = edited?.cropOffsetX ?? 0;
        const appearance = edited?.appearance ?? defaultAppearance;
        const effectiveFraming = edited?.framingOverride ?? projectFraming;
        const bannerEnabled = effectiveFraming.layout === "stacked" ? projectBannerEnabled : false;
        const bannerText = bannerEnabled
          ? normalizeBannerText(edited?.bannerText ?? moment.summary)
          : null;
        const framingSnapshot: FramingRenderSnapshot = {
          framing: effectiveFraming,
          captionEnabled: projectCaptionEnabled,
          bannerEnabled,
          bannerText,
          framingRevision: projectFramingRevision,
          background: readBackgroundLayout(details.config)
        };
        const key = renderKey(details.source.id, input.userId, details.project.workspaceId, details.config.language, {
          startSec, endSec, resolution, watermarked, aspectRatio: details.config.aspectRatio,
          cropOffsetX, captionCues: cues, appearance, framingSnapshot
        });
        const [existing] = await tx<Array<{ id: string; render_status: string }>>`
          SELECT id, render_status FROM clips
          WHERE project_id = ${input.projectId} AND render_key = ${key} AND deleted_at IS NULL
          ORDER BY (render_status = 'failed') ASC, seq DESC LIMIT 1
        `;
        if (existing && existing.render_status !== 'failed') continue;
        const renderRevision = randomUUID();
        const clipId = existing?.id ?? randomUUID();
        if (existing) {
          await tx`
            UPDATE clips SET render_status = 'queued', render_revision = ${renderRevision}, auto_retry_count = 0,
              render_error = NULL, media_url = NULL, vtt_content = NULL, retention_expires_at = ${clipRetentionExpiresAt},
              framing_snapshot = ${tx.json(toPgJsonValue(framingSnapshot))},
              framing_revision = ${projectFramingRevision},
              banner_text = ${bannerText},
              needs_rerender = false
            WHERE id = ${clipId}
          `;
          await this.mediaStorage.deleteRenderedMedia(clipId, tx);
        } else {
          await tx`
            INSERT INTO clips (
              id, project_id, workspace_id, moment_id, title, start_sec, end_sec, caption_cues, crop_offset_x, appearance,
              resolution, watermarked, render_status, auto_retry_count, approval_status, retention_expires_at, created_at,
              render_key, render_revision, framing_snapshot, framing_revision, banner_text, needs_rerender
            ) VALUES (
              ${clipId}, ${input.projectId}, ${details.project.workspaceId}, ${moment.id}, ${edited?.title ?? moment.summary},
              ${startSec}, ${endSec}, ${tx.json(toPgJsonValue(cues))}, ${cropOffsetX}, ${tx.json(toPgJsonValue(appearance))},
              ${resolution}, ${watermarked}, 'queued', 0, 'ready', ${clipRetentionExpiresAt}, ${nowIso},
              ${key}, ${renderRevision}, ${tx.json(toPgJsonValue(framingSnapshot))}, ${projectFramingRevision}, ${bannerText}, false
            )
          `;
        }
        queued.push({ clipId, renderRevision, framingSnapshot });
      }
    });

    for (const item of queued) {
      this.scheduleClipRender({
        ...item, userId: input.userId, sourceId: details.source.id, aspectRatio: details.config.aspectRatio,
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
    const { clip, sourceId, sourceDurationSec, source, language, aspectRatio, projectConfig, projectUserId } =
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

    let nextFramingOverride: FramingTemplateV1 | null = clip.framingOverride ?? null;
    if (input.framingOverride === null) {
      nextFramingOverride = null;
    } else if (input.framingOverride !== undefined) {
      const parsedFraming = framingTemplateSchema.safeParse(input.framingOverride);
      if (!parsedFraming.success) {
        throw new AppError(
          400,
          "INVALID_FRAMING",
          parsedFraming.error.issues[0]?.message ?? "Invalid clip framing override."
        );
      }
      const reference = parsedFraming.data.referenceFrame;
      if (reference && (reference.sourceId !== sourceId || reference.timestampSec >= sourceDurationSec)) {
        throw new AppError(400, "INVALID_REFERENCE_FRAME", "The reference frame must belong to the selected source and be inside its duration.");
      }
      nextFramingOverride = normalizeFramingTemplate(parsedFraming.data);
    }

    const effectiveFraming =
      nextFramingOverride ??
      (projectConfig.framingTemplate
        ? normalizeFramingTemplate(projectConfig.framingTemplate)
        : defaultFramingTemplate("single", aspectRatio, "off"));
    const nextCaptionEnabled = projectConfig.captionEnabled ?? true;
    const nextBannerEnabled =
      effectiveFraming.layout === "stacked" ? Boolean(projectConfig.bannerEnabled) : false;
    const nextBannerText =
      input.bannerText !== undefined
        ? normalizeBannerText(input.bannerText)
        : normalizeBannerText(clip.bannerText ?? clip.title);
    const nextFramingRevision = projectConfig.framingRevision ?? 1;
    const framingSnapshot: FramingRenderSnapshot = {
      framing: effectiveFraming,
      captionEnabled: nextCaptionEnabled,
      bannerEnabled: nextBannerEnabled,
      bannerText: nextBannerEnabled ? nextBannerText : null,
      framingRevision: nextFramingRevision,
      background: readBackgroundLayout(projectConfig)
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

    const renderRevision = randomUUID();
    const key = renderKey(sourceId, input.userId, clip.workspaceId, language, {
      startSec: nextStart, endSec: nextEnd, resolution, watermarked, aspectRatio,
      cropOffsetX: nextCropOffsetX, captionCues: nextCues, appearance: nextAppearance,
      framingSnapshot
    });
    const prior = this.runningRenders.get(clip.id);
    const [changed] = await sql`
      UPDATE clips
      SET title = ${nextTitle}, start_sec = ${nextStart}, end_sec = ${nextEnd},
          caption_cues = ${sql.json(toPgJsonValue(nextCues))}, crop_offset_x = ${nextCropOffsetX},
          appearance = ${sql.json(toPgJsonValue(nextAppearance))}, resolution = ${resolution},
          watermarked = ${watermarked}, auto_retry_count = 0, render_error = NULL, render_status = 'queued',
          framing_override = ${nextFramingOverride ? sql.json(toPgJsonValue(nextFramingOverride)) : null},
          banner_text = ${nextBannerText},
          framing_snapshot = ${sql.json(toPgJsonValue(framingSnapshot))},
          framing_revision = ${nextFramingRevision},
          needs_rerender = false,
          render_key = ${key}, render_revision = ${renderRevision}
      WHERE id = ${clip.id} AND deleted_at IS NULL
        AND (render_key IS DISTINCT FROM ${key} OR render_status = 'failed' OR needs_rerender = true)
      RETURNING id
    `;
    if (!changed) {
      if (input.title !== undefined && nextTitle !== clip.title) {
        await sql`UPDATE clips SET title = ${nextTitle} WHERE id = ${clip.id} AND deleted_at IS NULL`;
      }
      return await this.getClip(clip.id, input.userId);
    }
    prior?.abort();

    await this.executeClipRender({
      clipId: clip.id,
      userId: input.userId,
      sourceId,
      aspectRatio,
      renderRevision,
      allowAutoRetry: true,
      framingSnapshot,
      youtubeSource
    });

    if (
      this.workspaces &&
      (input.startSec !== undefined ||
        input.endSec !== undefined ||
        input.cropOffsetX !== undefined ||
        input.framingOverride !== undefined ||
        input.bannerText !== undefined ||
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

  async rerenderClip(clipId: string, userId: string): Promise<{ clip: ClipDto }> {
    const { clip, sourceId, source, language, aspectRatio, projectConfig } =
      await this.getOwnedClipContext(clipId, userId);
    await this.trial.assertClipNotExpired(clip.id, clip.projectId, userId);
    if (clip.resolution === "2160p") {
      await this.trial.assertDownloadOptionAllowed({ userId, requestedResolution: "2160p" });
      if (!this.renderPort.supports4k) {
        throw new AppError(503, "CLIP_4K_UNAVAILABLE", "4K export is not enabled on this worker.");
      }
    }
    const youtubeSource = await this.requireRenderSource(source, language, userId, clip.workspaceId);
    const effectiveFraming =
      clip.framingOverride ??
      (projectConfig.framingTemplate
        ? normalizeFramingTemplate(projectConfig.framingTemplate)
        : defaultFramingTemplate("single", aspectRatio, "off"));
    const bannerEnabled =
      effectiveFraming.layout === "stacked" ? Boolean(projectConfig.bannerEnabled) : false;
    const bannerText = bannerEnabled
      ? normalizeBannerText(clip.bannerText ?? clip.title)
      : null;
    const framingRevision = projectConfig.framingRevision ?? 1;
    const framingSnapshot: FramingRenderSnapshot = {
      framing: effectiveFraming,
      captionEnabled: projectConfig.captionEnabled ?? true,
      bannerEnabled,
      bannerText,
      framingRevision,
      background: readBackgroundLayout(projectConfig)
    };
    const nextAppearance: ClipAppearanceDto = {
      captionStyle: projectConfig.captionStyle,
      fontFamily: projectConfig.fontFamily,
      primaryColor: projectConfig.primaryColor,
      accentColor: projectConfig.accentColor
    };
    const key = renderKey(sourceId, userId, clip.workspaceId, language, {
      startSec: clip.startSec,
      endSec: clip.endSec,
      resolution: clip.resolution,
      watermarked: clip.watermarked,
      aspectRatio,
      cropOffsetX: clip.cropOffsetX,
      captionCues: clip.captionCues,
      appearance: nextAppearance,
      framingSnapshot
    });
    const renderRevision = randomUUID();
    const sql = requirePg(this.pg);
    await sql`
      UPDATE clips
      SET render_status = 'queued',
          render_error = NULL,
          auto_retry_count = 0,
          appearance = ${sql.json(toPgJsonValue(nextAppearance))},
          framing_snapshot = ${sql.json(toPgJsonValue(framingSnapshot))},
          framing_revision = ${framingRevision},
          banner_text = ${bannerText},
          needs_rerender = false,
          render_key = ${key},
          render_revision = ${renderRevision}
      WHERE id = ${clip.id} AND deleted_at IS NULL
    `;
    this.scheduleClipRender({
      clipId: clip.id,
      userId,
      sourceId,
      aspectRatio,
      renderRevision,
      allowAutoRetry: true,
      framingSnapshot,
      youtubeSource
    });
    return await this.getClip(clip.id, userId);
  }

  async retryClip(clipId: string, userId: string): Promise<{ clip: ClipDto }> {
    const { clip, sourceId, source, language, aspectRatio, framingSnapshot } = await this.getOwnedClipContext(clipId, userId);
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
    const renderRevision = randomUUID();
    const [claimed] = await sql<Array<{ id: string }>>`
      UPDATE clips
      SET render_status = 'queued', render_error = NULL, render_revision = ${renderRevision}
      WHERE id = ${clip.id} AND render_status = 'failed' AND deleted_at IS NULL
      RETURNING id
    `;

    const retrySnapshot: FramingRenderSnapshot | undefined = framingSnapshot ?? (clip.effectiveFraming
      ? {
          framing: clip.effectiveFraming,
          captionEnabled: clip.captionEnabled ?? true,
          bannerEnabled: clip.bannerEnabled ?? false,
          bannerText: clip.bannerText ?? null,
          framingRevision: clip.framingRevision ?? 1
        }
      : undefined);

    if (claimed) {
      this.scheduleClipRender({
        clipId: claimed.id,
        userId,
        sourceId,
        aspectRatio,
        renderRevision,
        allowAutoRetry: false,
        framingSnapshot: retrySnapshot,
        youtubeSource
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

    if (!options?.inline) {
      await this.analytics.track({
        userId,
        workspaceId: clip.workspaceId,
        projectId: clip.projectId,
        eventName: "clip_exported",
        properties: {
          clipId: clip.id,
          layout: clip.effectiveFraming?.layout ?? "single",
          captionEnabled: clip.captionEnabled ?? true,
          bannerEnabled: clip.bannerEnabled ?? false,
          resolution: clip.resolution,
          watermarked: clip.watermarked
        }
      });
      if (await this.trial.isTrialUser(userId)) {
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
            render_status = CASE WHEN render_status IN ('queued', 'rendering') THEN 'failed' ELSE render_status END,
            render_error = CASE WHEN render_status IN ('queued', 'rendering') THEN 'Export cancelled.' ELSE render_error END,
            media_url = NULL,
            vtt_content = NULL,
            caption_cues = '[]'::jsonb
        WHERE id = ${clipId}
      `;

      return preserved;
    });

    this.runningRenders.get(clipId)?.abort();

    return {
      ok: true,
      deleted: true,
      clipId,
      preservedPublishedPostsCount
    };
  }
}
