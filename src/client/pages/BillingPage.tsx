import { useEffect, useState } from "react";
import { formatPriceFromCents } from "../../shared/marketing.js";
import { PLANS, TOPUP_PACKS } from "../../shared/plans.js";
import type {
  BillingInterval,
  BillingSummaryDto,
  DowngradePreviewDto,
  MinuteLedgerEntryDto,
  PlanTier
} from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { PageHeader } from "../components/layout/index.js";
import {
  Banner,
  DataTable,
  Field,
  HardwareChassis,
  Icon,
  Input,
  LoadingChassis,
  Modal,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography,
  type DataTableColumn
} from "../components/ui/index.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import "./workspaces-billing.css";

function formatDateUtc(isoDate: string | null): string {
  if (!isoDate) return "—";
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC"
  });
}

function formatPlanLabel(plan: PlanTier): string {
  return PLANS[plan].name;
}

const ENTRY_TYPE_LABELS: Record<string, string> = {
  monthly_grant: "Monthly grant",
  monthly_expire: "Monthly expiry",
  topup_grant: "Top-up pack",
  topup_expire: "Top-up expiry",
  reserve: "Reserved",
  settle: "Settled",
  refund: "Refund"
};

const LEDGER_COLUMNS: readonly DataTableColumn<MinuteLedgerEntryDto>[] = [
  {
    key: "event",
    header: "Event",
    cell: (entry) => (
      <Typography variant="label-lg" tone="default">
        {ENTRY_TYPE_LABELS[entry.entryType] ?? entry.entryType}
      </Typography>
    )
  },
  {
    key: "bucket",
    header: "Bucket",
    cell: (entry) => (
      <Typography variant="label-sm" tone="muted">
        {entry.bucket}
      </Typography>
    )
  },
  {
    key: "delta",
    header: "Delta",
    numeric: true,
    cell: (entry) => (
      <span
        className={
          entry.minutesDelta >= 0
            ? "sv-wb-ledger-delta-pos sv-tabular"
            : "sv-wb-ledger-delta-neg sv-tabular"
        }
      >
        {entry.minutesDelta > 0
          ? `+${entry.minutesDelta}`
          : String(entry.minutesDelta)}{" "}
        min
      </span>
    )
  },
  {
    key: "note",
    header: "Note",
    cell: (entry) => (
      <Typography variant="body-md" tone="muted">
        {entry.note ?? "—"}
      </Typography>
    )
  },
  {
    key: "date",
    header: "Date",
    numeric: true,
    cell: (entry) => (
      <Typography variant="label-sm" tone="muted" tabularNums>
        {formatDateUtc(entry.createdAt)}
      </Typography>
    )
  }
];

export function BillingPage() {
  const { session, refreshSession } = useAuth();
  const isOwner = session?.actor.isOwner ?? false;
  const [summary, setSummary] = useState<BillingSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [seatsToAdd, setSeatsToAdd] = useState<number>(1);
  const [pendingDowngrade, setPendingDowngrade] = useState<{
    plan: "pro";
    interval: BillingInterval;
    preview: DowngradePreviewDto;
  } | null>(null);

  const loadSummary = async () => {
    setError(null);
    try {
      const data = await api.getBillingSummary();
      setSummary(data);
      if (data.user.billingInterval) {
        setInterval(data.user.billingInterval);
      }
    } catch (err: unknown) {
      setError(err instanceof ApiClientError ? err.message : "Could not load billing summary.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOwner) {
      setLoading(false);
      return;
    }
    void loadSummary();
  }, [isOwner]);

  const performCheckout = async (plan: "pro" | "agency", checkoutInterval: BillingInterval) => {
    setError(null);
    setNotice(null);
    setBusyKey(`plan_${plan}`);
    try {
      await api.trackUpgradeIntent({ targetPlan: plan, source: "billing_page" });
      const res = await api.checkoutPlan({ plan, interval: checkoutInterval });
      setSummary(res.summary);
      setPendingDowngrade(null);
      await refreshSession();
      setNotice(
        `Active plan updated to ${PLANS[plan].name} (${
          checkoutInterval === "annual" ? "Annual · 20% off" : "Monthly"
        }) with ${PLANS[plan].monthlyMinutes.toLocaleString()} monthly minutes.`
      );
    } catch (err: unknown) {
      setError(err instanceof ApiClientError ? err.message : "Plan checkout failed.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleCheckout = async (plan: "pro" | "agency") => {
    if (summary?.user.plan === "agency" && plan === "pro") {
      setError(null);
      setNotice(null);
      setBusyKey("preview_pro");
      try {
        const preview = await api.getBillingDowngradePreview("pro");
        if (preview.seatsToSuspendCount > 0 || preview.extraSeatsToReset > 0) {
          setPendingDowngrade({ plan: "pro", interval, preview });
          setBusyKey(null);
          return;
        }
      } catch (err: unknown) {
        setError(
          err instanceof ApiClientError ? err.message : "Could not check downgrade impact."
        );
        setBusyKey(null);
        return;
      }
      setBusyKey(null);
    }

    await performCheckout(plan, interval);
  };

  const handleConfirmDowngrade = async () => {
    if (!pendingDowngrade) {
      return;
    }
    await performCheckout(pendingDowngrade.plan, pendingDowngrade.interval);
  };

  const handleBuyTopup = async (packCode: string) => {
    setError(null);
    setNotice(null);
    setBusyKey(`topup_${packCode}`);
    try {
      const res = await api.purchaseTopup(packCode);
      setSummary(res.summary);
      setNotice(
        `Added ${res.pack.label} top-up pack (valid through ${formatDateUtc(res.pack.expiresAt)}).`
      );
    } catch (err: unknown) {
      setError(err instanceof ApiClientError ? err.message : "Top-up purchase failed.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddSeats = async () => {
    setError(null);
    setNotice(null);
    setBusyKey("seats");
    try {
      const res = await api.addExtraSeats(seatsToAdd);
      setSummary(res.summary);
      await refreshSession();
      setNotice(
        `Added ${seatsToAdd} extra team seat${seatsToAdd === 1 ? "" : "s"} (${res.totalSeats} total).`
      );
    } catch (err: unknown) {
      setError(err instanceof ApiClientError ? err.message : "Could not add extra seats.");
    } finally {
      setBusyKey(null);
    }
  };

  if (session && !isOwner) {
    return (
      <AppShell>
        <HardwareChassis
          as="section"
          showScrews
          screwSize="md"
          className="sv-card-pad sv-stack-md"
          data-testid="billing-owner-only-guard"
        >
          <div className="sv-stack-sm">
            <div>
              <SkeuoBadge variant="warning" size="sm">
                <StatusLed size={7} tone="warning" />
                <span>Owner-only</span>
              </SkeuoBadge>
            </div>
            <Typography as="h1" variant="headline-md" tone="default">
              Account Owner controls billing
            </Typography>
            <Typography as="p" variant="body-md" tone="muted">
              You are signed in as a Member ({session.actor.email}). Only the Account Owner
              can view billing history, change Plans, purchase top-up packs, or manage Seats.
            </Typography>
          </div>
          <div className="sv-cluster">
            <SkeuoButton to="/app" variant="lime" size="md">
              Back to Dashboard
            </SkeuoButton>
            <SkeuoButton to="/app/workspaces" variant="tab" size="md">
              Go to Workspaces
            </SkeuoButton>
          </div>
        </HardwareChassis>
      </AppShell>
    );
  }

  if (loading) {
    return (
      <AppShell>
        <LoadingChassis label="Loading billing & minute ledger..." />
      </AppShell>
    );
  }

  if (!summary) {
    return (
      <AppShell>
        <HardwareChassis className="sv-card-pad">
          <Banner tone="danger" role="alert">
            {error ?? "Could not load billing summary."}
          </Banner>
        </HardwareChassis>
      </AppShell>
    );
  }

  const proPrice =
    interval === "annual"
      ? PLANS.pro.annualMonthlyEquivalentCents
      : PLANS.pro.monthlyPriceCents;
  const agencyPrice =
    interval === "annual"
      ? PLANS.agency.annualMonthlyEquivalentCents
      : PLANS.agency.monthlyPriceCents;

  const isCurrentPro = summary.user.plan === "pro" && summary.user.billingInterval === interval;
  const isCurrentAgency =
    summary.user.plan === "agency" && summary.user.billingInterval === interval;

  return (
    <AppShell>
      <div className="sv-stack-lg">
        <PageHeader
          eyebrow="Account Owner Console"
          title="Billing & Processing Minutes"
          description="Metered by processed source minutes, never per generated clip. Rendering is included with zero surprise overages."
          actions={
            <SkeuoBadge
              variant="lime"
              size="md"
              data-testid="billing-current-plan-badge"
            >
              <StatusLed size={8} tone="lime" />
              <span>
                {formatPlanLabel(summary.user.plan)}
                {summary.user.billingInterval
                  ? ` · ${summary.user.billingInterval === "annual" ? "Annual (20% off)" : "Monthly"}`
                  : ""}
              </span>
            </SkeuoBadge>
          }
        />

        {error ? (
          <Banner tone="danger" role="alert">
            {error}
          </Banner>
        ) : null}

        {notice ? (
          <Banner tone="lime" testId="billing-notice-banner">
            {notice}
          </Banner>
        ) : null}

        {/* Balance & Reset Overview */}
        <HardwareChassis
          as="section"
          showScrews
          screwSize="sm"
          className="sv-card-pad sv-stack-md"
          data-testid="billing-balance-card"
        >
          <div className="sv-wb-row-between">
            <Typography as="h2" variant="title-lg" tone="default">
              Current minute balance
            </Typography>
            <Typography variant="label-md" tone="muted">
              Next monthly reset:{" "}
              <strong
                className="sv-tone-default sv-tabular"
                data-testid="billing-reset-date"
              >
                {formatDateUtc(summary.balance.resetDate)}
              </strong>
            </Typography>
          </div>

          <div className="sv-grid-auto">
            <RecessedWell className="sv-well-pad sv-stack-xs">
              <Typography variant="label-sm" tone="muted">
                Total available
              </Typography>
              <span
                className="sv-type-headline-md sv-tone-lime sv-tabular"
                data-testid="billing-total-remaining"
              >
                {summary.balance.remainingMinutes.toLocaleString()} min
              </span>
            </RecessedWell>

            <RecessedWell className="sv-well-pad sv-stack-xs">
              <Typography variant="label-sm" tone="muted">
                Monthly plan minutes
              </Typography>
              <span
                className="sv-type-title-lg sv-tone-default sv-tabular"
                data-testid="billing-monthly-remaining"
              >
                {summary.balance.monthlyRemainingMinutes.toLocaleString()} /{" "}
                {summary.balance.monthlyLimitMinutes.toLocaleString()} min
              </span>
            </RecessedWell>

            <RecessedWell className="sv-well-pad sv-stack-xs">
              <Typography variant="label-sm" tone="muted">
                Top-up minutes (used after monthly)
              </Typography>
              <span
                className="sv-type-title-lg sv-tone-default sv-tabular"
                data-testid="billing-topup-remaining"
              >
                {summary.balance.topupRemainingMinutes.toLocaleString()} min
              </span>
            </RecessedWell>

            <RecessedWell className="sv-well-pad sv-stack-xs">
              <Typography variant="label-sm" tone="muted">
                Team seats
              </Typography>
              <span
                className="sv-type-title-lg sv-tone-default sv-tabular"
                data-testid="billing-total-seats"
              >
                {summary.totalSeats} seat{summary.totalSeats === 1 ? "" : "s"} (
                {summary.includedSeats} included
                {summary.extraSeats > 0 ? ` + ${summary.extraSeats} extra` : ""})
              </span>
            </RecessedWell>
          </div>
        </HardwareChassis>

        {/* Plan Switcher with Monthly / Annual 20% Off Toggle */}
        <HardwareChassis
          as="section"
          showScrews
          screwSize="sm"
          className="sv-card-pad sv-stack-md"
          data-testid="billing-plans-section"
        >
          <div className="sv-wb-row-between">
            <div className="sv-stack-xs" style={{ minWidth: 0, flex: "1 1 280px" }}>
              <Typography as="h2" variant="title-lg" tone="default">
                Plans &amp; annual billing
              </Typography>
              <Typography as="p" variant="body-md" tone="muted">
                Annual billing saves 20% with monthly-equivalent pricing while keeping predictable
                monthly minute resets (no giant yearly pool).
              </Typography>
            </div>
            <RecessedWell
              className="sv-wb-billing-toggle"
              role="group"
              aria-label="Billing interval"
            >
              <SkeuoButton
                variant={interval === "monthly" ? "tab-active" : "tab"}
                size="sm"
                data-testid="billing-interval-monthly"
                aria-pressed={interval === "monthly"}
                onClick={() => setInterval("monthly")}
              >
                Monthly
              </SkeuoButton>
              <SkeuoButton
                variant={interval === "annual" ? "tab-active" : "tab"}
                size="sm"
                data-testid="billing-interval-annual"
                aria-pressed={interval === "annual"}
                onClick={() => setInterval("annual")}
              >
                Annual (20% off)
              </SkeuoButton>
            </RecessedWell>
          </div>

          <div className="sv-grid-2">
            {/* Pro Plan */}
            <RecessedWell
              className={[
                "sv-wb-plan-card",
                summary.user.plan === "pro" ? "sv-wb-plan-card-active" : ""
              ]
                .filter(Boolean)
                .join(" ")}
              data-testid="billing-plan-pro"
            >
              <div className="sv-stack-md">
                <div className="sv-wb-row-between">
                  <Typography as="h3" variant="title-lg" tone="default">
                    Pro
                  </Typography>
                  <SkeuoBadge variant="lime" size="sm">
                    <StatusLed size={7} tone="lime" />
                    <span>{PLANS.pro.badge}</span>
                  </SkeuoBadge>
                </div>

                <div className="sv-wb-price-row">
                  <span
                    className="sv-type-headline-lg sv-tone-lime sv-tabular"
                    data-testid="billing-pro-price"
                  >
                    {formatPriceFromCents(proPrice)}
                  </span>
                  <Typography variant="body-md" tone="muted">
                    / month{interval === "annual" ? " (billed annually)" : ""}
                  </Typography>
                </div>

                <ul className="sv-wb-spec-list">
                  <li className="sv-wb-spec-item">
                    <Icon name="check" size={16} className="sv-wb-spec-icon" />
                    <Typography variant="body-md" tone="muted" tabularNums>
                      <strong className="sv-tone-default">
                        {PLANS.pro.monthlyMinutes.toLocaleString()} processing minutes
                      </strong>{" "}
                      / month (resets monthly)
                    </Typography>
                  </li>
                  <li className="sv-wb-spec-item">
                    <Icon name="check" size={16} className="sv-wb-spec-icon" />
                    <Typography variant="body-md" tone="muted">
                      {PLANS.pro.maxWorkspaces} client workspaces · 1 seat
                    </Typography>
                  </li>
                  <li className="sv-wb-spec-item">
                    <Icon name="check" size={16} className="sv-wb-spec-icon" />
                    <Typography variant="body-md" tone="muted">
                      1080p clean exports · No watermark · Direct YT &amp; IG publishing
                    </Typography>
                  </li>
                </ul>
              </div>

              <SkeuoButton
                variant="lime"
                size="md"
                fullWidth
                data-testid="checkout-pro-btn"
                disabled={busyKey !== null || isCurrentPro}
                onClick={() => void handleCheckout("pro")}
              >
                {busyKey === "plan_pro"
                  ? "Updating..."
                  : isCurrentPro
                    ? "Current plan"
                    : summary.user.plan === "pro"
                      ? `Switch Pro to ${interval}`
                      : "Switch to Pro"}
              </SkeuoButton>
            </RecessedWell>

            {/* Agency Plan */}
            <RecessedWell
              className={[
                "sv-wb-plan-card",
                summary.user.plan === "agency" ? "sv-wb-plan-card-active" : ""
              ]
                .filter(Boolean)
                .join(" ")}
              data-testid="billing-plan-agency"
            >
              <div className="sv-stack-md">
                <div className="sv-wb-row-between">
                  <Typography as="h3" variant="title-lg" tone="default">
                    Agency
                  </Typography>
                  <SkeuoBadge variant="neutral" size="sm">
                    Team scale
                  </SkeuoBadge>
                </div>

                <div className="sv-wb-price-row">
                  <span
                    className="sv-type-headline-lg sv-tone-default sv-tabular"
                    data-testid="billing-agency-price"
                  >
                    {formatPriceFromCents(agencyPrice)}
                  </span>
                  <Typography variant="body-md" tone="muted">
                    / month{interval === "annual" ? " (billed annually)" : ""}
                  </Typography>
                </div>

                <ul className="sv-wb-spec-list">
                  <li className="sv-wb-spec-item">
                    <Icon name="check" size={16} className="sv-wb-spec-icon" />
                    <Typography variant="body-md" tone="muted" tabularNums>
                      <strong className="sv-tone-default">
                        {PLANS.agency.monthlyMinutes.toLocaleString()} processing minutes
                      </strong>{" "}
                      / month (resets monthly)
                    </Typography>
                  </li>
                  <li className="sv-wb-spec-item">
                    <Icon name="check" size={16} className="sv-wb-spec-icon" />
                    <Typography variant="body-md" tone="muted" tabularNums>
                      {PLANS.agency.maxWorkspaces} client workspaces ·{" "}
                      {PLANS.agency.includedSeats} seats included (+ $29/mo extra seats)
                    </Typography>
                  </li>
                  <li className="sv-wb-spec-item">
                    <Icon name="check" size={16} className="sv-wb-spec-icon" />
                    <Typography variant="body-md" tone="muted">
                      1080p clean exports · Highest congestion priority
                    </Typography>
                  </li>
                </ul>
              </div>

              <SkeuoButton
                variant="lime"
                size="md"
                fullWidth
                data-testid="checkout-agency-btn"
                disabled={busyKey !== null || isCurrentAgency}
                onClick={() => void handleCheckout("agency")}
              >
                {busyKey === "plan_agency"
                  ? "Updating..."
                  : isCurrentAgency
                    ? "Current plan"
                    : summary.user.plan === "agency"
                      ? `Switch Agency to ${interval}`
                      : "Upgrade to Agency"}
              </SkeuoButton>
            </RecessedWell>
          </div>
        </HardwareChassis>

        {/* Agency Extra Seats + Top-up Packs */}
        <div className="sv-grid-2">
          <HardwareChassis
            as="section"
            showScrews
            screwSize="sm"
            className="sv-card-pad sv-stack-md"
            data-testid="billing-topups-section"
          >
            <div className="sv-stack-xs">
              <Typography as="h2" variant="title-lg" tone="default">
                Top-up minute packs
              </Typography>
              <Typography as="p" variant="body-md" tone="muted">
                Valid until used with a 12-month expiry. Consumed only after monthly plan minutes.
              </Typography>
            </div>

            <div className="sv-stack-sm">
              {TOPUP_PACKS.map((pack) => {
                const perMinCents = Math.round(pack.priceCents / pack.minutes);
                return (
                  <RecessedWell key={pack.code} className="sv-wb-list-item">
                    <div className="sv-stack-xs" style={{ minWidth: 0 }}>
                      <Typography variant="title-md" tone="default" tabularNums>
                        {pack.label}
                      </Typography>
                      <Typography variant="label-sm" tone="muted" tabularNums>
                        {formatPriceFromCents(pack.priceCents)} · {perMinCents}¢/min · 12-mo expiry
                      </Typography>
                    </div>
                    <SkeuoButton
                      variant="tab"
                      size="sm"
                      data-testid={`buy-topup-${pack.code}`}
                      disabled={summary.user.plan === "free_trial" || busyKey !== null}
                      onClick={() => void handleBuyTopup(pack.code)}
                    >
                      {busyKey === `topup_${pack.code}`
                        ? "Buying..."
                        : summary.user.plan === "free_trial"
                          ? "Paid plans only"
                          : "Buy pack"}
                    </SkeuoButton>
                  </RecessedWell>
                );
              })}
            </div>

            {summary.topupPacks.length > 0 ? (
              <div className="sv-stack-sm" data-testid="purchased-topup-packs">
                <Typography variant="label-lg" tone="default">
                  Your top-up packs
                </Typography>
                {summary.topupPacks.map((pack) => (
                  <RecessedWell key={pack.id} className="sv-wb-list-item">
                    <Typography variant="body-md" tone="default" tabularNums>
                      {pack.label} · <strong>{pack.remainingMinutes}</strong> / {pack.totalMinutes}{" "}
                      min left
                    </Typography>
                    <Typography variant="label-sm" tone="muted" tabularNums>
                      Expires {formatDateUtc(pack.expiresAt)}
                    </Typography>
                  </RecessedWell>
                ))}
              </div>
            ) : null}
          </HardwareChassis>

          <HardwareChassis
            as="section"
            showScrews
            screwSize="sm"
            className="sv-card-pad sv-stack-md"
            data-testid="billing-seats-section"
          >
            <div className="sv-stack-xs">
              <Typography as="h2" variant="title-lg" tone="default">
                Agency team seats
              </Typography>
              <Typography as="p" variant="body-md" tone="muted" tabularNums>
                Agency includes {PLANS.agency.includedSeats} seats. Add extra seats at{" "}
                {formatPriceFromCents(PLANS.agency.extraSeatMonthlyCents ?? 2900)}/month per seat.
              </Typography>
            </div>

            <RecessedWell className="sv-well-pad sv-stack-xs">
              <Typography variant="label-sm" tone="muted">
                Active seats
              </Typography>
              <Typography variant="title-md" tone="default" tabularNums>
                {summary.totalSeats} total ({summary.includedSeats} included + {summary.extraSeats}{" "}
                add-on)
              </Typography>
            </RecessedWell>

            <div className="sv-wb-inline-form">
              <Field
                htmlFor="extra-seats-count"
                label="Add seats"
                className="sv-wb-extra-seats-field"
              >
                <Input
                  id="extra-seats-count"
                  type="number"
                  min={1}
                  max={20}
                  value={seatsToAdd}
                  disabled={summary.user.plan !== "agency"}
                  onChange={(event) =>
                    setSeatsToAdd(Math.max(1, Math.min(20, Number(event.target.value) || 1)))
                  }
                />
              </Field>
              <SkeuoButton
                variant="lime"
                size="md"
                data-testid="add-extra-seats-btn"
                disabled={summary.user.plan !== "agency" || busyKey !== null}
                onClick={() => void handleAddSeats()}
              >
                {busyKey === "seats"
                  ? "Adding..."
                  : summary.user.plan !== "agency"
                    ? "Requires Agency plan"
                    : `Add ${seatsToAdd} seat${seatsToAdd === 1 ? "" : "s"}`}
              </SkeuoButton>
            </div>
          </HardwareChassis>
        </div>

        {/* Append-only Minute Ledger History */}
        <HardwareChassis
          as="section"
          showScrews
          screwSize="sm"
          className="sv-card-pad sv-stack-md"
          data-testid="billing-ledger-section"
        >
          <div className="sv-wb-row-between">
            <Typography as="h2" variant="title-lg" tone="default">
              Minute ledger history
            </Typography>
            <SkeuoBadge variant="neutral" size="sm">
              Append-only audit log
            </SkeuoBadge>
          </div>
          <DataTable
            columns={LEDGER_COLUMNS}
            rows={summary.ledger}
            getRowKey={(entry) => entry.id}
            caption="Minute ledger history"
            testId="minute-ledger-table"
          />
        </HardwareChassis>
      </div>

      <Modal
        open={Boolean(pendingDowngrade)}
        onClose={() => setPendingDowngrade(null)}
        closeDisabled={busyKey !== null}
        size="sm"
        showScrews
        testId="downgrade-confirm-modal"
        titleId="downgrade-modal-title"
        eyebrow={
          <SkeuoBadge variant="warning" size="sm">
            <StatusLed size={7} tone="warning" />
            <span>Confirm plan downgrade</span>
          </SkeuoBadge>
        }
        title="Downgrade from Agency to Pro?"
        footer={
          <>
            <SkeuoButton
              variant="tab"
              size="md"
              data-testid="cancel-downgrade-btn"
              disabled={busyKey !== null}
              onClick={() => setPendingDowngrade(null)}
            >
              Cancel
            </SkeuoButton>
            <SkeuoButton
              variant="lime"
              size="md"
              data-testid="confirm-downgrade-btn"
              disabled={busyKey !== null}
              onClick={() => void handleConfirmDowngrade()}
            >
              {busyKey === "plan_pro" ? "Downgrading..." : "Confirm downgrade to Pro"}
            </SkeuoButton>
          </>
        }
      >
        {pendingDowngrade ? (
          <RecessedWell className="sv-well-pad sv-stack-sm">
            <Typography variant="title-md" tone="default">
              {pendingDowngrade.preview.message}
            </Typography>
            <Typography as="p" variant="body-md" tone="muted">
              Teammate seats are suspended rather than deleted—your Workspaces, brand kits,
              and clips stay intact, and suspended Seats are restored automatically in order
              if you return to Agency.
              {pendingDowngrade.preview.extraSeatsToReset > 0
                ? ` ${pendingDowngrade.preview.extraSeatsToReset} extra add-on seat${pendingDowngrade.preview.extraSeatsToReset === 1 ? "" : "s"} will also be reset.`
                : ""}
            </Typography>
          </RecessedWell>
        ) : null}
      </Modal>
    </AppShell>
  );
}
