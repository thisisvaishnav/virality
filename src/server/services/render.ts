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
import type { Clock, RenderPort } from "../adapters/ports.js";
import { runInTransaction, type AppDatabase } from "../db/database.js";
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
  caption_cues_json: z.string(),
  crop_offset_x: z.number(),
  appearance_json: z.string(),
  resolution: z.enum(CLIP_RESOLUTIONS),
  watermarked: z.number(),
  render_status: z.enum(RENDER_STATUSES),
  auto_retry_count: z.number(),
  render_error: z.string().nullable(),
  approval_status: z.enum(APPROVAL_STATUSES),
  media_url: z.string().nullable(),
  vtt_content: z.string().nullable().optional(),
  retention_expires_at: z.string().nullable().optional(),
  created_at: z.string()
});

interface MomentCandidateRow {
  id: string;
  project_id: string;
  rank_order: number;
  start_sec: number;
  end_sec: number;
  summary: string;
  selected: number;
  is_weaker_candidate: number;
  transcript_excerpt: string;
}

function parseJsonSafe<T>(raw: string, schema: z.ZodType<T>, fallback: T): T {
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

export function toClipDto(raw: unknown, nowMs = Date.now()): ClipDto {
  const row = clipRowSchema.parse(raw);
  const captionCues = parseJsonSafe(row.caption_cues_json, z.array(captionCueSchema), []);
  const appearance = parseJsonSafe(row.appearance_json, appearanceSchema, {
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
    watermarked: row.watermarked === 1,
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
export class RenderService {
  private readonly db: AppDatabase;
  private readonly clock: Clock;
  private readonly renderPort: RenderPort;
  private readonly sourceService: SourceService;
  private readonly ledger: LedgerService;
  private readonly analytics: AnalyticsService;
  private readonly trial: TrialService;
  private readonly workspaces?: WorkspaceService;
  private readonly activeTasks = new Set<Promise<void>>();
  private isClosed = false;

  constructor(
    db: AppDatabase,
    clock: Clock,
    renderPort: RenderPort,
    sourceService: SourceService,
    ledger: LedgerService,
    analytics: AnalyticsService,
    trial: TrialService,
    workspaces?: WorkspaceService
  ) {
    this.db = db;
    this.clock = clock;
    this.renderPort = renderPort;
    this.sourceService = sourceService;
    this.ledger = ledger;
    this.analytics = analytics;
    this.trial = trial;
    this.workspaces = workspaces;
  }

  shutdown(): void {
    this.isClosed = true;
  }

  private resolveOutputTierForUser(userId: string): {
    resolution: ClipResolution;
    watermarked: boolean;
  } {
    const row = this.db
      .prepare(`SELECT plan FROM users WHERE id = ?`)
      .get(userId) as { plan: string } | undefined;
    if (row?.plan === "pro" || row?.plan === "agency") {
      return { resolution: "1080p", watermarked: false };
    }
    return { resolution: "720p", watermarked: true };
  }

  private getCachedCues(sourceId: string, language: string): TranscriptCueDto[] {
    const row = this.db
      .prepare(
        `SELECT cues_json FROM cached_transcripts
         WHERE source_id = ? AND language = ?
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(sourceId, language) as { cues_json: string } | undefined;
    if (!row) return [];
    return parseJsonSafe(row.cues_json, z.array(captionCueSchema), []);
  }

  private buildInitialCues(
    cachedCues: TranscriptCueDto[],
    moment: MomentCandidateRow
  ): TranscriptCueDto[] {
    const overlapping = cachedCues.filter(
      (cue) => cue.endSec >= moment.start_sec && cue.startSec <= moment.end_sec
    );
    if (overlapping.length > 0) {
      return overlapping.map((cue) => ({
        startSec: Math.max(moment.start_sec, cue.startSec),
        endSec: Math.min(moment.end_sec, Math.max(moment.start_sec + 1, cue.endSec)),
        text: cue.text
      }));
    }
    return [
      {
        startSec: moment.start_sec,
        endSec: moment.end_sec,
        text: moment.transcript_excerpt || moment.summary
      }
    ];
  }

  private async getOwnedClipContext(clipId: string, userId: string): Promise<{
    clip: ClipDto;
    sourceId: string;
    sourceDurationSec: number;
    aspectRatio: AspectRatio;
    projectUserId: string;
  }> {
    const row = this.db
      .prepare(
        `SELECT c.*, p.user_id AS owner_user_id, p.source_id AS source_id
         FROM clips c
         JOIN projects p ON p.id = c.project_id
         WHERE c.id = ? AND p.user_id = ? AND c.deleted_at IS NULL AND p.deleted_at IS NULL`
      )
      .get(clipId, userId) as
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
      aspectRatio: details.config.aspectRatio,
      projectUserId: row.owner_user_id
    };
  }

  private async executeClipRender(input: {
    clipId: string;
    userId: string;
    sourceId: string;
    aspectRatio: AspectRatio;
    allowAutoRetry: boolean;
  }): Promise<void> {
    if (this.isClosed) return;

    const loadClipRow = () => {
      if (this.isClosed) return null;
      try {
        const raw = this.db
          .prepare(`SELECT * FROM clips WHERE id = ? AND deleted_at IS NULL`)
          .get(input.clipId);
        return raw ? toClipDto(raw, this.clock.now().getTime()) : null;
      } catch {
        return null;
      }
    };

    const current = loadClipRow();
    if (!current) return;

    try {
      this.db
        .prepare(
          `UPDATE clips SET render_status = 'rendering', render_error = NULL WHERE id = ?`
        )
        .run(input.clipId);
    } catch {
      return;
    }

    const runAttempt = async (clip: ClipDto) => {
      try {
        return await this.renderPort.renderClip({
          clipId: clip.id,
          momentId: clip.momentId,
          sourceId: input.sourceId,
          title: clip.title,
          startSec: clip.startSec,
          endSec: clip.endSec,
          aspectRatio: input.aspectRatio,
          resolution: clip.resolution,
          watermarked: clip.watermarked,
          captionCues: clip.captionCues,
          cropOffsetX: clip.cropOffsetX,
          appearance: clip.appearance
        });
      } catch (err) {
        return {
          ok: false as const,
          reason: err instanceof Error ? err.message : "Render adapter failed unexpectedly."
        };
      }
    };

    let result = await runAttempt(current);
    let autoRetryCount = current.autoRetryCount;

    if (!result.ok && input.allowAutoRetry && !this.isClosed) {
      autoRetryCount += 1;
      try {
        this.db
          .prepare(`UPDATE clips SET auto_retry_count = ? WHERE id = ?`)
          .run(autoRetryCount, input.clipId);
      } catch {
        return;
      }
      result = await runAttempt(current);
    }

    if (this.isClosed) return;

    try {
      if (result.ok) {
        const mediaUrl = `/api/clips/${input.clipId}/download`;
        const shouldTrackFirstClip = runInTransaction(this.db, () => {
          this.db
            .prepare(
              `UPDATE clips
               SET render_status = 'ready',
                   auto_retry_count = ?,
                   render_error = NULL,
                   media_url = ?,
                   media_bytes = ?,
                   vtt_content = ?
               WHERE id = ?`
            )
            .run(
              autoRetryCount,
              mediaUrl,
              result.mediaBytes,
              result.vttContent,
              input.clipId
            );

          const alreadyTracked = this.db
            .prepare(
              `SELECT 1 FROM analytics_events
               WHERE project_id = ? AND event_name = 'first_clip_rendered'
               LIMIT 1`
            )
            .get(current.projectId);

          return !alreadyTracked;
        });

        if (shouldTrackFirstClip) {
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
        this.db
          .prepare(
            `UPDATE clips
             SET render_status = 'failed',
                 auto_retry_count = ?,
                 render_error = ?
             WHERE id = ?`
          )
          .run(autoRetryCount, result.reason, input.clipId);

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

      // Check if batch reached terminal state and reconcile partial/full render failures fairly
      const counts = this.db
        .prepare(
          `SELECT
             SUM(CASE WHEN render_status IN ('queued', 'rendering') THEN 1 ELSE 0 END) AS pending_cnt,
             SUM(CASE WHEN render_status = 'failed' THEN 1 ELSE 0 END) AS failed_cnt,
             COUNT(*) AS total_cnt
           FROM clips
           WHERE project_id = ? AND deleted_at IS NULL`
        )
        .get(current.projectId) as
        | { pending_cnt: number | null; failed_cnt: number | null; total_cnt: number }
        | undefined;

      if (
        counts &&
        (counts.pending_cnt ?? 0) === 0 &&
        (counts.failed_cnt ?? 0) > 0 &&
        counts.total_cnt > 0
      ) {
        this.ledger.reconcileRenderBatchFailure({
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

  private scheduleClipRender(input: {
    clipId: string;
    userId: string;
    sourceId: string;
    aspectRatio: AspectRatio;
    allowAutoRetry: boolean;
  }): void {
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
  }): Promise<ProjectClipsResultDto> {
    await this.trial.assertProjectNotExpired(input.projectId, input.userId);
    const details = await this.sourceService.getProjectDetails(input.projectId, input.userId);
    await this.trial.assertSourceNotExpiredOrDeleted(details.source.id, input.userId);
    const latestJob = this.db
      .prepare(
        `SELECT id FROM analysis_jobs
         WHERE project_id = ? AND user_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT 1`
      )
      .get(input.projectId, input.userId) as { id: string } | undefined;

    if (!latestJob) {
      throw new AppError(
        404,
        "ANALYSIS_NOT_FOUND",
        "Run moment analysis before rendering clips."
      );
    }

    const allMoments = this.db
      .prepare(
        `SELECT id, project_id, rank_order, start_sec, end_sec, summary, selected, is_weaker_candidate, transcript_excerpt
         FROM candidate_moments
         WHERE project_id = ? AND job_id = ?
         ORDER BY is_weaker_candidate ASC, rank_order ASC`
      )
      .all(input.projectId, latestJob.id) as unknown as MomentCandidateRow[];

    let targetMoments: MomentCandidateRow[];
    if (input.topN !== undefined) {
      await this.trial.assertRenderCountAllowed(input.userId, input.topN);
      const qualifying = allMoments.filter((m) => m.is_weaker_candidate === 0);
      targetMoments = qualifying.slice(0, Math.max(1, Math.min(20, input.topN)));
      const targetSet = new Set(targetMoments.map((m) => m.id));
      runInTransaction(this.db, () => {
        this.db
          .prepare(
            `UPDATE candidate_moments SET selected = 0 WHERE project_id = ? AND job_id = ?`
          )
          .run(input.projectId, latestJob.id);
        const selectStmt = this.db.prepare(
          `UPDATE candidate_moments SET selected = 1 WHERE id = ?`
        );
        for (const id of targetSet) {
          selectStmt.run(id);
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
      targetMoments = allMoments.filter((m) => m.selected === 1);
    }

    if (targetMoments.length === 0) {
      throw new AppError(
        400,
        "NO_MOMENTS_SELECTED",
        "Select at least one moment to render."
      );
    }

    await this.trial.assertRenderCountAllowed(input.userId, targetMoments.length);

    const { resolution, watermarked } = this.resolveOutputTierForUser(input.userId);
    const cachedCues = this.getCachedCues(details.source.id, details.config.language);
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

    runInTransaction(this.db, () => {
      if (!isTrial && clipRetentionExpiresAt) {
        this.db
          .prepare(
            `UPDATE projects
             SET clip_retention_expires_at = ?
             WHERE id = ? AND user_id = ?`
          )
          .run(clipRetentionExpiresAt, input.projectId, input.userId);
      }

      for (const moment of targetMoments) {
        const existing = this.db
          .prepare(
            `SELECT id FROM clips
             WHERE project_id = ? AND moment_id = ? AND deleted_at IS NULL
             LIMIT 1`
          )
          .get(input.projectId, moment.id) as { id: string } | undefined;

        const cues = this.buildInitialCues(cachedCues, moment);

        if (existing) {
          this.db
            .prepare(
              `UPDATE clips
               SET title = ?,
                   start_sec = ?,
                   end_sec = ?,
                   caption_cues_json = ?,
                   resolution = ?,
                   watermarked = ?,
                   render_status = 'queued',
                   auto_retry_count = 0,
                   render_error = NULL,
                   media_url = NULL,
                   media_bytes = NULL,
                   vtt_content = NULL,
                   retention_expires_at = COALESCE(retention_expires_at, ?)
               WHERE id = ?`
            )
            .run(
              moment.summary,
              moment.start_sec,
              moment.end_sec,
              JSON.stringify(cues),
              resolution,
              watermarked ? 1 : 0,
              clipRetentionExpiresAt,
              existing.id
            );
          queuedClipIds.push(existing.id);
        } else {
          const clipId = randomUUID();
          this.db
            .prepare(
              `INSERT INTO clips (
                 id, project_id, workspace_id, moment_id, title,
                 start_sec, end_sec, caption_cues_json, crop_offset_x, appearance_json,
                 resolution, watermarked, render_status, auto_retry_count, render_error,
                 approval_status, media_url, retention_expires_at, deleted_at, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'queued', 0, NULL, 'ready', NULL, ?, NULL, ?)`
            )
            .run(
              clipId,
              input.projectId,
              details.project.workspaceId,
              moment.id,
              moment.summary,
              moment.start_sec,
              moment.end_sec,
              JSON.stringify(cues),
              JSON.stringify(defaultAppearance),
              resolution,
              watermarked ? 1 : 0,
              clipRetentionExpiresAt,
              nowIso
            );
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
        allowAutoRetry: true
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

    const rows = this.db
      .prepare(
        `SELECT c.*
         FROM clips c
         LEFT JOIN candidate_moments m ON m.id = c.moment_id
         WHERE c.project_id = ? AND c.deleted_at IS NULL
         ORDER BY COALESCE(m.rank_order, 9999) ASC, c.created_at ASC`
      )
      .all(projectId);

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
    const { clip, sourceId, sourceDurationSec, aspectRatio, projectUserId } =
      await this.getOwnedClipContext(input.clipId, input.userId);

    await this.trial.assertClipNotExpired(clip.id, clip.projectId, input.userId);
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

    if (nextStart < 0 || nextEnd <= nextStart) {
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

    const { resolution, watermarked } = this.resolveOutputTierForUser(projectUserId);

    this.db
      .prepare(
        `UPDATE clips
         SET title = ?,
             start_sec = ?,
             end_sec = ?,
             caption_cues_json = ?,
             crop_offset_x = ?,
             appearance_json = ?,
             resolution = ?,
             watermarked = ?,
             auto_retry_count = 0,
             render_error = NULL
         WHERE id = ?`
      )
      .run(
        nextTitle,
        nextStart,
        nextEnd,
        JSON.stringify(nextCues),
        nextCropOffsetX,
        JSON.stringify(nextAppearance),
        resolution,
        watermarked ? 1 : 0,
        clip.id
      );

    await this.executeClipRender({
      clipId: clip.id,
      userId: input.userId,
      sourceId,
      aspectRatio,
      allowAutoRetry: true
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
    const { clip, sourceId, aspectRatio } = await this.getOwnedClipContext(clipId, userId);
    await this.trial.assertClipNotExpired(clip.id, clip.projectId, userId);

    this.db
      .prepare(
        `UPDATE clips
         SET render_status = 'queued',
             render_error = NULL
         WHERE id = ?`
      )
      .run(clip.id);

    this.scheduleClipRender({
      clipId: clip.id,
      userId,
      sourceId,
      aspectRatio,
      allowAutoRetry: false
    });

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
      requestedResolution: options?.requestedResolution,
      requestedClean: options?.requestedClean
    });

    if (clip.renderStatus !== "ready") {
      throw new AppError(
        409,
        "CLIP_NOT_READY",
        "Clip is not ready for download yet."
      );
    }

    const row = this.db
      .prepare(`SELECT media_bytes FROM clips WHERE id = ?`)
      .get(clip.id) as { media_bytes: Uint8Array | null } | undefined;

    if (!row?.media_bytes || row.media_bytes.byteLength === 0) {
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
      mediaBytes: new Uint8Array(row.media_bytes)
    };
  }

  async getClipCaptions(clipId: string, userId: string): Promise<string> {
    const { clip } = await this.getOwnedClipContext(clipId, userId);
    await this.trial.assertClipNotExpired(clip.id, clip.projectId, userId);
    if (clip.renderStatus !== "ready") {
      throw new AppError(409, "CLIP_NOT_READY", "Clip captions are not ready yet.");
    }
    const row = this.db
      .prepare(`SELECT vtt_content FROM clips WHERE id = ?`)
      .get(clip.id) as { vtt_content: string | null } | undefined;
    return row?.vtt_content ?? "WEBVTT\n";
  }

  deleteClip(
    clipId: string,
    userId: string
  ): {
    ok: true;
    deleted: true;
    clipId: string;
    preservedPublishedPostsCount: number;
  } {
    const row = this.db
      .prepare(
        `SELECT c.id
         FROM clips c
         JOIN projects p ON p.id = c.project_id
         WHERE c.id = ? AND p.user_id = ? AND c.deleted_at IS NULL AND p.deleted_at IS NULL AND p.status != 'deleted'`
      )
      .get(clipId, userId) as { id: string } | undefined;

    if (!row) {
      throw new AppError(404, "CLIP_NOT_FOUND", "Clip not found.");
    }

    const nowIso = this.clock.now().toISOString();
    let preservedPublishedPostsCount = 0;

    runInTransaction(this.db, () => {
      const publishedRow = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM publish_jobs WHERE clip_id = ? AND status = 'published'`
        )
        .get(clipId) as { cnt: number };
      preservedPublishedPostsCount = publishedRow.cnt;

      this.db
        .prepare(
          `DELETE FROM publish_jobs
           WHERE clip_id = ? AND status != 'published'`
        )
        .run(clipId);

      this.db
        .prepare(
          `UPDATE clips
           SET deleted_at = ?,
               media_bytes = NULL,
               media_url = NULL,
               vtt_content = NULL,
               caption_cues_json = '[]'
           WHERE id = ?`
        )
        .run(nowIso, clipId);
    });

    return {
      ok: true,
      deleted: true,
      clipId,
      preservedPublishedPostsCount
    };
  }
}
