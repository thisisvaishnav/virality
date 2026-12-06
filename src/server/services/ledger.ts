import { randomUUID } from "node:crypto";
import { z } from "zod";
import { PLANS } from "../../shared/plans.js";
import {
  PLAN_TIERS,
  type BalanceSummaryDto,
  type CostPreviewDto
} from "../../shared/types.js";
import type { Clock } from "../adapters/ports.js";
import type { AppDatabase } from "../db/database.js";
import { AppError } from "./errors.js";

const userLedgerRowSchema = z.object({
  id: z.string(),
  plan: z.enum(PLAN_TIERS),
  billing_cycle_start: z.string().nullable(),
  billing_cycle_end: z.string().nullable(),
  created_at: z.string()
});

const sumRowSchema = z.object({
  total: z.number().nullable()
});

const countRowSchema = z.object({
  cnt: z.number()
});

const transcriptIntervalRowSchema = z.object({
  covered_start_sec: z.number(),
  covered_end_sec: z.number()
});

function addUtcMonths(isoDate: string, months: number): string {
  const d = new Date(isoDate);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString();
}

function computeUncoveredSeconds(
  startSec: number,
  endSec: number,
  intervals: Array<{ start: number; end: number }>
): number {
  const clampedStart = Math.max(0, startSec);
  const clampedEnd = Math.max(clampedStart, endSec);
  const total = clampedEnd - clampedStart;
  if (total <= 0 || intervals.length === 0) {
    return total;
  }

  const clipped = intervals
    .map((iv) => ({
      start: Math.max(clampedStart, iv.start),
      end: Math.min(clampedEnd, iv.end)
    }))
    .filter((iv) => iv.end > iv.start)
    .sort((a, b) => a.start - b.start);

  let covered = 0;
  let currentStart = -1;
  let currentEnd = -1;

  for (const iv of clipped) {
    if (iv.start > currentEnd) {
      if (currentEnd > currentStart) {
        covered += currentEnd - currentStart;
      }
      currentStart = iv.start;
      currentEnd = iv.end;
    } else if (iv.end > currentEnd) {
      currentEnd = iv.end;
    }
  }
  if (currentEnd > currentStart) {
    covered += currentEnd - currentStart;
  }

  return Math.max(0, total - covered);
}

export class LedgerService {
  private readonly db: AppDatabase;
  private readonly clock: Clock;

  constructor(db: AppDatabase, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  private resolveResetDate(
    user: z.infer<typeof userLedgerRowSchema>,
    nowIso: string
  ): string {
    if (user.billing_cycle_end) {
      return user.billing_cycle_end;
    }
    let next = addUtcMonths(user.created_at, 1);
    while (next <= nowIso) {
      next = addUtcMonths(next, 1);
    }
    return next;
  }

  ensureInitialMonthlyGrant(userId: string): void {
    const rawUser = this.db
      .prepare(
        `SELECT id, plan, billing_cycle_start, billing_cycle_end, created_at FROM users WHERE id = ?`
      )
      .get(userId);
    if (!rawUser) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const user = userLedgerRowSchema.parse(rawUser);

    const existingCount = countRowSchema.parse(
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM minute_ledger WHERE user_id = ? AND entry_type = 'monthly_grant'`
        )
        .get(userId)
    ).cnt;

    if (existingCount > 0) {
      return;
    }

    const nowIso = this.clock.now().toISOString();
    const resetDate = this.resolveResetDate(user, nowIso);
    const planDef = PLANS[user.plan];

    this.db
      .prepare(
        `INSERT INTO minute_ledger (
          id, user_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
        ) VALUES (?, ?, NULL, 'monthly_grant', 'monthly', ?, ?, ?, ?)`
      )
      .run(
        randomUUID(),
        userId,
        planDef.monthlyMinutes,
        user.plan === "free_trial" ? null : resetDate,
        `Initial ${planDef.name} processing minutes`,
        nowIso
      );
  }

  getBalanceSummary(userId: string): BalanceSummaryDto {
    this.ensureInitialMonthlyGrant(userId);

    const rawUser = this.db
      .prepare(
        `SELECT id, plan, billing_cycle_start, billing_cycle_end, created_at FROM users WHERE id = ?`
      )
      .get(userId);
    if (!rawUser) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const user = userLedgerRowSchema.parse(rawUser);
    const nowIso = this.clock.now().toISOString();
    const planDef = PLANS[user.plan];
    const resetDate = this.resolveResetDate(user, nowIso);

    const monthlySum =
      sumRowSchema.parse(
        this.db
          .prepare(
            `SELECT COALESCE(SUM(minutes_delta), 0) AS total
             FROM minute_ledger
             WHERE user_id = ?
               AND bucket = 'monthly'
               AND (expires_at IS NULL OR expires_at > ?)`
          )
          .get(userId, nowIso)
      ).total ?? 0;

    const packCount = countRowSchema.parse(
      this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM topup_packs WHERE user_id = ?`)
        .get(userId)
    ).cnt;

    const topupSum =
      packCount > 0
        ? sumRowSchema.parse(
            this.db
              .prepare(
                `SELECT COALESCE(SUM(remaining_minutes), 0) AS total
                 FROM topup_packs
                 WHERE user_id = ? AND remaining_minutes > 0 AND expires_at > ?`
              )
              .get(userId, nowIso)
          ).total ?? 0
        : sumRowSchema.parse(
            this.db
              .prepare(
                `SELECT COALESCE(SUM(minutes_delta), 0) AS total
                 FROM minute_ledger
                 WHERE user_id = ?
                   AND bucket = 'topup'
                   AND (expires_at IS NULL OR expires_at > ?)`
              )
              .get(userId, nowIso)
          ).total ?? 0;

    const monthlyRemainingMinutes = Math.max(0, monthlySum);
    const topupRemainingMinutes = Math.max(0, topupSum);

    return {
      plan: user.plan,
      monthlyLimitMinutes: planDef.monthlyMinutes,
      monthlyRemainingMinutes,
      topupRemainingMinutes,
      remainingMinutes: monthlyRemainingMinutes + topupRemainingMinutes,
      resetDate,
      isTrialAllowance: user.plan === "free_trial"
    };
  }

  estimateCost(input: {
    userId: string;
    sourceId?: string | null;
    language?: string;
    timeframeStartSec: number;
    timeframeEndSec: number;
  }): CostPreviewDto {
    const balance = this.getBalanceSummary(input.userId);
    const startSec = Math.max(0, Math.floor(input.timeframeStartSec));
    const endSec = Math.max(startSec, Math.floor(input.timeframeEndSec));
    const selectedDurationSec = endSec - startSec;
    const estimatedMinutes =
      selectedDurationSec === 0 ? 0 : Math.ceil(selectedDurationSec / 60);

    let uncoveredSeconds = selectedDurationSec;
    if (input.sourceId && selectedDurationSec > 0) {
      const lang = input.language ?? "en";
      const rows = this.db
        .prepare(
          `SELECT covered_start_sec, covered_end_sec
           FROM cached_transcripts
           WHERE source_id = ? AND language = ?`
        )
        .all(input.sourceId, lang)
        .map((row) => {
          const parsed = transcriptIntervalRowSchema.parse(row);
          return {
            start: parsed.covered_start_sec,
            end: parsed.covered_end_sec
          };
        });
      uncoveredSeconds = computeUncoveredSeconds(startSec, endSec, rows);
    }

    const billedMinutes =
      uncoveredSeconds === 0 ? 0 : Math.ceil(uncoveredSeconds / 60);
    const reusedMinutes = Math.max(0, estimatedMinutes - billedMinutes);
    const remainingAfterRunMinutes = balance.remainingMinutes - billedMinutes;
    const trialCap = PLANS.free_trial.trialMaxSourceMinutes ?? 10;

    return {
      timeframeStartSec: startSec,
      timeframeEndSec: endSec,
      selectedDurationSec,
      estimatedMinutes,
      reusedMinutes,
      billedMinutes,
      remainingAfterRunMinutes,
      exceedsBalance: billedMinutes > balance.remainingMinutes,
      exceedsTrialCap:
        balance.plan === "free_trial" && billedMinutes > trialCap
    };
  }
}
