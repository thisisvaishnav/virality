import { clipMetadataColumns } from "../db/clip-metadata-query.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { computeRetentionMetrics } from "../../shared/retention.js";
import {
  APPROVAL_STATUSES,
  PROJECT_STATUSES,
  PUBLISH_JOB_STATUSES,
  SOCIAL_PLATFORMS,
  type AdvisoryPostingTimesDto,
  type ApprovalStatus,
  type BoardClipDto,
  type BoardResponseDto,
  type BoardSummaryDto,
  type PublishClipResponseDto,
  type PublishJobDto,
  type PublishPlatformTargetInput,
  type PublishPrepareResponseDto,
  type SocialPlatform
} from "../../shared/types.js";
import type { Clock, SocialPublishPort } from "../adapters/ports.js";
import {
  isUuid,
  pgNullableTimestampSchema,
  requirePg,
  runPgTransaction,
  toPgJsonValue,
  type PgSql
} from "../db/pg-client.js";
import type { AnalyticsService } from "./analytics.js";
import { AppError } from "./errors.js";
import type { QueueService } from "./queue.js";
import { toClipDto } from "./render.js";
import type { SourceService } from "./source.js";
import type { TrialService } from "./trial.js";
import type { WorkspaceService } from "./workspace.js";

const publishJobRowSchema = z.object({
  id: z.string(),
  clip_id: z.string().nullable(),
  workspace_id: z.string(),
  platform: z.enum(SOCIAL_PLATFORMS),
  destination_label: z.string(),
  title: z.string(),
  description: z.string(),
  hashtags: z.unknown(),
  scheduled_for: pgNullableTimestampSchema,
  recommended_time: z.string().nullable(),
  status: z.enum(PUBLISH_JOB_STATUSES),
  external_post_id: z.string().nullable(),
  published_at: pgNullableTimestampSchema,
  error_message: z.string().nullable()
});

const boardClipExtraSchema = z.object({
  project_title: z.string(),
  project_status: z.enum(PROJECT_STATUSES),
  project_expires_at: pgNullableTimestampSchema,
  transcript_excerpt: z.string().nullable()
});

const countRowSchema = z.object({
  cnt: z.coerce.number()
});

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

function parseHashtags(raw: unknown): string[] {
  const parsed = z.array(z.string()).safeParse(unwrapJson(raw));
  return parsed.success ? parsed.data : [];
}

function immutablePublishStatus(): AppError {
  return new AppError(
    409,
    "PUBLISH_STATUS_IMMUTABLE",
    "Use the publishing workflow to schedule or publish a clip. Approval changes do not alter existing posts."
  );
}

function toPublishJobDto(raw: unknown): PublishJobDto {
  const row = publishJobRowSchema.parse(raw);
  return {
    id: row.id,
    clipId: row.clip_id,
    workspaceId: row.workspace_id,
    platform: row.platform,
    destinationLabel: row.destination_label,
    title: row.title,
    description: row.description,
    hashtags: parseHashtags(row.hashtags),
    scheduledFor: row.scheduled_for,
    recommendedTime: row.recommended_time,
    status: row.status,
    externalPostId: row.external_post_id,
    publishedAt: row.published_at,
    errorMessage: row.error_message
  };
}

/**
 * Owns the Operations Approval Board, clip approval status transitions,
 * unified YouTube Shorts & Instagram Reels publishing/scheduling,
 * advisory posting-time suggestions, and auto-generate run tracking.
 */
export class PublishingService {
  private readonly pg: PgSql | null;
  private readonly clock: Clock;
  private readonly socialPublish: SocialPublishPort | null;
  private readonly workspaces: WorkspaceService;
  private readonly sourceService: SourceService;
  private readonly queueService: QueueService;
  private readonly trial: TrialService;
  private readonly analytics: AnalyticsService;

  constructor(input: {
    pg: PgSql | null;
    clock: Clock;
    socialPublish: SocialPublishPort | null;
    workspaces: WorkspaceService;
    sourceService: SourceService;
    queueService: QueueService;
    trial: TrialService;
    analytics: AnalyticsService;
  }) {
    this.pg = input.pg;
    this.clock = input.clock;
    this.socialPublish = input.socialPublish;
    this.workspaces = input.workspaces;
    this.sourceService = input.sourceService;
    this.queueService = input.queueService;
    this.trial = input.trial;
    this.analytics = input.analytics;
  }

  private requireSocialPublish(): SocialPublishPort {
    if (!this.socialPublish) {
      throw new AppError(503, "SOCIAL_PUBLISHING_UNAVAILABLE", "Social publishing is not available on this deployment.");
    }
    return this.socialPublish;
  }

  private async getPublishJobsByClipForWorkspace(
    workspaceId: string
  ): Promise<Map<string, PublishJobDto[]>> {
    if (!isUuid(workspaceId)) {
      return new Map();
    }
    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT * FROM publish_jobs
      WHERE workspace_id = ${workspaceId}
      ORDER BY created_at DESC, seq DESC
    `;

    const byClip = new Map<string, PublishJobDto[]>();
    for (const raw of rows) {
      const dto = toPublishJobDto(raw);
      if (!dto.clipId) continue;
      const list = byClip.get(dto.clipId) ?? [];
      list.push(dto);
      byClip.set(dto.clipId, list);
    }
    return byClip;
  }

  private buildBoardClip(
    raw: Record<string, unknown>,
    jobsByClip: Map<string, PublishJobDto[]>
  ): BoardClipDto {
    const nowMs = this.clock.now().getTime();
    const base = toClipDto(raw, nowMs);
    const extra = boardClipExtraSchema.parse(raw);
    const clipMetrics = computeRetentionMetrics(base.retentionExpiresAt, nowMs);
    const isExpired =
      extra.project_status === "expired" ||
      (extra.project_expires_at !== null &&
        Date.parse(extra.project_expires_at) <= nowMs) ||
      clipMetrics.isExpired;

    return {
      ...base,
      projectTitle: extra.project_title,
      projectStatus: extra.project_status,
      isExpired,
      transcriptExcerpt:
        extra.transcript_excerpt ?? base.captionCues.map((c) => c.text).join(" "),
      publishJobs: jobsByClip.get(base.id) ?? []
    };
  }

  private async getOwnedBoardClip(
    clipId: string,
    userId: string
  ): Promise<BoardClipDto> {
    if (!isUuid(clipId) || !isUuid(userId)) {
      throw new AppError(404, "CLIP_NOT_FOUND", "Clip not found.");
    }
    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT ${clipMetadataColumns(sql)}, p.title AS project_title, p.status AS project_status,
             p.expires_at AS project_expires_at, m.transcript_excerpt AS transcript_excerpt
      FROM clips c
      JOIN projects p ON p.id = c.project_id
      LEFT JOIN candidate_moments m ON m.id = c.moment_id
      WHERE c.id = ${clipId}
        AND p.account_id = ${userId}
        AND c.deleted_at IS NULL
        AND p.deleted_at IS NULL
      LIMIT 1
    `;
    const row = rows[0] as Record<string, unknown> | undefined;

    if (!row) {
      throw new AppError(404, "CLIP_NOT_FOUND", "Clip not found.");
    }

    const jobRows = await sql`
      SELECT * FROM publish_jobs WHERE clip_id = ${clipId} ORDER BY created_at DESC, seq DESC
    `;
    const jobsByClip = new Map<string, PublishJobDto[]>([
      [clipId, jobRows.map(toPublishJobDto)]
    ]);

    return this.buildBoardClip(row, jobsByClip);
  }

  async getBoard(
    userId: string,
    workspaceId: string,
    statusFilter?: ApprovalStatus
  ): Promise<BoardResponseDto> {
    const workspace = await this.workspaces.findByIdForUser(workspaceId, userId);
    if (!workspace) {
      throw new AppError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
    }

    await this.trial.syncExpiry(userId);

    const socialConnections = await this.workspaces.listSocialConnections(
      userId,
      workspaceId
    );
    const jobsByClip = await this.getPublishJobsByClipForWorkspace(workspaceId);
    const sql = requirePg(this.pg);

    const clipRows = (await sql`
      SELECT ${clipMetadataColumns(sql)}, p.title AS project_title, p.status AS project_status,
             p.expires_at AS project_expires_at, m.transcript_excerpt AS transcript_excerpt
      FROM clips c
      JOIN projects p ON p.id = c.project_id
      LEFT JOIN candidate_moments m ON m.id = c.moment_id
      WHERE c.workspace_id = ${workspaceId}
        AND p.account_id = ${userId}
        AND c.deleted_at IS NULL
        AND p.deleted_at IS NULL
      ORDER BY c.created_at DESC, c.seq DESC
    `) as Array<Record<string, unknown>>;

    const allClips = clipRows.map((row) => this.buildBoardClip(row, jobsByClip));

    const counts: BoardSummaryDto = {
      totalClips: allClips.length,
      ready: 0,
      needsReview: 0,
      approved: 0,
      scheduled: 0,
      published: 0
    };

    const projectIdsWithPendingClips = new Set<string>();
    for (const clip of allClips) {
      if (clip.approvalStatus === "ready") {
        counts.ready += 1;
        projectIdsWithPendingClips.add(clip.projectId);
      } else if (clip.approvalStatus === "needs_review") {
        counts.needsReview += 1;
        projectIdsWithPendingClips.add(clip.projectId);
      } else if (clip.approvalStatus === "approved") {
        counts.approved += 1;
      } else if (clip.approvalStatus === "scheduled") {
        counts.scheduled += 1;
      } else if (clip.approvalStatus === "published") {
        counts.published += 1;
      }
    }

    const filteredClips = statusFilter
      ? allClips.filter((clip) => clip.approvalStatus === statusFilter)
      : allClips;

    const allJobs = await this.queueService.listJobsForUser(userId, workspaceId);
    const activeJobs = [...allJobs]
      .sort((a, b) => {
        const aActive = a.status !== "completed" && a.status !== "failed" ? 0 : 1;
        const bActive = b.status !== "completed" && b.status !== "failed" ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        return b.createdAt.localeCompare(a.createdAt);
      })
      .slice(0, 8);

    const workspaceProjects = await this.sourceService.listProjectsForUser(
      userId,
      workspaceId
    );
    const projectsNeedingApproval = workspaceProjects.filter(
      (p) =>
        !p.isExpired &&
        (p.status === "needs_review" || projectIdsWithPendingClips.has(p.id))
    );
    const recentProjects = workspaceProjects.slice(0, 8);

    return {
      workspace,
      socialConnections,
      clips: filteredClips,
      counts,
      activeJobs,
      projectsNeedingApproval,
      recentProjects
    };
  }

  async updateClipApprovalStatus(input: {
    clipId: string;
    userId: string;
    approvalStatus: ApprovalStatus;
  }): Promise<{ clip: BoardClipDto }> {
    if (!APPROVAL_STATUSES.includes(input.approvalStatus)) {
      throw new AppError(400, "INVALID_APPROVAL_STATUS", "Invalid approval status.");
    }

    const current = await this.getOwnedBoardClip(input.clipId, input.userId);
    if (input.approvalStatus === "published" || input.approvalStatus === "scheduled") {
      this.requireSocialPublish();
      throw immutablePublishStatus();
    }
    if (current.approvalStatus === "scheduled" || current.approvalStatus === "published") {
      throw immutablePublishStatus();
    }
    await this.trial.assertClipNotExpired(current.id, current.projectId, input.userId);

    if (current.renderStatus !== "ready" && input.approvalStatus === "approved") {
      throw new AppError(
        400,
        "CLIP_NOT_READY",
        "Clip must finish rendering before it can be approved."
      );
    }

    const sql = requirePg(this.pg);
    await runPgTransaction(sql, async (tx) => {
      const updated = await tx`
        UPDATE clips SET approval_status = ${input.approvalStatus}
        WHERE id = ${current.id} AND approval_status NOT IN ('scheduled', 'published')
        RETURNING id
      `;
      if (updated.length === 0) throw immutablePublishStatus();

      if (input.approvalStatus === "approved") {
        const pendingRows = await tx`
          SELECT COUNT(*)::int AS cnt
          FROM clips
          WHERE project_id = ${current.projectId}
            AND deleted_at IS NULL
            AND approval_status IN ('ready', 'needs_review')
        `;
        const pendingCount = countRowSchema.parse(pendingRows[0]).cnt;

        if (pendingCount === 0) {
          await tx`
            UPDATE projects
            SET status = 'approved'
            WHERE id = ${current.projectId}
              AND account_id = ${input.userId}
              AND status = 'needs_review'
          `;
        }
      }
    });

    if (input.approvalStatus === "approved" && !(await this.trial.isTrialUser(input.userId))) {
      await this.workspaces.recordProjectRunObservation({
        workspaceId: current.workspaceId,
        projectId: current.projectId,
        userId: input.userId
      });
    }

    return { clip: await this.getOwnedBoardClip(current.id, input.userId) };
  }

  async preparePublish(input: {
    clipId: string;
    userId: string;
  }): Promise<PublishPrepareResponseDto> {
    const socialPublish = this.requireSocialPublish();
    const clip = await this.getOwnedBoardClip(input.clipId, input.userId);
    await this.trial.assertClipNotExpired(clip.id, clip.projectId, input.userId);
    await this.trial.assertPublishAllowed(input.userId);

    if (clip.renderStatus !== "ready") {
      throw new AppError(
        400,
        "CLIP_NOT_READY",
        "Clip must finish rendering before publishing."
      );
    }

    const workspace = await this.workspaces.findByIdForUser(clip.workspaceId, input.userId);
    if (!workspace) {
      throw new AppError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
    }

    const socialConnections = await this.workspaces.listSocialConnections(
      input.userId,
      clip.workspaceId
    );
    const excerpt = clip.transcriptExcerpt || clip.title;

    const [ytCopy, igCopy, ytTimes, igTimes] = await Promise.all([
      socialPublish.suggestCopy({
        clipTitle: clip.title,
        transcriptExcerpt: excerpt,
        platform: "youtube"
      }),
      socialPublish.suggestCopy({
        clipTitle: clip.title,
        transcriptExcerpt: excerpt,
        platform: "instagram"
      }),
      socialPublish.getOptimalPostingTimes({
        workspaceId: clip.workspaceId,
        platform: "youtube"
      }),
      socialPublish.getOptimalPostingTimes({
        workspaceId: clip.workspaceId,
        platform: "instagram"
      })
    ]);

    const advisoryPostingTimes: AdvisoryPostingTimesDto = {
      youtube: ytTimes,
      instagram: igTimes,
      advisoryNote:
        ytTimes.length > 0 || igTimes.length > 0
          ? "Advisory windows based on creator/platform history. Workspace scheduling preferences are never overridden automatically."
          : "No historical creator posting data yet. Using workspace scheduling preferences.",
      overridesWorkspaceSchedule: false
    };

    return {
      clip,
      workspace,
      socialConnections,
      suggestions: {
        youtube: { platform: "youtube", ...ytCopy },
        instagram: { platform: "instagram", ...igCopy }
      },
      advisoryPostingTimes,
      supportedPlatforms: SOCIAL_PLATFORMS,
      excludedPlatforms: ["tiktok"]
    };
  }

  async publishClip(input: {
    clipId: string;
    userId: string;
    workspaceId?: string;
    targets: PublishPlatformTargetInput[];
    scheduledFor?: string | null;
    recommendedTime?: string | null;
  }): Promise<PublishClipResponseDto> {
    const socialPublish = this.requireSocialPublish();
    const clip = await this.getOwnedBoardClip(input.clipId, input.userId);
    await this.trial.assertClipNotExpired(clip.id, clip.projectId, input.userId);
    await this.trial.assertPublishAllowed(input.userId);

    if (input.workspaceId && input.workspaceId !== clip.workspaceId) {
      throw new AppError(
        409,
        "WORKSPACE_MISMATCH",
        "Switch to the clip's workspace before publishing so posts go to the right creator destination.",
        { clipWorkspaceId: clip.workspaceId, activeWorkspaceId: input.workspaceId }
      );
    }

    if (clip.renderStatus !== "ready") {
      throw new AppError(
        400,
        "CLIP_NOT_READY",
        "Clip must finish rendering before publishing."
      );
    }

    if (input.targets.length === 0) {
      throw new AppError(
        400,
        "NO_PLATFORMS_SELECTED",
        "Select at least one destination (YouTube Shorts or Instagram Reels)."
      );
    }

    const seenPlatforms = new Set<SocialPlatform>();
    for (const target of input.targets) {
      if (seenPlatforms.has(target.platform)) {
        throw new AppError(
          400,
          "DUPLICATE_PLATFORM",
          `Duplicate platform target: ${target.platform}`
        );
      }
      seenPlatforms.add(target.platform);
    }

    const scheduledFor = input.scheduledFor?.trim() ? input.scheduledFor.trim() : null;
    if (scheduledFor && Number.isNaN(Date.parse(scheduledFor))) {
      throw new AppError(
        400,
        "INVALID_SCHEDULE_TIME",
        "Scheduled publish time must be a valid ISO date/time."
      );
    }

    await this.analytics.track({
      userId: input.userId,
      workspaceId: clip.workspaceId,
      projectId: clip.projectId,
      eventName: "publish_clicked",
      properties: {
        clipId: clip.id,
        platforms: input.targets.map((t) => t.platform),
        mode: scheduledFor ? "schedule" : "publish"
      }
    });

    const connections = await this.workspaces.listSocialConnections(
      input.userId,
      clip.workspaceId
    );
    const connByPlatform = new Map(connections.map((c) => [c.platform, c]));

    const missingPlatforms = input.targets
      .map((t) => t.platform)
      .filter((platform) => !connByPlatform.has(platform));

    if (missingPlatforms.length > 0) {
      throw new AppError(
        409,
        "SOCIAL_CONNECTION_REQUIRED",
        "Connect the active workspace's social destination before publishing.",
        {
          workspaceId: clip.workspaceId,
          missingPlatforms
        }
      );
    }

    const mode: "publish" | "schedule" = scheduledFor ? "schedule" : "publish";
    const jobIds: string[] = [];
    const preparedJobs: Array<{
      jobId: string;
      platform: SocialPlatform;
      destinationLabel: string;
      title: string;
      description: string;
      hashtags: string[];
      externalPostId: string;
      publishedAt: string | null;
    }> = [];

    for (const target of input.targets) {
      const conn = connByPlatform.get(target.platform)!;
      const destinationLabel = `${conn.accountLabel} (${conn.handle})`;
      const cleanHashtags = target.hashtags.map((tag) => tag.trim()).filter(Boolean);

      const adapterResult = await socialPublish.publishPost({
        workspaceId: clip.workspaceId,
        clipId: clip.id,
        platform: target.platform,
        destinationLabel,
        title: target.title.trim(),
        description: target.description.trim(),
        hashtags: cleanHashtags,
        scheduledFor
      });

      const jobId = randomUUID();
      jobIds.push(jobId);
      preparedJobs.push({
        jobId,
        platform: target.platform,
        destinationLabel,
        title: target.title.trim(),
        description: target.description.trim(),
        hashtags: cleanHashtags,
        externalPostId: adapterResult.externalPostId,
        publishedAt: mode === "schedule" ? null : adapterResult.publishedAt
      });
    }

    const nextApprovalStatus: ApprovalStatus =
      mode === "schedule" && clip.approvalStatus !== "published"
        ? "scheduled"
        : "published";

    const sql = requirePg(this.pg);
    const nowIso = this.clock.now().toISOString();

    await runPgTransaction(sql, async (tx) => {
      for (const job of preparedJobs) {
        await tx`
          INSERT INTO publish_jobs (
            id, clip_id, workspace_id, platform, destination_label,
            title, description, hashtags, scheduled_for, recommended_time,
            status, external_post_id, published_at, error_message, created_at
          ) VALUES (
            ${job.jobId},
            ${clip.id},
            ${clip.workspaceId},
            ${job.platform},
            ${job.destinationLabel},
            ${job.title},
            ${job.description},
            ${tx.json(toPgJsonValue(job.hashtags))},
            ${scheduledFor},
            ${input.recommendedTime ?? null},
            ${mode === "schedule" ? "scheduled" : "published"},
            ${job.externalPostId},
            ${job.publishedAt},
            NULL,
            ${nowIso}
          )
        `;
      }

      await tx`
        UPDATE clips SET approval_status = ${nextApprovalStatus} WHERE id = ${clip.id}
      `;

      const pendingRows = await tx`
        SELECT COUNT(*)::int AS cnt
        FROM clips
        WHERE project_id = ${clip.projectId}
          AND deleted_at IS NULL
          AND approval_status IN ('ready', 'needs_review')
      `;
      const pendingCount = countRowSchema.parse(pendingRows[0]).cnt;

      if (pendingCount === 0) {
        await tx`
          UPDATE projects
          SET status = 'approved'
          WHERE id = ${clip.projectId}
            AND account_id = ${input.userId}
            AND status = 'needs_review'
        `;
      }
    });

    await this.analytics.track({
      userId: input.userId,
      workspaceId: clip.workspaceId,
      projectId: clip.projectId,
      eventName: "publish_completed",
      properties: {
        clipId: clip.id,
        mode,
        platforms: input.targets.map((t) => t.platform),
        scheduledFor
      }
    });

    if (!(await this.trial.isTrialUser(input.userId))) {
      await this.workspaces.recordProjectRunObservation({
        workspaceId: clip.workspaceId,
        projectId: clip.projectId,
        userId: input.userId
      });
    }

    const updatedClip = await this.getOwnedBoardClip(clip.id, input.userId);
    const createdSet = new Set(jobIds);
    const publishJobs = updatedClip.publishJobs.filter((j) => createdSet.has(j.id));

    return {
      clip: updatedClip,
      publishJobs,
      mode
    };
  }
}
