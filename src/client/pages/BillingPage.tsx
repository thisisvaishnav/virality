import { useEffect, useState } from "react";
import { formatPriceFromCents } from "../../shared/marketing.js";
import { PLANS, TOPUP_PACKS } from "../../shared/plans.js";
import type { BillingInterval, BillingSummaryDto, PlanTier } from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";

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
  const { refreshSession } = useAuth();
  const [summary, setSummary] = useState<BillingSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [seatsToAdd, setSeatsToAdd] = useState<number>(1);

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
    void loadSummary();
  }, []);

  const handleCheckout = async (plan: "pro" | "agency") => {
    setError(null);
    setNotice(null);
    setBusyKey(`plan_${plan}`);
    try {
      await api.trackUpgradeIntent({ targetPlan: plan, source: "billing_page" });
      const res = await api.checkoutPlan({ plan, interval });
      setSummary(res.summary);
      await refreshSession();
      setNotice(
        `Active plan updated to ${PLANS[plan].name} (${
          interval === "annual" ? "Annual · 20% off" : "Monthly"
        }) with ${PLANS[plan].monthlyMinutes.toLocaleString()} monthly minutes.`
      );
    } catch (err: unknown) {
      setError(err instanceof ApiClientError ? err.message : "Plan checkout failed.");
    } finally {
      setBusyKey(null);
    }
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
    </AppShell>
  );
}
