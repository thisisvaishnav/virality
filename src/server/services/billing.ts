import { PLANS, getTopupPackByCode } from "../../shared/plans.js";
import {
  PAID_CLIP_RETENTION_DAYS,
  PAID_SOURCE_RETENTION_DAYS,
  addDaysIso
} from "../../shared/retention.js";
import {
  type BillingInterval,
  type BillingSummaryDto,
  type DowngradePreviewDto,
  type PlanTier,
  type TopupPackDto,
  type UserDto
} from "../../shared/types.js";
import type { BillingPort, Clock, EmailPort, TeamInviteEmailInput } from "../adapters/ports.js";
import { runInTransaction, type AppDatabase } from "../db/database.js";
import type { AnalyticsService } from "./analytics.js";
import { AppError } from "./errors.js";
import type { LedgerService } from "./ledger.js";
import { restoreSuspendedSeatsFifo } from "./seat-helpers.js";
import { toUserDto } from "./user-dto.js";

const DEFAULT_CLOCK: Clock = {
  now: () => new Date()
};

/**
 * Owns Pro/Agency plan upgrades, 20%-off annual billing, top-up pack purchases,
 * Agency extra seats, and billing summary/ledger views.
 */
export class BillingService {
  private readonly db: AppDatabase;
  private readonly billingPort: BillingPort;
  private readonly ledger: LedgerService;
  private readonly analytics: AnalyticsService;
  private readonly clock: Clock;
  private readonly emailPort?: EmailPort;

  constructor(
    db: AppDatabase,
    billingPort: BillingPort,
    ledger: LedgerService,
    analytics: AnalyticsService,
    clock: Clock = DEFAULT_CLOCK,
    emailPort?: EmailPort
  ) {
    this.db = db;
    this.billingPort = billingPort;
    this.ledger = ledger;
    this.analytics = analytics;
    this.clock = clock;
    this.emailPort = emailPort;
  }

  private async dispatchInviteEmails(invites: TeamInviteEmailInput[]): Promise<void> {
    if (!this.emailPort) {
      return;
    }
    for (const invite of invites) {
      await this.emailPort.sendTeamInviteEmail(invite);
    }
  }

  private getUser(userId: string): UserDto {
    const raw = this.db
      .prepare(
        `SELECT id, email, email_verified_at, plan, billing_interval,
                billing_cycle_start, billing_cycle_end, extra_seats,
                hide_waiting_game, created_at
         FROM users WHERE id = ?`
      )
      .get(userId);
    if (!raw) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    return toUserDto(raw);
  }

  getBillingSummary(userId: string): BillingSummaryDto {
    const balance = this.ledger.getBalanceSummary(userId);
    const user = this.getUser(userId);
    const planDef = PLANS[user.plan];
    const topupPacks = this.ledger.listTopupPacks(userId);
    const ledger = this.ledger.listLedgerEntries(userId);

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

  getDowngradePreview(userId: string, targetPlan: PlanTier): DowngradePreviewDto {
    const user = this.getUser(userId);
    const isDowngradeOffAgency = user.plan === "agency" && targetPlan !== "agency";
    const seatsToSuspendCount = isDowngradeOffAgency
      ? (
          this.db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM team_seats
               WHERE account_user_id = ? AND status IN ('invited', 'active')`
            )
            .get(userId) as { cnt: number }
        ).cnt
      : 0;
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
    const prevUser = this.getUser(input.userId);
    const planDef = PLANS[input.plan];

    const checkout = await this.billingPort.checkoutPlan({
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

    let pendingInviteEmails: TeamInviteEmailInput[] = [];

    runInTransaction(this.db, () => {
      this.ledger.applyPlanChange({
        userId: input.userId,
        plan: input.plan,
        interval: input.interval
      });

      // Reset extra_seats and suspend member seats if downgrading out of Agency
      if (input.plan !== "agency" && prevUser.extraSeats > 0) {
        this.db
          .prepare(`UPDATE users SET extra_seats = 0 WHERE id = ?`)
          .run(input.userId);
      }

      if (prevUser.plan === "agency" && input.plan !== "agency") {
        const suspendedAtIso = this.clock.now().toISOString();
        this.db
          .prepare(
            `UPDATE team_seats
             SET status = 'suspended',
                 suspended_at = ?,
                 invite_token_hash = NULL,
                 invite_expires_at = NULL
             WHERE account_user_id = ? AND status IN ('invited', 'active')`
          )
          .run(suspendedAtIso, input.userId);

        this.db
          .prepare(`DELETE FROM sessions WHERE user_id = ? AND seat_id IS NOT NULL`)
          .run(input.userId);
      }

      if (input.plan === "agency") {
        pendingInviteEmails = restoreSuspendedSeatsFifo(
          this.db,
          this.clock,
          input.userId,
          prevUser.email
        );
      }

      // Restore non-deleted trial projects/sources/clips upon upgrading to a paid plan
      // and apply paid 30-day source / 90-day clip retention from upgrade time.
      if (prevUser.plan === "free_trial") {
        const now = this.clock.now();
        const sourceRetentionIso = addDaysIso(now, PAID_SOURCE_RETENTION_DAYS);
        const clipRetentionIso = addDaysIso(now, PAID_CLIP_RETENTION_DAYS);

        this.db
          .prepare(
            `UPDATE sources
             SET status = CASE WHEN status = 'expired' THEN 'ready' ELSE status END,
                 retention_expires_at = ?
             WHERE user_id = ? AND deleted_at IS NULL AND status != 'deleted'`
          )
          .run(sourceRetentionIso, input.userId);

        this.db
          .prepare(
            `UPDATE projects
             SET status = CASE
                   WHEN status != 'expired' THEN status
                   WHEN EXISTS (
                     SELECT 1 FROM analysis_jobs aj
                     WHERE aj.project_id = projects.id AND aj.status = 'completed'
                   ) THEN 'needs_review'
                   ELSE 'configuring'
                 END,
                 expires_at = NULL,
                 is_trial = 0,
                 source_retention_expires_at = ?,
                 clip_retention_expires_at = CASE
                   WHEN EXISTS (
                     SELECT 1 FROM clips c
                     WHERE c.project_id = projects.id AND c.deleted_at IS NULL
                   ) THEN ?
                   ELSE NULL
                 END
             WHERE user_id = ? AND deleted_at IS NULL AND status != 'deleted'`
          )
          .run(sourceRetentionIso, clipRetentionIso, input.userId);

        this.db
          .prepare(
            `UPDATE clips
             SET retention_expires_at = ?
             WHERE deleted_at IS NULL
               AND project_id IN (
                 SELECT id FROM projects
                 WHERE user_id = ? AND deleted_at IS NULL AND status != 'deleted'
               )`
          )
          .run(clipRetentionIso, input.userId);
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

    await this.dispatchInviteEmails(pendingInviteEmails);

    return {
      subscriptionRef: checkout.subscriptionRef,
      monthlyEquivalentCents,
      annualTotalCents,
      summary: this.getBillingSummary(input.userId)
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
    const packDef = getTopupPackByCode(input.packCode);
    if (!packDef) {
      throw new AppError(400, "INVALID_TOPUP_PACK", "Unknown top-up pack code.");
    }

    const user = this.getUser(input.userId);
    if (user.plan === "free_trial") {
      throw new AppError(
        403,
        "PAID_PLAN_REQUIRED",
        "Upgrade to Pro or Agency before purchasing top-up packs."
      );
    }

    const payment = await this.billingPort.purchaseTopup({
      userId: input.userId,
      packCode: packDef.code,
      priceCents: packDef.priceCents
    });

    const pack = this.ledger.grantTopupPack({
      userId: input.userId,
      pack: packDef
    });

    return {
      paymentRef: payment.paymentRef,
      pack,
      summary: this.getBillingSummary(input.userId)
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
    const user = this.getUser(input.userId);
    if (user.plan !== "agency") {
      throw new AppError(
        403,
        "AGENCY_PLAN_REQUIRED",
        "Extra team seats are available on the Agency plan."
      );
    }

    const payment = await this.billingPort.addExtraSeats({
      userId: input.userId,
      seats: input.addSeats
    });

    const pendingInviteEmails = runInTransaction(this.db, () => {
      this.db
        .prepare(`UPDATE users SET extra_seats = extra_seats + ? WHERE id = ?`)
        .run(input.addSeats, input.userId);

      return restoreSuspendedSeatsFifo(this.db, this.clock, input.userId, user.email);
    });

    await this.dispatchInviteEmails(pendingInviteEmails);

    const summary = this.getBillingSummary(input.userId);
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
