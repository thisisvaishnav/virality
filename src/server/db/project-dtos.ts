import { z } from "zod";
import { computeRetentionMetrics } from "../../shared/retention.js";
import { PROJECT_STATUSES, SOURCE_KINDS, SOURCE_STATUSES, type ProjectDto, type SourceDto } from "../../shared/types.js";
import { pgNullableTimestampSchema, pgTimestampSchema } from "./pg-client.js";

const sourceRowSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  account_id: z.string(),
  kind: z.enum(SOURCE_KINDS),
  youtube_url: z.string().nullable(),
  youtube_video_id: z.string().nullable(),
  title: z.string(),
  thumbnail_url: z.string().nullable(),
  duration_sec: z.number(),
  file_path: z.string().nullable(),
  status: z.enum(SOURCE_STATUSES),
  failure_code: z.string().nullable(),
  failure_reason: z.string().nullable(),
  retention_expires_at: pgNullableTimestampSchema.optional(),
  deleted_at: pgNullableTimestampSchema.optional(),
  created_at: pgTimestampSchema
});

const projectRowSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  account_id: z.string(),
  source_id: z.string(),
  title: z.string(),
  is_trial: z.boolean(),
  status: z.enum(PROJECT_STATUSES),
  expires_at: pgNullableTimestampSchema,
  source_retention_expires_at: pgNullableTimestampSchema.optional(),
  clip_retention_expires_at: pgNullableTimestampSchema.optional(),
  deleted_at: pgNullableTimestampSchema.optional(),
  created_at: pgTimestampSchema
});

export function toSourceDto(raw: unknown, nowMs: number): SourceDto {
  const row = sourceRowSchema.parse(raw);
  const retentionExpiresAt = row.retention_expires_at ?? null;
  const metrics = computeRetentionMetrics(
    retentionExpiresAt,
    nowMs,
    row.status === "expired"
  );
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.account_id,
    kind: row.kind,
    youtubeUrl: row.youtube_url,
    youtubeVideoId: row.youtube_video_id,
    title: row.title,
    thumbnailUrl: row.thumbnail_url,
    durationSec: row.duration_sec,
    filePath: row.file_path?.startsWith("media:") ? null : row.file_path,
    status: row.status,
    failureCode: row.failure_code,
    failureReason: row.failure_reason,
    retentionExpiresAt,
    deletedAt: row.deleted_at ?? null,
    isExpired: metrics.isExpired,
    remainingDays: metrics.remainingDays,
    remainingHours: metrics.remainingHours,
    createdAt: row.created_at
  };
}

export function toProjectDto(raw: unknown, nowMs: number): ProjectDto {
  const row = projectRowSchema.parse(raw);
  const sourceRetentionExpiresAt =
    row.source_retention_expires_at ?? row.expires_at ?? null;
  const clipRetentionExpiresAt =
    row.clip_retention_expires_at ?? row.expires_at ?? null;

  const sourceMetrics = computeRetentionMetrics(
    sourceRetentionExpiresAt,
    nowMs,
    row.status === "expired"
  );
  const clipMetrics = computeRetentionMetrics(
    clipRetentionExpiresAt,
    nowMs,
    row.status === "expired"
  );

  const isTrialActiveOrExpired = row.is_trial && row.expires_at !== null;
  const isExpired = isTrialActiveOrExpired
    ? row.status === "expired" || sourceMetrics.isExpired
    : row.status === "expired" ||
      (sourceMetrics.isExpired &&
        row.clip_retention_expires_at !== null &&
        clipMetrics.isExpired);

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.account_id,
    sourceId: row.source_id,
    title: row.title,
    isTrial: row.is_trial,
    status: row.status,
    expiresAt: row.expires_at,
    sourceRetentionExpiresAt,
    clipRetentionExpiresAt,
    isExpired,
    isSourceExpired: isTrialActiveOrExpired ? isExpired : sourceMetrics.isExpired,
    isClipExpired: isTrialActiveOrExpired
      ? isExpired
      : row.clip_retention_expires_at !== null
      ? clipMetrics.isExpired
      : false,
    sourceRemainingDays: sourceMetrics.remainingDays,
    clipRemainingDays: clipMetrics.remainingDays,
    sourceRemainingHours: sourceMetrics.remainingHours,
    clipRemainingHours: clipMetrics.remainingHours,
    createdAt: row.created_at
  };
}
