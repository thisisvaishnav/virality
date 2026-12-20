import { clipLayoutSchema } from "../../shared/clip-layout.js";
import { z } from "zod";
import { computeRetentionMetrics } from "../../shared/retention.js";
import { APPROVAL_STATUSES, ASPECT_RATIOS, CLIP_RESOLUTIONS, RENDER_STATUSES, type ClipDto, type TranscriptCueDto } from "../../shared/types.js";
import { pgNullableTimestampSchema, pgTimestampSchema } from "./pg-client.js";

const captionCueSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  text: z.string()
});

const appearanceSchema = z.object({
  composition: z.object({ layout: clipLayoutSchema, aspectRatio: z.enum(ASPECT_RATIOS) }).optional(),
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
