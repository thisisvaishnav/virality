import { z } from "zod";
import { PLANS, getTopupPackByCode } from "../../shared/plans.js";
import {
  PAID_CLIP_RETENTION_DAYS,
  PAID_SOURCE_RETENTION_DAYS,
  addDaysIso
} from "../../shared/retention.js";
import {
  BILLING_INTERVALS,
  PLAN_TIERS,
  type BillingInterval,
  type BillingSummaryDto,
  type DowngradePreviewDto,
  type PlanTier,
  type TopupPackDto,
  type UserDto
} from "../../shared/types.js";
import type { AuthAdminPort, BillingPort, Clock } from "../adapters/ports.js";
import {
  isUuid,
  pgNullableTimestampSchema,
  pgTimestampSchema,
  requirePg,
  runPgTransaction,
  type PgQueryable,
  type PgSql
} from "../db/pg-client.js";
import type { AnalyticsService } from "./analytics.js";
import { AppError } from "./errors.js";
import type { LedgerService } from "./ledger.js";
import {
  dispatchPgRestoredSeatInvites,
  restorePgSuspendedSeatsFifoInTx,
  suspendPgNonOwnerSeatsInTx,
  type PendingSupabaseReinvite
} from "./pg-seats.js";

const DEFAULT_CLOCK: Clock = {
  now: () => new Date()
};

const accountBillingRowSchema = z.object({
  id: z.string(),
  owner_email: z.string(),
  plan: z.enum(PLAN_TIERS),
  billing_interval: z.enum(BILLING_INTERVALS).nullable(),
  billing_cycle_start: pgNullableTimestampSchema,
  billing_cycle_end: pgNullableTimestampSchema,
  extra_seats: z.number(),
  hide_waiting_game: z.boolean(),
  trial_ineligible: z.boolean(),
  created_at: pgTimestampSchema
});

const countRowSchema = z.object({
  cnt: z.coerce.number()
});

function toUserDto(raw: unknown): UserDto {
  const row = accountBillingRowSchema.parse(raw);
  return {
    id: row.id,
    email: row.owner_email,
    emailVerified: true,
    plan: row.plan,
    billingInterval: row.billing_interval,
    billingCycleStart: row.billing_cycle_start,
    billingCycleEnd: row.billing_cycle_end,
    extraSeats: row.extra_seats,
    hideWaitingGame: row.hide_waiting_game,
    trialIneligible: row.trial_ineligible,
    createdAt: row.created_at
  };
}

/**
 * Owns Pro/Agency plan upgrades, 20%-off annual billing, top-up pack purchases,
 * Agency extra seats, and billing summary/ledger views.
 */
export class BillingService {
  private readonly pg: PgSql | null;
  private readonly billingPort: BillingPort | null;
  private readonly ledger: LedgerService;
  private readonly analytics: AnalyticsService;
  private readonly clock: Clock;
  private readonly authAdmin: AuthAdminPort | null;
  private readonly appUrl: string;

  constructor(
    pg: PgSql | null,
    billingPort: BillingPort | null,
    ledger: LedgerService,
    analytics: AnalyticsService,
    clock: Clock = DEFAULT_CLOCK,
    authAdmin: AuthAdminPort | null = null,
    appUrl = "http://localhost:5173"
  ) {
    this.pg = pg;
    this.billingPort = billingPort;
    this.ledger = ledger;
    this.analytics = analytics;
    this.clock = clock;
    this.authAdmin = authAdmin;
    this.appUrl = appUrl.replace(/\/+$/, "");
  }

  private requireBillingPort(): BillingPort {
    if (!this.billingPort) {
      throw new AppError(503, "BILLING_UNAVAILABLE", "Billing purchases are not available on this deployment.");
    }
    return this.billingPort;
  }

  private async getUser(userId: string, queryable?: PgQueryable): Promise<UserDto> {
    if (!isUuid(userId)) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const q = queryable ?? requirePg(this.pg);
    const rows = await q`
      SELECT id, owner_email, plan, billing_interval,
             billing_cycle_start, billing_cycle_end, extra_seats,
             hide_waiting_game, trial_ineligible, created_at
      FROM accounts
      WHERE id = ${userId}
      LIMIT 1
    `;
    if (!rows[0]) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    return toUserDto(rows[0]);
  }

  async getBillingSummary(userId: string): Promise<BillingSummaryDto> {
    const balance = await this.ledger.getBalanceSummary(userId);
    const user = await this.getUser(userId);
    const planDef = PLANS[user.plan];
    const topupPacks = await this.ledger.listTopupPacks(userId);
    const ledger = await this.ledger.listLedgerEntries(userId);

    return {
      user,
      balance,
      includedSeats: planDef.includedSeats,
      extraSeats: user.extraSeats,
      totalSeats: planDef.includedSeats + user.extraSeats,
      extraSeatMonthlyCents: planDef.extraSeatMonthlyCents,
      topupPacks,
      ledger
    };
  }

  async getDowngradePreview(
    userId: string,
    targetPlan: PlanTier
  ): Promise<DowngradePreviewDto> {
    const user = await this.getUser(userId);
    const isDowngradeOffAgency = user.plan === "agency" && targetPlan !== "agency";
    let seatsToSuspendCount = 0;

    if (isDowngradeOffAgency) {
      const sql = requirePg(this.pg);
      const rows = await sql`
        SELECT COUNT(*)::int AS cnt
        FROM account_seats
        WHERE account_id = ${userId}
          AND status IN ('invited', 'active')
      `;
      seatsToSuspendCount = countRowSchema.parse(rows[0]).cnt;
    }

    const extraSeatsToReset = isDowngradeOffAgency ? user.extraSeats : 0;

    let message = "No active or pending teammate seats will be affected.";
    if (seatsToSuspendCount > 0) {
      message = `${seatsToSuspendCount} teammate${seatsToSuspendCount === 1 ? "" : "s"} will lose access. Their seats will be suspended and restored automatically if you return to Agency.`;
    } else if (extraSeatsToReset > 0) {
      message = `${extraSeatsToReset} extra seat${extraSeatsToReset === 1 ? "" : "s"} will be reset.`;
    }

    return {
      currentPlan: user.plan,
      targetPlan,
      seatsToSuspendCount,
      extraSeatsToReset,
      message
    };
  }

  async trackUpgradeIntent(input: {
    userId: string;
    workspaceId?: string | null;
    targetPlan?: Exclude<PlanTier, "free_trial">;
    source?: string;
  }): Promise<void> {
    await this.analytics.track({
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
      eventName: "upgrade_clicked",
      properties: {
        targetPlan: input.targetPlan ?? "pro",
        source: input.source ?? "app"
      }
    });
  }

  async checkoutPlan(input: {
    userId: string;
    workspaceId?: string | null;
    plan: Exclude<PlanTier, "free_trial">;
    interval: BillingInterval;
  }): Promise<{
    subscriptionRef: string;
    monthlyEquivalentCents: number;
    annualTotalCents: number | null;
    summary: BillingSummaryDto;
  }> {
    const billing = this.requireBillingPort();
    const prevUser = await this.getUser(input.userId);
    const planDef = PLANS[input.plan];

    const checkout = await billing.checkoutPlan({
      userId: input.userId,
      plan: input.plan,
      interval: input.interval
    });

    const monthlyEquivalentCents =
      input.interval === "annual"
        ? planDef.annualMonthlyEquivalentCents
        : planDef.monthlyPriceCents;
    const annualTotalCents =
      input.interval === "annual" ? monthlyEquivalentCents * 12 : null;

    const sql = requirePg(this.pg);
    let pendingReinvites: PendingSupabaseReinvite[] = [];

    await runPgTransaction(sql, async (tx) => {
      await this.ledger.applyPlanChange({
        userId: input.userId,
        plan: input.plan,
        interval: input.interval,
        tx
      });

      // Reset extra_seats and suspend member seats if downgrading out of Agency
      if (input.plan !== "agency" && prevUser.extraSeats > 0) {
        await tx`
          UPDATE accounts SET extra_seats = 0 WHERE id = ${input.userId}
        `;
      }

      if (prevUser.plan === "agency" && input.plan !== "agency") {
        const suspendedAtIso = this.clock.now().toISOString();
        await suspendPgNonOwnerSeatsInTx(tx, input.userId, suspendedAtIso);
      }

      if (input.plan === "agency") {
        pendingReinvites = await restorePgSuspendedSeatsFifoInTx(tx, {
          accountId: input.userId,
          appUrl: this.appUrl
        });
      }

      // Restore non-deleted trial projects/sources/clips upon upgrading to a paid plan
      // and apply paid 30-day source / 90-day clip retention from upgrade time.
      if (prevUser.plan === "free_trial") {
        const now = this.clock.now();
        const sourceRetentionIso = addDaysIso(now, PAID_SOURCE_RETENTION_DAYS);
        const clipRetentionIso = addDaysIso(now, PAID_CLIP_RETENTION_DAYS);

        await tx`
          UPDATE sources
          SET status = CASE WHEN status = 'expired' AND failure_code IS DISTINCT FROM 'MEDIA_PURGED'
                            THEN 'ready' ELSE status END,
              retention_expires_at = ${sourceRetentionIso}
          WHERE account_id = ${input.userId}
            AND deleted_at IS NULL
            AND status != 'deleted'
        `;

        await tx`
          UPDATE projects
          SET status = CASE
                WHEN status != 'expired' THEN status
                WHEN EXISTS (
                  SELECT 1 FROM analysis_jobs aj
                  WHERE aj.project_id = projects.id AND aj.status = 'completed'
                ) THEN 'needs_review'
                ELSE 'configuring'
              END,
              expires_at = NULL,
              is_trial = false,
              source_retention_expires_at = ${sourceRetentionIso},
              clip_retention_expires_at = CASE
                WHEN EXISTS (
                  SELECT 1 FROM clips c
                  WHERE c.project_id = projects.id AND c.deleted_at IS NULL
                ) THEN ${clipRetentionIso}::timestamptz
                ELSE NULL
              END
          WHERE account_id = ${input.userId}
            AND deleted_at IS NULL
            AND status != 'deleted'
        `;

        await tx`
          UPDATE clips
          SET retention_expires_at = ${clipRetentionIso}
          WHERE deleted_at IS NULL
            AND project_id IN (
              SELECT id FROM projects
              WHERE account_id = ${input.userId}
                AND deleted_at IS NULL
                AND status != 'deleted'
            )
        `;
      }
    });

    await this.analytics.track({
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
      eventName: "upgrade_completed",
      properties: {
        fromPlan: prevUser.plan,
        toPlan: input.plan,
        interval: input.interval,
        monthlyEquivalentCents
      }
    });

    await dispatchPgRestoredSeatInvites({
      sql,
      authAdmin: this.authAdmin,
      accountId: input.userId,
      reinvites: pendingReinvites
    });

    return {
      subscriptionRef: checkout.subscriptionRef,
      monthlyEquivalentCents,
      annualTotalCents,
      summary: await this.getBillingSummary(input.userId)
    };
  }

  async purchaseTopup(input: {
    userId: string;
    packCode: string;
  }): Promise<{
    paymentRef: string;
    pack: TopupPackDto;
    summary: BillingSummaryDto;
  }> {
    const billing = this.requireBillingPort();
    const packDef = getTopupPackByCode(input.packCode);
    if (!packDef) {
      throw new AppError(400, "INVALID_TOPUP_PACK", "Unknown top-up pack code.");
    }

    const user = await this.getUser(input.userId);
    if (user.plan === "free_trial") {
      throw new AppError(
        403,
        "PAID_PLAN_REQUIRED",
        "Upgrade to Pro or Agency before purchasing top-up packs."
      );
    }

    const payment = await billing.purchaseTopup({
      userId: input.userId,
      packCode: packDef.code,
      priceCents: packDef.priceCents
    });

    const pack = await this.ledger.grantTopupPack({
      userId: input.userId,
      pack: packDef
    });

    return {
      paymentRef: payment.paymentRef,
      pack,
      summary: await this.getBillingSummary(input.userId)
    };
  }

  async addExtraSeats(input: {
    userId: string;
    addSeats: number;
  }): Promise<{
    paymentRef: string;
    extraSeats: number;
    totalSeats: number;
    monthlySeatAddonCents: number;
    summary: BillingSummaryDto;
  }> {
    const billing = this.requireBillingPort();
    const user = await this.getUser(input.userId);
    if (user.plan !== "agency") {
      throw new AppError(
        403,
        "AGENCY_PLAN_REQUIRED",
        "Extra team seats are available on the Agency plan."
      );
    }

    const payment = await billing.addExtraSeats({
      userId: input.userId,
      seats: input.addSeats
    });

    const sql = requirePg(this.pg);
    const pendingReinvites = await runPgTransaction(sql, async (tx) => {
      await tx`
        UPDATE accounts
        SET extra_seats = extra_seats + ${input.addSeats}
        WHERE id = ${input.userId}
      `;

      return restorePgSuspendedSeatsFifoInTx(tx, {
        accountId: input.userId,
        appUrl: this.appUrl
      });
    });

    await dispatchPgRestoredSeatInvites({
      sql,
      authAdmin: this.authAdmin,
      accountId: input.userId,
      reinvites: pendingReinvites
    });

    const summary = await this.getBillingSummary(input.userId);
    const perSeatCents = PLANS.agency.extraSeatMonthlyCents ?? 2900;

    return {
      paymentRef: payment.paymentRef,
      extraSeats: summary.extraSeats,
      totalSeats: summary.totalSeats,
      monthlySeatAddonCents: summary.extraSeats * perSeatCents,
      summary
    };
  }
}
