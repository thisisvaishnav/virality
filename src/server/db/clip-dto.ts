import { z } from "zod";
import {
  framingRenderSnapshotSchema,
  framingTemplateSchema,
  framingWarningSchema
} from "../../shared/framing.js";
import { computeRetentionMetrics } from "../../shared/retention.js";
import { APPROVAL_STATUSES, CLIP_RESOLUTIONS, RENDER_STATUSES, type ClipDto, type TranscriptCueDto } from "../../shared/types.js";
import { pgNullableTimestampSchema, pgTimestampSchema } from "./pg-client.js";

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
  framing_override: z.unknown().optional(),
  banner_text: z.string().nullable().optional(),
  framing_warnings: z.unknown().optional(),
  framing_snapshot: z.unknown().optional(),
  framing_revision: z.number().int().min(1).optional(),
  needs_rerender: z.boolean().optional(),
  resolution: z.enum(CLIP_RESOLUTIONS),
  watermarked: z.boolean(),
  render_status: z.enum(RENDER_STATUSES),
  auto_retry_count: z.number(),
  render_error: z.string().nullable(),
  approval_status: z.enum(APPROVAL_STATUSES),
  media_url: z.string().nullable(),
  vtt_content: z.string().nullable().optional(),
  retention_expires_at: pgNullableTimestampSchema.optional(),
  created_at: pgTimestampSchema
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

function parseJsonSafe<T>(raw: unknown, schema: z.ZodType<T>, fallback: T): T {
  const parsed = schema.safeParse(unwrapJson(raw));
  return parsed.success ? parsed.data : fallback;
}

export function parseCaptionCues(raw: unknown): TranscriptCueDto[] {
  return parseJsonSafe(raw, z.array(captionCueSchema), []);
}

export function toClipDto(raw: unknown, nowMs: number): ClipDto {
  const row = clipRowSchema.parse(raw);
  const captionCues = parseCaptionCues(row.caption_cues);
  const appearance = parseJsonSafe(row.appearance, appearanceSchema, {
    captionStyle: "bold_lime",
    fontFamily: "Geist",
    primaryColor: "#f8f8f0",
    accentColor: "#c5fa52"
  });
  const framingOverrideParsed = framingTemplateSchema.safeParse(unwrapJson(row.framing_override));
  const framingOverride = framingOverrideParsed.success ? framingOverrideParsed.data : null;
  const framingWarnings = parseJsonSafe(row.framing_warnings, z.array(framingWarningSchema), []);
  const framingSnapshotParsed = framingRenderSnapshotSchema.safeParse(unwrapJson(row.framing_snapshot));
  const framingSnapshot = framingSnapshotParsed.success ? framingSnapshotParsed.data : null;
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
    framingOverride,
    effectiveFraming: framingSnapshot?.framing ?? framingOverride ?? null,
    captionEnabled: framingSnapshot?.captionEnabled ?? true,
    bannerEnabled: framingSnapshot?.bannerEnabled ?? false,
    bannerText: row.banner_text ?? framingSnapshot?.bannerText ?? null,
    framingWarnings,
    framingRevision: row.framing_revision ?? framingSnapshot?.framingRevision ?? 1,
    needsRerender: row.needs_rerender ?? false,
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
