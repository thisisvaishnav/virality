import { z } from "zod";
import type { AnalysisJobDto } from "../../shared/types.js";
import { pgNullableTimestampSchema, pgTimestampSchema } from "./pg-client.js";

const analysisJobRowSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  workspace_id: z.string(),
  account_id: z.string(),
  timeframe_start_sec: z.number(),
  timeframe_end_sec: z.number(),
  reused_minutes: z.number(),
  billed_minutes: z.number(),
  status: z.string(),
  friendly_stage: z.string(),
  technical_detail: z.string().nullable(),
  progress_pct: z.number(),
  queue_tier: z.enum(["agency", "pro", "free"]),
  queue_position: z.number(),
  eta_seconds: z.number(),
  is_congested: z.boolean(),
  failure_reason: z.string().nullable().optional(),
  started_at: pgNullableTimestampSchema,
  completed_at: pgNullableTimestampSchema,
  created_at: pgTimestampSchema
});

export function toAnalysisJobDto(raw: unknown): AnalysisJobDto {
  const row = analysisJobRowSchema.parse(raw);
  return {
    id: row.id,
    projectId: row.project_id,
    workspaceId: row.workspace_id,
    userId: row.account_id,
    timeframeStartSec: row.timeframe_start_sec,
    timeframeEndSec: row.timeframe_end_sec,
    reusedMinutes: row.reused_minutes,
    billedMinutes: row.billed_minutes,
    status: row.status,
    friendlyStage: row.friendly_stage,
    technicalDetail: row.technical_detail,
    progressPct: row.progress_pct,
    queueTier: row.queue_tier,
    queuePosition: row.queue_position,
    etaSeconds: row.eta_seconds,
    isCongested: row.is_congested,
    failureReason: row.failure_reason ?? null,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at
  };
}
