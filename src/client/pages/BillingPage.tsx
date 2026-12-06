import { useEffect, useState } from "react";
import { formatPriceFromCents } from "../../shared/marketing.js";
import { PLANS, TOPUP_PACKS } from "../../shared/plans.js";
import type {
  BillingInterval,
  BillingSummaryDto,
  DowngradePreviewDto,
  PlanTier
} from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link } from "../lib/router.js";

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
      setNotice(`Added ${seatsToAdd} extra team seat${seatsToAdd === 1 ? "" : "s"} (${res.totalSeats} total).`);
    } catch (err: unknown) {
      setError(err instanceof ApiClientError ? err.message : "Could not add extra seats.");
    } finally {
      setBusyKey(null);
    }
  };

  if (session && !isOwner) {
    return (
      <AppShell>
        <section className="card stack-md" data-testid="billing-owner-only-guard">
          <div className="stack-sm">
            <span className="badge">Owner-only</span>
            <h1 style={{ margin: 0, fontSize: "1.5rem" }}>Account owner controls billing</h1>
            <p className="muted" style={{ margin: 0 }}>
              You are signed in as a team member ({session.actor.email}). Only the account owner
              can view billing history, change plans, purchase top-up packs, or manage team seats.
            </p>
          </div>
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <Link to="/app" className="btn btn-primary">
              Back to Dashboard
            </Link>
            <Link to="/app/workspaces" className="btn">
              Go to Workspaces
            </Link>
          </div>
        </section>
      </AppShell>
    );
  }

  if (loading) {
    return (
      <AppShell>
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            Loading billing &amp; minute ledger...
          </p>
        </div>
      </AppShell>
    );
  }

  if (!summary) {
    return (
      <AppShell>
        <div className="card">
          <div className="error-banner" role="alert">
            {error ?? "Could not load billing summary."}
          </div>
        </div>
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

  return (
    <AppShell>
      <div className="stack-lg">
        <div className="row-between">
          <div className="stack-sm">
            <h1 style={{ margin: 0, fontSize: "1.875rem" }}>Billing &amp; Processing Minutes</h1>
            <p className="muted" style={{ margin: 0 }}>
              Metered by processed source minutes, never per generated clip. Rendering is included
              with zero surprise overages.
            </p>
          </div>
          <span className="badge badge-lime" data-testid="billing-current-plan-badge">
            {formatPlanLabel(summary.user.plan)}
            {summary.user.billingInterval
              ? ` · ${summary.user.billingInterval === "annual" ? "Annual (20% off)" : "Monthly"}`
              : ""}
          </span>
        </div>

        {error ? (
          <div className="error-banner" role="alert">
            {error}
          </div>
        ) : null}

        {notice ? (
          <div className="pending-source-banner" data-testid="billing-notice-banner">
            <strong>{notice}</strong>
          </div>
        ) : null}

        {/* Balance & Reset Overview */}
        <section className="card stack-md" data-testid="billing-balance-card">
          <div className="row-between">
            <h2 style={{ margin: 0, fontSize: "1.125rem" }}>Current minute balance</h2>
            <span className="muted" style={{ fontSize: "0.875rem" }}>
              Next monthly reset: <strong data-testid="billing-reset-date">{formatDateUtc(summary.balance.resetDate)}</strong>
            </span>
          </div>

          <div className="kv-list">
            <div className="kv-item">
              <span className="kv-label">Total available</span>
              <span className="kv-value" data-testid="billing-total-remaining">
                {summary.balance.remainingMinutes.toLocaleString()} min
              </span>
            </div>
            <div className="kv-item">
              <span className="kv-label">Monthly plan minutes</span>
              <span className="kv-value" data-testid="billing-monthly-remaining">
                {summary.balance.monthlyRemainingMinutes.toLocaleString()} /{" "}
                {summary.balance.monthlyLimitMinutes.toLocaleString()} min
              </span>
            </div>
            <div className="kv-item">
              <span className="kv-label">Top-up minutes (used after monthly)</span>
              <span className="kv-value" data-testid="billing-topup-remaining">
                {summary.balance.topupRemainingMinutes.toLocaleString()} min
              </span>
            </div>
            <div className="kv-item">
              <span className="kv-label">Team seats</span>
              <span className="kv-value" data-testid="billing-total-seats">
                {summary.totalSeats} seat{summary.totalSeats === 1 ? "" : "s"} (
                {summary.includedSeats} included
                {summary.extraSeats > 0 ? ` + ${summary.extraSeats} extra` : ""})
              </span>
            </div>
          </div>
        </section>

        {/* Plan Switcher with Monthly / Annual 20% Off Toggle */}
        <section className="card stack-md" data-testid="billing-plans-section">
          <div className="row-between">
            <div className="stack-sm">
              <h2 style={{ margin: 0, fontSize: "1.125rem" }}>Plans &amp; annual billing</h2>
              <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                Annual billing saves 20% with monthly-equivalent pricing while keeping predictable
                monthly minute resets (no giant yearly pool).
              </p>
            </div>
            <div className="billing-toggle" role="group" aria-label="Billing interval">
              <button
                type="button"
                className={`btn btn-sm ${interval === "monthly" ? "btn-primary" : ""}`}
                data-testid="billing-interval-monthly"
                aria-pressed={interval === "monthly"}
                onClick={() => setInterval("monthly")}
              >
                Monthly
              </button>
              <button
                type="button"
                className={`btn btn-sm ${interval === "annual" ? "btn-primary" : ""}`}
                data-testid="billing-interval-annual"
                aria-pressed={interval === "annual"}
                onClick={() => setInterval("annual")}
              >
                Annual (20% off)
              </button>
            </div>
          </div>

          <div className="grid-2">
            {/* Pro Plan */}
            <article className="card-subtle stack-md" data-testid="billing-plan-pro">
              <div className="row-between">
                <strong>Pro</strong>
                <span className="badge badge-lime">{PLANS.pro.badge}</span>
              </div>
              <div className="pricing-price-row">
                <span className="pricing-amount" data-testid="billing-pro-price">
                  {formatPriceFromCents(proPrice)}
                </span>
                <span className="muted">
                  / month{interval === "annual" ? " (billed annually)" : ""}
                </span>
              </div>
              <ul className="pricing-specs">
                <li>
                  <strong>{PLANS.pro.monthlyMinutes.toLocaleString()} processing minutes</strong> /
                  month (resets monthly)
                </li>
                <li>{PLANS.pro.maxWorkspaces} client workspaces · 1 seat</li>
                <li>1080p clean exports · No watermark · Direct YT &amp; IG publishing</li>
              </ul>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="checkout-pro-btn"
                disabled={
                  busyKey !== null ||
                  (summary.user.plan === "pro" && summary.user.billingInterval === interval)
                }
                onClick={() => void handleCheckout("pro")}
              >
                {busyKey === "plan_pro"
                  ? "Updating..."
                  : summary.user.plan === "pro" && summary.user.billingInterval === interval
                    ? "Current plan"
                    : summary.user.plan === "pro"
                      ? `Switch Pro to ${interval}`
                      : "Switch to Pro"}
              </button>
            </article>

            {/* Agency Plan */}
            <article className="card-subtle stack-md" data-testid="billing-plan-agency">
              <div className="row-between">
                <strong>Agency</strong>
                <span className="badge">Team scale</span>
              </div>
              <div className="pricing-price-row">
                <span className="pricing-amount" data-testid="billing-agency-price">
                  {formatPriceFromCents(agencyPrice)}
                </span>
                <span className="muted">
                  / month{interval === "annual" ? " (billed annually)" : ""}
                </span>
              </div>
              <ul className="pricing-specs">
                <li>
                  <strong>{PLANS.agency.monthlyMinutes.toLocaleString()} processing minutes</strong>{" "}
                  / month (resets monthly)
                </li>
                <li>
                  {PLANS.agency.maxWorkspaces} client workspaces · {PLANS.agency.includedSeats} seats
                  included (+ $29/mo extra seats)
                </li>
                <li>1080p clean exports · Highest congestion priority</li>
              </ul>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="checkout-agency-btn"
                disabled={
                  busyKey !== null ||
                  (summary.user.plan === "agency" && summary.user.billingInterval === interval)
                }
                onClick={() => void handleCheckout("agency")}
              >
                {busyKey === "plan_agency"
                  ? "Updating..."
                  : summary.user.plan === "agency" && summary.user.billingInterval === interval
                    ? "Current plan"
                    : summary.user.plan === "agency"
                      ? `Switch Agency to ${interval}`
                      : "Upgrade to Agency"}
              </button>
            </article>
          </div>
        </section>

        {/* Agency Extra Seats + Top-up Packs */}
        <div className="grid-2">
          <section className="card stack-md" data-testid="billing-topups-section">
            <div className="stack-sm">
              <h2 style={{ margin: 0, fontSize: "1.125rem" }}>Top-up minute packs</h2>
              <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                Valid until used with a 12-month expiry. Consumed only after monthly plan minutes.
              </p>
            </div>
            <div className="stack-sm">
              {TOPUP_PACKS.map((pack) => {
                const perMinCents = Math.round(pack.priceCents / pack.minutes);
                return (
                  <div key={pack.code} className="kv-item row-between">
                    <div>
                      <strong>{pack.label}</strong>
                      <div className="muted" style={{ fontSize: "0.8125rem" }}>
                        {formatPriceFromCents(pack.priceCents)} · {perMinCents}¢/min · 12-mo expiry
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid={`buy-topup-${pack.code}`}
                      disabled={summary.user.plan === "free_trial" || busyKey !== null}
                      onClick={() => void handleBuyTopup(pack.code)}
                    >
                      {busyKey === `topup_${pack.code}`
                        ? "Buying..."
                        : summary.user.plan === "free_trial"
                          ? "Paid plans only"
                          : "Buy pack"}
                    </button>
                  </div>
                );
              })}
            </div>

            {summary.topupPacks.length > 0 ? (
              <div className="stack-sm" data-testid="purchased-topup-packs">
                <strong style={{ fontSize: "0.875rem" }}>Your top-up packs</strong>
                {summary.topupPacks.map((pack) => (
                  <div key={pack.id} className="card-subtle row-between" style={{ padding: "10px 12px" }}>
                    <span>
                      {pack.label} · <strong>{pack.remainingMinutes}</strong> / {pack.totalMinutes}{" "}
                      min left
                    </span>
                    <span className="muted" style={{ fontSize: "0.8125rem" }}>
                      Expires {formatDateUtc(pack.expiresAt)}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          <section className="card stack-md" data-testid="billing-seats-section">
            <div className="stack-sm">
              <h2 style={{ margin: 0, fontSize: "1.125rem" }}>Agency team seats</h2>
              <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                Agency includes {PLANS.agency.includedSeats} seats. Add extra seats at{" "}
                {formatPriceFromCents(PLANS.agency.extraSeatMonthlyCents ?? 2900)}/month per seat.
              </p>
            </div>
            <div className="kv-item row-between">
              <span className="kv-label">Active seats</span>
              <span className="kv-value">
                {summary.totalSeats} total ({summary.includedSeats} included + {summary.extraSeats}{" "}
                add-on)
              </span>
            </div>
            <div style={{ display: "flex", gap: "10px", alignItems: "flex-end", flexWrap: "wrap" }}>
              <div className="field" style={{ width: "120px" }}>
                <label htmlFor="extra-seats-count">Add seats</label>
                <input
                  id="extra-seats-count"
                  type="number"
                  min={1}
                  max={20}
                  className="input"
                  value={seatsToAdd}
                  disabled={summary.user.plan !== "agency"}
                  onChange={(event) =>
                    setSeatsToAdd(Math.max(1, Math.min(20, Number(event.target.value) || 1)))
                  }
                />
              </div>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="add-extra-seats-btn"
                disabled={summary.user.plan !== "agency" || busyKey !== null}
                onClick={() => void handleAddSeats()}
              >
                {busyKey === "seats"
                  ? "Adding..."
                  : summary.user.plan !== "agency"
                    ? "Requires Agency plan"
                    : `Add ${seatsToAdd} seat${seatsToAdd === 1 ? "" : "s"}`}
              </button>
            </div>
          </section>
        </div>

        {/* Append-only Minute Ledger History */}
        <section className="card stack-md" data-testid="billing-ledger-section">
          <div className="row-between">
            <h2 style={{ margin: 0, fontSize: "1.125rem" }}>Minute ledger history</h2>
            <span className="badge">Append-only audit log</span>
          </div>
          <div className="table-scroll">
            <table className="comparison-table" data-testid="minute-ledger-table">
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Bucket</th>
                  <th>Delta</th>
                  <th>Note</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {summary.ledger.map((entry) => (
                  <tr key={entry.id}>
                    <td>{ENTRY_TYPE_LABELS[entry.entryType] ?? entry.entryType}</td>
                    <td className="muted">{entry.bucket}</td>
                    <td
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontWeight: 600,
                        color: entry.minutesDelta >= 0 ? "var(--lime)" : "#ffb3b3"
                      }}
                    >
                      {entry.minutesDelta > 0
                        ? `+${entry.minutesDelta}`
                        : String(entry.minutesDelta)}{" "}
                      min
                    </td>
                    <td className="muted">{entry.note ?? "—"}</td>
                    <td className="muted">{formatDateUtc(entry.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {pendingDowngrade ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="downgrade-modal-title"
          data-testid="downgrade-confirm-modal"
        >
          <div className="card paywall-dialog stack-md">
            <div className="stack-sm">
              <span className="badge badge-warn">Confirm plan downgrade</span>
              <h2 id="downgrade-modal-title" style={{ margin: 0, fontSize: "1.375rem" }}>
                Downgrade from Agency to Pro?
              </h2>
              <p style={{ margin: 0 }}>
                <strong>{pendingDowngrade.preview.message}</strong>
              </p>
              <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                Teammate seats are suspended rather than deleted—your workspaces, brand kits,
                and clips stay intact, and suspended seats are restored automatically in order
                if you return to Agency.
                {pendingDowngrade.preview.extraSeatsToReset > 0
                  ? ` ${pendingDowngrade.preview.extraSeatsToReset} extra add-on seat${pendingDowngrade.preview.extraSeatsToReset === 1 ? "" : "s"} will also be reset.`
                  : ""}
              </p>
            </div>
            <div className="row-between" style={{ gap: "10px", justifyContent: "flex-end" }}>
              <button
                type="button"
                className="btn"
                data-testid="cancel-downgrade-btn"
                disabled={busyKey !== null}
                onClick={() => setPendingDowngrade(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="confirm-downgrade-btn"
                disabled={busyKey !== null}
                onClick={() => void handleConfirmDowngrade()}
              >
                {busyKey === "plan_pro" ? "Downgrading..." : "Confirm downgrade to Pro"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}
