import { z } from "zod";
import { FREE_TRIAL_LIMITS, PLANS } from "../../shared/plans.js";
import { MS_PER_HOUR, PAID_CLIP_RETENTION_DAYS } from "../../shared/retention.js";
import type { PlanTier, TrialStatusDto } from "../../shared/types.js";
import type { Clock } from "../adapters/ports.js";
import { pgNullableTimestampSchema, type PgQueryable } from "../db/pg-client.js";

const guardSchema = z.object({
  attempt_used_at: pgNullableTimestampSchema,
  trial_expires_at: pgNullableTimestampSchema
});

type TrialStatusInput =
  | { plan: Exclude<PlanTier, "free_trial"> }
  | {
      plan: "free_trial";
      attemptUsedAt: string | null;
      trialExpiresAt: string | null;
      ineligible: boolean;
      nowMs: number;
    };

export function buildTrialStatus(input: TrialStatusInput): TrialStatusDto {
  const plan = PLANS[input.plan];
  if (input.plan !== "free_trial") {
    return {
      isTrialUser: false,
      hasUsedAttempt: false,
      attemptUsedAt: null,
      trialExpiresAt: null,
      isExpired: false,
      trialIneligible: false,
      remainingHours: null,
      maxSourceMinutes: plan.monthlyMinutes,
      maxClipsPerRun: plan.maxClipsPerRun,
      retentionHours: (plan.paidClipRetentionDays ?? PAID_CLIP_RETENTION_DAYS) * 24,
      capabilities: {
        canAnalyze: true,
        canRender: true,
        canDownload: true,
        canEditBasic: true,
        canEditAdvanced: true,
        canUseAiMusic: true,
        canExport1080p: true,
        canCleanExport: true,
        canDirectPublish: true,
        canCreateWorkspace: true
      }
    };
  }
  const { attemptUsedAt, trialExpiresAt, ineligible, nowMs } = input;
  const expiresMs = trialExpiresAt ? Date.parse(trialExpiresAt) : null;
  const isExpired = expiresMs !== null && expiresMs <= nowMs;
  return {
    isTrialUser: true,
    hasUsedAttempt: attemptUsedAt !== null,
    attemptUsedAt,
    trialExpiresAt,
    isExpired,
    trialIneligible: ineligible,
    remainingHours: expiresMs === null ? null : Math.max(0, Math.ceil((expiresMs - nowMs) / MS_PER_HOUR)),
    maxSourceMinutes: FREE_TRIAL_LIMITS.maxSourceMinutes,
    maxClipsPerRun: FREE_TRIAL_LIMITS.maxClipsPerRun,
    retentionHours: FREE_TRIAL_LIMITS.retentionHours,
    capabilities: {
      canAnalyze: attemptUsedAt === null && !isExpired && !ineligible,
      canRender: !isExpired,
      canDownload: !isExpired,
      canEditBasic: !isExpired,
      canEditAdvanced: false,
      canUseAiMusic: false,
      canExport1080p: false,
      canCleanExport: false,
      canDirectPublish: false,
      canCreateWorkspace: true
    }
  };
}

export async function readTrialStatus(
  sql: PgQueryable,
  clock: Clock,
  account: { id: string; plan: PlanTier; trial_ineligible: boolean }
): Promise<TrialStatusDto> {
  if (account.plan !== "free_trial") return buildTrialStatus({ plan: account.plan });

  const rows = await sql`
    SELECT attempt_used_at, trial_expires_at
    FROM trial_guards
    WHERE account_id = ${account.id}
    LIMIT 1
  `;
  const guard = rows[0] ? guardSchema.parse(rows[0]) : null;
  return buildTrialStatus({
    plan: account.plan,
    attemptUsedAt: guard?.attempt_used_at ?? null,
    trialExpiresAt: guard?.trial_expires_at ?? null,
    ineligible: account.trial_ineligible,
    nowMs: clock.now().getTime()
  });
}
