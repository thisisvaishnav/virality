import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  PLANS,
  TOPUP_PACKS,
  getTopupPackByCode,
  type TopupPackDefinition
} from "../../shared/plans.js";
import {
  BILLING_INTERVALS,
  LEDGER_BUCKETS,
  LEDGER_ENTRY_TYPES,
  PLAN_TIERS,
  type BalanceSummaryDto,
  type BillingInterval,
  type CostPreviewDto,
  type MinuteLedgerEntryDto,
  type OutOfMinutesOptionKind,
  type OutOfMinutesOptionsDto,
  type PlanTier,
  type TopupPackDto
} from "../../shared/types.js";
import type { Clock } from "../adapters/ports.js";
import {
  isUuid,
  pgNullableTimestampSchema,
  pgTimestampSchema,
  requirePg,
  runPgTransaction,
  toPgJsonValue,
  type PgQueryable,
  type PgSql
} from "../db/pg-client.js";
import { AppError } from "./errors.js";

const accountLedgerRowSchema = z.object({
  id: z.string(),
  plan: z.enum(PLAN_TIERS),
  billing_interval: z.enum(BILLING_INTERVALS).nullable(),
  billing_cycle_start: pgNullableTimestampSchema,
  billing_cycle_end: pgNullableTimestampSchema,
  created_at: pgTimestampSchema
});

const sumRowSchema = z.object({
  total: z.coerce.number().nullable()
});

const countRowSchema = z.object({
  cnt: z.coerce.number()
});

const transcriptIntervalRowSchema = z.object({
  covered_start_sec: z.number(),
  covered_end_sec: z.number()
});

const topupPackRowSchema = z.object({
  id: z.string(),
  account_id: z.string(),
  pack_code: z.string(),
  total_minutes: z.number(),
  remaining_minutes: z.number(),
  price_cents: z.number(),
  expires_at: pgTimestampSchema,
  created_at: pgTimestampSchema
});

const ledgerRowSchema = z.object({
  id: z.string(),
  account_id: z.string(),
  job_id: z.string().nullable(),
  entry_type: z.enum(LEDGER_ENTRY_TYPES),
  bucket: z.enum(LEDGER_BUCKETS),
  minutes_delta: z.number(),
  expires_at: pgNullableTimestampSchema,
  note: z.string().nullable(),
  created_at: pgTimestampSchema
});

const jobBillingMetaSchema = z.object({
  monthlyReserved: z.number().int().min(0).default(0),
  topupAllocations: z
    .array(
      z.object({
        packId: z.string(),
        minutes: z.number().int().min(0)
      })
    )
    .default([]),
  renderRefundedMinutes: z.number().int().min(0).default(0)
});

export type JobBillingMeta = z.infer<typeof jobBillingMetaSchema>;

function addUtcMonths(isoDate: string, months: number): string {
  const d = new Date(isoDate);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString();
}

function formatDurationShort(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const mins = Math.floor(clamped / 60);
  const rem = clamped % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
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
  private readonly pg: PgSql | null;
  private readonly clock: Clock;

  constructor(pg: PgSql | null, clock: Clock) {
    this.pg = pg;
    this.clock = clock;
  }

  private async runWithTx<T>(
    outerTx: PgQueryable | undefined,
    fn: (tx: PgQueryable) => Promise<T>
  ): Promise<T> {
    if (outerTx) {
      return fn(outerTx);
    }
    return runPgTransaction(requirePg(this.pg), fn);
  }

  private async getAccountRow(
    queryable: PgQueryable,
    accountId: string,
    forUpdate = false
  ): Promise<z.infer<typeof accountLedgerRowSchema>> {
    if (!isUuid(accountId)) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const rows = forUpdate
      ? await queryable`
          SELECT id, plan, billing_interval, billing_cycle_start, billing_cycle_end, created_at
          FROM accounts
          WHERE id = ${accountId}
          FOR UPDATE
        `
      : await queryable`
          SELECT id, plan, billing_interval, billing_cycle_start, billing_cycle_end, created_at
          FROM accounts
          WHERE id = ${accountId}
          LIMIT 1
        `;
    if (!rows[0]) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    return accountLedgerRowSchema.parse(rows[0]);
  }

  private resolveResetDate(
    account: z.infer<typeof accountLedgerRowSchema>,
    nowIso: string
  ): string {
    if (account.billing_cycle_end) {
      return account.billing_cycle_end;
    }
    let next = addUtcMonths(account.created_at, 1);
    while (next <= nowIso) {
      next = addUtcMonths(next, 1);
    }
    return next;
  }

  async ensureInitialMonthlyGrant(
    accountId: string,
    outerTx?: PgQueryable
  ): Promise<void> {
    if (!isUuid(accountId)) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    await this.runWithTx(outerTx, async (q) => {
      const account = await this.getAccountRow(q, accountId, true);

      const countRows = await q`
        SELECT COUNT(*)::int AS cnt
        FROM minute_ledger
        WHERE account_id = ${accountId} AND entry_type = 'monthly_grant'
      `;
      const existingCount = pgCountRowSchemaSafe(countRows[0]);
      if (existingCount > 0) {
        return;
      }

      const nowIso = this.clock.now().toISOString();
      const resetDate = this.resolveResetDate(account, nowIso);
      const planDef = PLANS[account.plan];

      if (account.plan !== "free_trial" && !account.billing_cycle_end) {
        const cycleStart = account.billing_cycle_start ?? nowIso;
        await q`
          UPDATE accounts
          SET billing_cycle_start = ${cycleStart},
              billing_cycle_end = ${resetDate}
          WHERE id = ${accountId}
        `;
      }

      await q`
        INSERT INTO minute_ledger (
          id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
        ) VALUES (
          ${randomUUID()},
          ${accountId},
          NULL,
          'monthly_grant',
          'monthly',
          ${planDef.monthlyMinutes},
          ${account.plan === "free_trial" ? null : resetDate},
          ${`Initial ${planDef.name} processing minutes`},
          ${nowIso}
        )
      `;
    });
  }

  /**
   * Advances any elapsed monthly billing cycles (expiring unused monthly minutes
   * and provisioning the next month's allowance, including for annual subscriptions)
   * and expires any top-up packs whose 12-month window has elapsed.
   */
  async syncClockExpirationsAndResets(
    accountId: string,
    outerTx?: PgQueryable
  ): Promise<void> {
    await this.ensureInitialMonthlyGrant(accountId, outerTx);

    const nowIso = this.clock.now().toISOString();
    await this.runWithTx(outerTx, async (tx) => {
      let account = await this.getAccountRow(tx, accountId, true);

      if (account.plan !== "free_trial") {
        let cycleEnd = account.billing_cycle_end;
        if (!cycleEnd) {
          cycleEnd = this.resolveResetDate(account, nowIso);
          await tx`
            UPDATE accounts
            SET billing_cycle_start = COALESCE(billing_cycle_start, created_at),
                billing_cycle_end = ${cycleEnd}
            WHERE id = ${accountId}
          `;
        }

        while (cycleEnd <= nowIso) {
          const unusedRows = await tx`
            SELECT COALESCE(SUM(minutes_delta), 0)::int AS total
            FROM minute_ledger
            WHERE account_id = ${accountId}
              AND bucket = 'monthly'
              AND (expires_at IS NULL OR expires_at <= ${cycleEnd}::timestamptz)
          `;
          const unusedInCycle = sumRowSchema.parse(unusedRows[0]).total ?? 0;

          if (unusedInCycle > 0) {
            await tx`
              INSERT INTO minute_ledger (
                id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
              ) VALUES (
                ${randomUUID()},
                ${accountId},
                NULL,
                'monthly_expire',
                'monthly',
                ${-unusedInCycle},
                ${cycleEnd},
                'Unused monthly plan minutes expired at end of billing cycle',
                ${cycleEnd}
              )
            `;
          }

          const nextCycleEnd = addUtcMonths(cycleEnd, 1);
          const planDef = PLANS[account.plan];
          const intervalNote =
            account.billing_interval === "annual" ? "annual billing, monthly reset" : "monthly";

          await tx`
            INSERT INTO minute_ledger (
              id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
            ) VALUES (
              ${randomUUID()},
              ${accountId},
              NULL,
              'monthly_grant',
              'monthly',
              ${planDef.monthlyMinutes},
              ${nextCycleEnd},
              ${`${planDef.name} monthly allowance (${intervalNote})`},
              ${cycleEnd}
            )
          `;

          await tx`
            UPDATE accounts
            SET billing_cycle_start = ${cycleEnd}, billing_cycle_end = ${nextCycleEnd}
            WHERE id = ${accountId}
          `;

          cycleEnd = nextCycleEnd;
          account = await this.getAccountRow(tx, accountId, false);
        }
      }

      const expiredPackRows = await tx`
        SELECT id, account_id, pack_code, total_minutes, remaining_minutes, price_cents, expires_at, created_at
        FROM topup_packs
        WHERE account_id = ${accountId}
          AND remaining_minutes > 0
          AND expires_at <= ${nowIso}::timestamptz
        FOR UPDATE
      `;
      const expiredPacks = expiredPackRows.map((row) => topupPackRowSchema.parse(row));

      for (const pack of expiredPacks) {
        await tx`
          INSERT INTO minute_ledger (
            id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
          ) VALUES (
            ${randomUUID()},
            ${accountId},
            NULL,
            'topup_expire',
            'topup',
            ${-pack.remaining_minutes},
            ${pack.expires_at},
            ${`Top-up pack (${pack.pack_code}) expired after 12 months`},
            ${pack.expires_at}
          )
        `;

        await tx`
          UPDATE topup_packs SET remaining_minutes = 0 WHERE id = ${pack.id}
        `;
      }
    });
  }

  private async computeBalanceInQueryable(
    q: PgQueryable,
    accountId: string
  ): Promise<BalanceSummaryDto> {
    const account = await this.getAccountRow(q, accountId, false);
    const nowIso = this.clock.now().toISOString();
    const planDef = PLANS[account.plan];
    const resetDate = this.resolveResetDate(account, nowIso);

    const monthlyRows = await q`
      SELECT COALESCE(SUM(minutes_delta), 0)::int AS total
      FROM minute_ledger
      WHERE account_id = ${accountId}
        AND bucket = 'monthly'
        AND (expires_at IS NULL OR expires_at > ${nowIso}::timestamptz)
    `;
    const monthlySum = sumRowSchema.parse(monthlyRows[0]).total ?? 0;

    const topupRows = await q`
      SELECT COALESCE(SUM(remaining_minutes), 0)::int AS total
      FROM topup_packs
      WHERE account_id = ${accountId}
        AND remaining_minutes > 0
        AND expires_at > ${nowIso}::timestamptz
    `;
    const topupSum = sumRowSchema.parse(topupRows[0]).total ?? 0;

    const monthlyRemainingMinutes = Math.max(0, monthlySum);
    const topupRemainingMinutes = Math.max(0, topupSum);

    return {
      plan: account.plan,
      monthlyLimitMinutes: planDef.monthlyMinutes,
      monthlyRemainingMinutes,
      topupRemainingMinutes,
      remainingMinutes: monthlyRemainingMinutes + topupRemainingMinutes,
      resetDate,
      isTrialAllowance: account.plan === "free_trial"
    };
  }

  async getBalanceSummary(
    accountId: string,
    outerTx?: PgQueryable
  ): Promise<BalanceSummaryDto> {
    await this.syncClockExpirationsAndResets(accountId, outerTx);
    const q = outerTx ?? requirePg(this.pg);
    return this.computeBalanceInQueryable(q, accountId);
  }

  async applyPlanChange(input: {
    userId: string;
    plan: PlanTier;
    interval: BillingInterval | null;
    tx?: PgQueryable;
  }): Promise<BalanceSummaryDto> {
    return this.runWithTx(input.tx, async (tx) => {
      await this.syncClockExpirationsAndResets(input.userId, tx);
      const nowIso = this.clock.now().toISOString();
      const prevAccount = await this.getAccountRow(tx, input.userId, true);
      const prevExpiresAt =
        prevAccount.plan === "free_trial" ? null : prevAccount.billing_cycle_end;
      const currentBalance = await this.computeBalanceInQueryable(tx, input.userId);
      const planDef = PLANS[input.plan];
      const nextCycleEnd = addUtcMonths(nowIso, 1);

      if (currentBalance.monthlyRemainingMinutes > 0) {
        await tx`
          INSERT INTO minute_ledger (
            id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
          ) VALUES (
            ${randomUUID()},
            ${input.userId},
            NULL,
            'monthly_expire',
            'monthly',
            ${-currentBalance.monthlyRemainingMinutes},
            ${prevExpiresAt},
            ${`Replaced previous plan minutes upon switching to ${planDef.name}`},
            ${nowIso}
          )
        `;
      }

      const nextInterval =
        input.plan === "free_trial" ? null : (input.interval ?? "monthly");

      await tx`
        UPDATE accounts
        SET plan = ${input.plan},
            billing_interval = ${nextInterval},
            billing_cycle_start = ${nowIso},
            billing_cycle_end = ${nextCycleEnd}
        WHERE id = ${input.userId}
      `;

      const intervalLabel =
        input.interval === "annual" ? "annual billing, monthly reset" : "monthly";

      await tx`
        INSERT INTO minute_ledger (
          id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
        ) VALUES (
          ${randomUUID()},
          ${input.userId},
          NULL,
          'monthly_grant',
          'monthly',
          ${planDef.monthlyMinutes},
          ${input.plan === "free_trial" ? null : nextCycleEnd},
          ${`${planDef.name} allowance (${intervalLabel})`},
          ${nowIso}
        )
      `;

      return this.computeBalanceInQueryable(tx, input.userId);
    });
  }

  async grantTopupPack(input: {
    userId: string;
    pack: TopupPackDefinition;
    tx?: PgQueryable;
  }): Promise<TopupPackDto> {
    return this.runWithTx(input.tx, async (tx) => {
      await this.syncClockExpirationsAndResets(input.userId, tx);
      const nowIso = this.clock.now().toISOString();
      const expiresAt = addUtcMonths(nowIso, input.pack.validMonths);
      const packId = randomUUID();

      await tx`
        INSERT INTO topup_packs (
          id, account_id, pack_code, total_minutes, remaining_minutes, price_cents, expires_at, created_at
        ) VALUES (
          ${packId},
          ${input.userId},
          ${input.pack.code},
          ${input.pack.minutes},
          ${input.pack.minutes},
          ${input.pack.priceCents},
          ${expiresAt},
          ${nowIso}
        )
      `;

      await tx`
        INSERT INTO minute_ledger (
          id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
        ) VALUES (
          ${randomUUID()},
          ${input.userId},
          NULL,
          'topup_grant',
          'topup',
          ${input.pack.minutes},
          ${expiresAt},
          ${`Purchased ${input.pack.label} top-up pack (valid 12 months)`},
          ${nowIso}
        )
      `;

      return {
        id: packId,
        packCode: input.pack.code,
        label: input.pack.label,
        totalMinutes: input.pack.minutes,
        remainingMinutes: input.pack.minutes,
        priceCents: input.pack.priceCents,
        expiresAt,
        createdAt: nowIso
      };
    });
  }

  /**
   * Reserves minutes up front before processing: draws from monthly allowance
   * first, then active top-up packs ordered by earliest expiration.
   */
  async reserveForJob(input: {
    userId: string;
    jobId: string;
    minutes: number;
    tx?: PgQueryable;
  }): Promise<JobBillingMeta> {
    const minutes = Math.max(0, Math.floor(input.minutes));
    if (minutes === 0) {
      return { monthlyReserved: 0, topupAllocations: [], renderRefundedMinutes: 0 };
    }

    return this.runWithTx(input.tx, async (tx) => {
      await this.syncClockExpirationsAndResets(input.userId, tx);
      const balance = await this.computeBalanceInQueryable(tx, input.userId);
      if (minutes > balance.remainingMinutes) {
        throw new AppError(
          402,
          "OUT_OF_MINUTES",
          `This run requires ${minutes} processing minutes, but only ${balance.remainingMinutes} minutes remain.`
        );
      }

      const account = await this.getAccountRow(tx, input.userId, false);
      const nowIso = this.clock.now().toISOString();
      const monthlyExpiresAt =
        account.plan === "free_trial" ? null : this.resolveResetDate(account, nowIso);

      const monthlyReserved = Math.min(minutes, balance.monthlyRemainingMinutes);
      let topupNeeded = minutes - monthlyReserved;
      const topupAllocations: Array<{ packId: string; minutes: number }> = [];

      if (monthlyReserved > 0) {
        await tx`
          INSERT INTO minute_ledger (
            id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
          ) VALUES (
            ${randomUUID()},
            ${input.userId},
            ${input.jobId},
            'reserve',
            'monthly',
            ${-monthlyReserved},
            ${monthlyExpiresAt},
            ${`Reserved ${monthlyReserved} monthly minutes for analysis`},
            ${nowIso}
          )
        `;
      }

      if (topupNeeded > 0) {
        const packRows = await tx`
          SELECT id, account_id, pack_code, total_minutes, remaining_minutes, price_cents, expires_at, created_at
          FROM topup_packs
          WHERE account_id = ${input.userId}
            AND remaining_minutes > 0
            AND expires_at > ${nowIso}::timestamptz
          ORDER BY expires_at ASC, created_at ASC, seq ASC
          FOR UPDATE
        `;
        const activePacks = packRows.map((row) => topupPackRowSchema.parse(row));

        for (const pack of activePacks) {
          if (topupNeeded <= 0) break;
          const take = Math.min(topupNeeded, pack.remaining_minutes);
          if (take <= 0) continue;

          await tx`
            UPDATE topup_packs
            SET remaining_minutes = remaining_minutes - ${take}
            WHERE id = ${pack.id}
          `;

          topupAllocations.push({ packId: pack.id, minutes: take });
          topupNeeded -= take;
        }

        if (topupNeeded > 0) {
          throw new AppError(
            402,
            "OUT_OF_MINUTES",
            "Insufficient top-up minutes available to cover reservation."
          );
        }

        const totalTopupReserved = topupAllocations.reduce(
          (sum, item) => sum + item.minutes,
          0
        );
        await tx`
          INSERT INTO minute_ledger (
            id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
          ) VALUES (
            ${randomUUID()},
            ${input.userId},
            ${input.jobId},
            'reserve',
            'topup',
            ${-totalTopupReserved},
            NULL,
            ${`Reserved ${totalTopupReserved} top-up minutes for analysis`},
            ${nowIso}
          )
        `;
      }

      return {
        monthlyReserved,
        topupAllocations,
        renderRefundedMinutes: 0
      };
    });
  }

  async settleJob(input: {
    userId: string;
    jobId: string;
    reservedMinutes: number;
    settledMinutes: number;
    billingMeta: JobBillingMeta;
    tx?: PgQueryable;
  }): Promise<void> {
    const reserved = Math.max(0, Math.floor(input.reservedMinutes));
    const settled = Math.max(0, Math.min(reserved, Math.floor(input.settledMinutes)));
    if (reserved === 0) {
      return;
    }

    await this.runWithTx(input.tx, async (tx) => {
      const account = await this.getAccountRow(tx, input.userId, false);
      const nowIso = this.clock.now().toISOString();
      const monthlyExpiresAt =
        account.plan === "free_trial" ? null : this.resolveResetDate(account, nowIso);
      const primaryBucket = input.billingMeta.monthlyReserved > 0 ? "monthly" : "topup";

      await tx`
        INSERT INTO minute_ledger (
          id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
        ) VALUES (
          ${randomUUID()},
          ${input.userId},
          ${input.jobId},
          'settle',
          ${primaryBucket},
          0,
          ${primaryBucket === "monthly" ? monthlyExpiresAt : null},
          ${`Settled ${settled} source processing minutes (rendering included)`},
          ${nowIso}
        )
      `;

      const unspent = reserved - settled;
      if (unspent > 0) {
        await this.refundJob({
          userId: input.userId,
          jobId: input.jobId,
          minutes: unspent,
          billingMeta: input.billingMeta,
          reason: "Refunded unused reserved processing minutes",
          tx
        });
      }
    });
  }

  async refundJob(input: {
    userId: string;
    jobId: string;
    minutes: number;
    billingMeta: JobBillingMeta;
    reason: string;
    tx?: PgQueryable;
  }): Promise<JobBillingMeta> {
    const refundTotal = Math.max(0, Math.floor(input.minutes));
    if (refundTotal === 0) {
      return input.billingMeta;
    }

    return this.runWithTx(input.tx, async (tx) => {
      await this.syncClockExpirationsAndResets(input.userId, tx);
      const account = await this.getAccountRow(tx, input.userId, false);
      const nowIso = this.clock.now().toISOString();
      const monthlyExpiresAt =
        account.plan === "free_trial" ? null : this.resolveResetDate(account, nowIso);

      let remainingToRefund = refundTotal;
      let topupRefunded = 0;
      const nextAllocations = input.billingMeta.topupAllocations.map((a) => ({ ...a }));

      for (let i = nextAllocations.length - 1; i >= 0 && remainingToRefund > 0; i--) {
        const alloc = nextAllocations[i]!;
        if (alloc.minutes <= 0 || !isUuid(alloc.packId)) continue;
        const restore = Math.min(remainingToRefund, alloc.minutes);
        const packRows = await tx<Array<{ expires_at: Date | string }>>`
          SELECT expires_at FROM topup_packs WHERE id = ${alloc.packId} LIMIT 1
        `;
        const packExpiresAtRaw = packRows[0]?.expires_at;
        const packExpiresAt =
          packExpiresAtRaw instanceof Date ? packExpiresAtRaw.toISOString() : packExpiresAtRaw;

        if (packExpiresAt && packExpiresAt > nowIso) {
          await tx`
            UPDATE topup_packs
            SET remaining_minutes = remaining_minutes + ${restore}
            WHERE id = ${alloc.packId}
          `;
          alloc.minutes -= restore;
          topupRefunded += restore;
          remainingToRefund -= restore;
        }
      }

      if (topupRefunded > 0) {
        await tx`
          INSERT INTO minute_ledger (
            id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
          ) VALUES (
            ${randomUUID()},
            ${input.userId},
            ${input.jobId},
            'refund',
            'topup',
            ${topupRefunded},
            NULL,
            ${input.reason},
            ${nowIso}
          )
        `;
      }

      const monthlyRefund = remainingToRefund;
      if (monthlyRefund > 0) {
        await tx`
          INSERT INTO minute_ledger (
            id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
          ) VALUES (
            ${randomUUID()},
            ${input.userId},
            ${input.jobId},
            'refund',
            'monthly',
            ${monthlyRefund},
            ${monthlyExpiresAt},
            ${input.reason},
            ${nowIso}
          )
        `;
      }

      return {
        monthlyReserved: Math.max(0, input.billingMeta.monthlyReserved - remainingToRefund),
        topupAllocations: nextAllocations,
        renderRefundedMinutes: input.billingMeta.renderRefundedMinutes
      };
    });
  }

  /**
   * Settles partial or total render batch failures fairly: keeps charges only for
   * successful output and refunds the unrendered portion up to settled minutes.
   */
  async reconcileRenderBatchFailure(input: {
    userId: string;
    projectId: string;
    failedCount: number;
    totalCount: number;
    tx?: PgQueryable;
  }): Promise<number> {
    if (
      input.failedCount <= 0 ||
      input.totalCount <= 0 ||
      !isUuid(input.projectId) ||
      !isUuid(input.userId)
    ) {
      return 0;
    }

    return this.runWithTx(input.tx, async (tx) => {
      const jobRows = await tx<
        Array<{
          id: string;
          reserved_minutes: number;
          settled_minutes: number;
          billing_meta: unknown;
        }>
      >`
        SELECT id, reserved_minutes, settled_minutes, billing_meta
        FROM analysis_jobs
        WHERE project_id = ${input.projectId}
          AND account_id = ${input.userId}
          AND status = 'completed'
        ORDER BY created_at DESC, seq DESC
        LIMIT 1
        FOR UPDATE
      `;
      const rawJob = jobRows[0];
      if (!rawJob || rawJob.reserved_minutes <= 0) {
        return 0;
      }

      const parsedMeta = rawJob.billing_meta
        ? jobBillingMetaSchema.parse(unwrapJson(rawJob.billing_meta))
        : {
            monthlyReserved: rawJob.reserved_minutes,
            topupAllocations: [],
            renderRefundedMinutes: 0
          };

      const initialSettled = rawJob.settled_minutes + parsedMeta.renderRefundedMinutes;
      if (initialSettled <= 0) {
        return 0;
      }

      const targetRefund =
        input.failedCount >= input.totalCount
          ? initialSettled
          : Math.round((initialSettled * input.failedCount) / input.totalCount);

      const additionalRefund = Math.max(
        0,
        Math.min(rawJob.settled_minutes, targetRefund - parsedMeta.renderRefundedMinutes)
      );

      if (additionalRefund <= 0) {
        return 0;
      }

      const reason =
        input.failedCount >= input.totalCount
          ? `Full render failure refund (${input.failedCount}/${input.totalCount} clips failed)`
          : `Partial render failure refund (${input.failedCount}/${input.totalCount} clips failed; kept charge for rendered clips)`;

      const updatedMeta = await this.refundJob({
        userId: input.userId,
        jobId: rawJob.id,
        minutes: additionalRefund,
        billingMeta: parsedMeta,
        reason,
        tx
      });
      updatedMeta.renderRefundedMinutes += additionalRefund;

      await tx`
        UPDATE analysis_jobs
        SET settled_minutes = GREATEST(0, settled_minutes - ${additionalRefund}),
            billing_meta = ${tx.json(toPgJsonValue(updatedMeta))}
        WHERE id = ${rawJob.id}
      `;

      return additionalRefund;
    });
  }

  async getUncoveredSeconds(
    sourceId: string,
    language: string,
    timeframeStartSec: number,
    timeframeEndSec: number,
    tx?: PgQueryable
  ): Promise<number> {
    const startSec = Math.max(0, Math.floor(timeframeStartSec));
    const endSec = Math.max(startSec, Math.floor(timeframeEndSec));
    if (!isUuid(sourceId)) {
      return computeUncoveredSeconds(startSec, endSec, []);
    }
    const sql = tx ?? requirePg(this.pg);
    const rows = await sql`
      SELECT covered_start_sec, covered_end_sec
      FROM cached_transcripts
      WHERE source_id = ${sourceId} AND language = ${language}
    `;
    const intervals = rows.map((row) => {
      const parsed = transcriptIntervalRowSchema.parse(row);
      return {
        start: parsed.covered_start_sec,
        end: parsed.covered_end_sec
      };
    });
    return computeUncoveredSeconds(startSec, endSec, intervals);
  }

  buildOutOfMinutesOptions(input: {
    balance: BalanceSummaryDto;
    timeframeStartSec: number;
    timeframeEndSec: number;
    billedMinutes: number;
  }): OutOfMinutesOptionsDto {
    const remaining = Math.max(0, input.balance.remainingMinutes);
    const required = Math.max(0, input.billedMinutes);
    const shortfall = Math.max(0, required - remaining);

    const trialCap = PLANS.free_trial.trialMaxSourceMinutes ?? 10;
    const maxAffordableMinutes =
      input.balance.plan === "free_trial"
        ? Math.min(remaining, trialCap)
        : remaining;

    const trimAvailable = maxAffordableMinutes >= 1;
    const suggestedStartSec = Math.max(0, Math.floor(input.timeframeStartSec));
    const suggestedEndSec = trimAvailable
      ? Math.min(
          Math.floor(input.timeframeEndSec),
          suggestedStartSec + maxAffordableMinutes * 60
        )
      : suggestedStartSec;

    const chosenPack =
      TOPUP_PACKS.find((p) => p.minutes >= Math.max(1, shortfall)) ??
      TOPUP_PACKS[TOPUP_PACKS.length - 1]!;

    const topUpAvailable = input.balance.plan !== "free_trial";

    const upgradeAvailable = input.balance.plan !== "agency";
    const targetPlan: Exclude<PlanTier, "free_trial"> =
      input.balance.plan === "free_trial" ? "pro" : "agency";
    const targetPlanDef = PLANS[targetPlan];

    let recommendedOption: OutOfMinutesOptionKind;
    if (trimAvailable) {
      recommendedOption = "trim_timeframe";
    } else if (
      topUpAvailable &&
      (!upgradeAvailable ||
        (shortfall <= chosenPack.minutes &&
          chosenPack.priceCents < targetPlanDef.monthlyPriceCents))
    ) {
      recommendedOption = "top_up";
    } else {
      recommendedOption = "upgrade";
    }

    return {
      requiredMinutes: required,
      remainingMinutes: remaining,
      shortfallMinutes: shortfall,
      recommendedOption,
      trimTimeframe: {
        available: trimAvailable,
        maxAffordableMinutes,
        suggestedStartSec,
        suggestedEndSec,
        estimatedCostCents: 0,
        label: "Trim processing timeframe",
        description: trimAvailable
          ? `Analyze ${maxAffordableMinutes} min (${formatDurationShort(
              suggestedStartSec
            )}–${formatDurationShort(suggestedEndSec)}) within your existing balance at $0 extra cost.`
          : "No minutes remain in your current balance—trimming requires at least 1 available minute."
      },
      topUp: {
        available: topUpAvailable,
        packCode: chosenPack.code,
        packLabel: chosenPack.label,
        minutes: chosenPack.minutes,
        priceCents: chosenPack.priceCents,
        validMonths: chosenPack.validMonths,
        description: topUpAvailable
          ? `Add ${chosenPack.label} for $${(chosenPack.priceCents / 100).toFixed(
              0
            )} (valid ${chosenPack.validMonths} months, used after monthly allowance).`
          : `Top-up packs unlock after upgrading from Free Trial (${chosenPack.label} for $${(
              chosenPack.priceCents / 100
            ).toFixed(0)} on paid plans).`
      },
      upgrade: {
        available: upgradeAvailable,
        targetPlan,
        planName: targetPlanDef.name,
        monthlyPriceCents: targetPlanDef.monthlyPriceCents,
        annualMonthlyEquivalentCents: targetPlanDef.annualMonthlyEquivalentCents,
        monthlyMinutes: targetPlanDef.monthlyMinutes,
        additionalMinutes: Math.max(
          0,
          targetPlanDef.monthlyMinutes - input.balance.monthlyLimitMinutes
        ),
        description: upgradeAvailable
          ? `Upgrade to ${targetPlanDef.name} ($${(
              targetPlanDef.monthlyPriceCents / 100
            ).toFixed(0)}/mo) for ${targetPlanDef.monthlyMinutes.toLocaleString()} processing minutes/month.`
          : "You are already on the highest tier (Agency)."
      }
    };
  }

  async estimateCost(input: {
    userId: string;
    sourceId?: string | null;
    language?: string;
    timeframeStartSec: number;
    timeframeEndSec: number;
  }, tx?: PgQueryable): Promise<CostPreviewDto> {
    const balance = await this.getBalanceSummary(input.userId, tx);
    const startSec = Math.max(0, Math.floor(input.timeframeStartSec));
    const endSec = Math.max(startSec, Math.floor(input.timeframeEndSec));
    const selectedDurationSec = endSec - startSec;
    const estimatedMinutes =
      selectedDurationSec === 0 ? 0 : Math.ceil(selectedDurationSec / 60);

    const uncoveredSeconds =
      input.sourceId && selectedDurationSec > 0
        ? await this.getUncoveredSeconds(
            input.sourceId,
            input.language ?? "en",
            startSec,
            endSec,
            tx
          )
        : selectedDurationSec;

    const billedMinutes =
      uncoveredSeconds === 0 ? 0 : Math.ceil(uncoveredSeconds / 60);
    const reusedMinutes = Math.max(0, estimatedMinutes - billedMinutes);
    const remainingAfterRunMinutes = balance.remainingMinutes - billedMinutes;
    const trialCap = PLANS.free_trial.trialMaxSourceMinutes ?? 10;
    const exceedsBalance = billedMinutes > balance.remainingMinutes;
    const exceedsTrialCap = balance.plan === "free_trial" && billedMinutes > trialCap;

    return {
      timeframeStartSec: startSec,
      timeframeEndSec: endSec,
      selectedDurationSec,
      estimatedMinutes,
      reusedMinutes,
      billedMinutes,
      remainingAfterRunMinutes,
      exceedsBalance,
      exceedsTrialCap,
      outOfMinutes:
        exceedsBalance || exceedsTrialCap
          ? this.buildOutOfMinutesOptions({
              balance,
              timeframeStartSec: startSec,
              timeframeEndSec: endSec,
              billedMinutes
            })
          : null
    };
  }

  async listTopupPacks(userId: string): Promise<TopupPackDto[]> {
    await this.syncClockExpirationsAndResets(userId);
    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT id, account_id, pack_code, total_minutes, remaining_minutes, price_cents, expires_at, created_at
      FROM topup_packs
      WHERE account_id = ${userId}
      ORDER BY created_at DESC, seq DESC
    `;
    return rows.map((raw) => {
      const row = topupPackRowSchema.parse(raw);
      const def = getTopupPackByCode(row.pack_code);
      return {
        id: row.id,
        packCode: row.pack_code,
        label: def?.label ?? `${row.total_minutes} minutes`,
        totalMinutes: row.total_minutes,
        remainingMinutes: row.remaining_minutes,
        priceCents: row.price_cents,
        expiresAt: row.expires_at,
        createdAt: row.created_at
      };
    });
  }

  async listLedgerEntries(userId: string): Promise<MinuteLedgerEntryDto[]> {
    await this.syncClockExpirationsAndResets(userId);
    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT id, account_id, job_id, entry_type, bucket, minutes_delta, expires_at, note, created_at
      FROM minute_ledger
      WHERE account_id = ${userId}
      ORDER BY created_at DESC, seq DESC
    `;
    return rows.map((raw) => {
      const row = ledgerRowSchema.parse(raw);
      return {
        id: row.id,
        userId: row.account_id,
        jobId: row.job_id,
        entryType: row.entry_type,
        bucket: row.bucket,
        minutesDelta: row.minutes_delta,
        expiresAt: row.expires_at,
        note: row.note,
        createdAt: row.created_at
      };
    });
  }
}

function pgCountRowSchemaSafe(row: unknown): number {
  return countRowSchema.parse(row).cnt;
}
