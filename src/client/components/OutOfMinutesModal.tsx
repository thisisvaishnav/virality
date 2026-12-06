import { useEffect, useState } from "react";
import { formatPriceFromCents } from "../../shared/marketing.js";
import type { BillingInterval, OutOfMinutesOptionsDto } from "../../shared/types.js";
import { ApiClientError, api } from "../lib/api.js";

interface OutOfMinutesModalProps {
  options: OutOfMinutesOptionsDto;
  onClose: () => void;
  onApplyTrim: (startSec: number, endSec: number) => void;
  onBalanceUpdated: (notice: string) => Promise<void> | void;
}

export function OutOfMinutesModal({
  options,
  onClose,
  onApplyTrim,
  onBalanceUpdated
}: OutOfMinutesModalProps) {
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const [busyAction, setBusyAction] = useState<"topup" | "upgrade" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const handleBuyTopup = async () => {
    if (!options.topUp.available) return;
    setError(null);
    setBusyAction("topup");
    try {
      await api.purchaseTopup(options.topUp.packCode);
      await onBalanceUpdated(
        `Added ${options.topUp.packLabel} top-up pack (valid 12 months).`
      );
      onClose();
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not complete top-up purchase."
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleUpgrade = async () => {
    if (!options.upgrade.available) return;
    setError(null);
    setBusyAction("upgrade");
    try {
      await api.trackUpgradeIntent({
        targetPlan: options.upgrade.targetPlan,
        source: "out_of_minutes_modal"
      });
      await api.checkoutPlan({
        plan: options.upgrade.targetPlan,
        interval
      });
      await onBalanceUpdated(
        `Upgraded to ${options.upgrade.planName} (${options.upgrade.monthlyMinutes.toLocaleString()} min/mo).`
      );
      onClose();
    } catch (err: unknown) {
      setError(err instanceof ApiClientError ? err.message : "Upgrade checkout failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const upgradeDisplayPriceCents =
    interval === "annual"
      ? options.upgrade.annualMonthlyEquivalentCents
      : options.upgrade.monthlyPriceCents;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="oom-modal-title"
      data-testid="out-of-minutes-modal"
    >
      <div className="modal-panel card stack-md">
        <div className="row-between">
          <div className="stack-sm" style={{ gap: "4px" }}>
            <span className="badge">No automatic overage charges</span>
            <h2 id="oom-modal-title" style={{ margin: 0, fontSize: "1.375rem" }}>
              Run exceeds your available balance
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Close out-of-minutes modal"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <p className="muted" style={{ margin: 0 }}>
          This selection needs{" "}
          <strong>{options.requiredMinutes} processing minutes</strong>, and you have{" "}
          <strong>{options.remainingMinutes} minutes remaining</strong> (shortfall:{" "}
          {options.shortfallMinutes} min). Choose one of the three paths below—Virality never
          triggers surprise overage charges.
        </p>

        {error ? (
          <div className="error-banner" role="alert">
            {error}
          </div>
        ) : null}

        <div className="oom-options-grid">
          {/* Option 1: Trim timeframe */}
          <article
            className={`card-subtle stack-sm oom-option-card ${
              options.recommendedOption === "trim_timeframe" ? "oom-option-recommended" : ""
            }`}
            data-testid="oom-option-trim"
          >
            <div className="row-between">
              <strong>1. {options.trimTimeframe.label}</strong>
              {options.recommendedOption === "trim_timeframe" ? (
                <span className="badge badge-lime" data-testid="oom-recommended-badge">
                  Least-expensive option
                </span>
              ) : (
                <span className="badge">$0</span>
              )}
            </div>
            <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
              {options.trimTimeframe.description}
            </p>
            <button
              type="button"
              className={`btn btn-sm ${
                options.recommendedOption === "trim_timeframe" ? "btn-primary" : ""
              }`}
              data-testid="oom-trim-btn"
              disabled={!options.trimTimeframe.available || busyAction !== null}
              onClick={() => {
                onApplyTrim(
                  options.trimTimeframe.suggestedStartSec,
                  options.trimTimeframe.suggestedEndSec
                );
                onClose();
              }}
            >
              {options.trimTimeframe.available
                ? `Trim to ${options.trimTimeframe.maxAffordableMinutes} min ($0)`
                : "Unavailable (0 min remaining)"}
            </button>
          </article>

          {/* Option 2: Buy top-up pack */}
          <article
            className={`card-subtle stack-sm oom-option-card ${
              options.recommendedOption === "top_up" ? "oom-option-recommended" : ""
            }`}
            data-testid="oom-option-topup"
          >
            <div className="row-between">
              <strong>2. Buy top-up pack</strong>
              {options.recommendedOption === "top_up" ? (
                <span className="badge badge-lime" data-testid="oom-recommended-badge">
                  Least-expensive option
                </span>
              ) : (
                <span className="badge">
                  {formatPriceFromCents(options.topUp.priceCents)}
                </span>
              )}
            </div>
            <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
              {options.topUp.description}
            </p>
            <button
              type="button"
              className={`btn btn-sm ${
                options.recommendedOption === "top_up" ? "btn-primary" : ""
              }`}
              data-testid="oom-topup-btn"
              disabled={!options.topUp.available || busyAction !== null}
              onClick={() => void handleBuyTopup()}
            >
              {busyAction === "topup"
                ? "Purchasing top-up..."
                : options.topUp.available
                  ? `Buy ${options.topUp.packLabel} (${formatPriceFromCents(
                      options.topUp.priceCents
                    )})`
                  : "Requires Pro or Agency plan"}
            </button>
          </article>

          {/* Option 3: Upgrade plan */}
          <article
            className={`card-subtle stack-sm oom-option-card ${
              options.recommendedOption === "upgrade" ? "oom-option-recommended" : ""
            }`}
            data-testid="oom-option-upgrade"
          >
            <div className="row-between">
              <strong>3. Upgrade to {options.upgrade.planName}</strong>
              {options.recommendedOption === "upgrade" ? (
                <span className="badge badge-lime" data-testid="oom-recommended-badge">
                  Least-expensive option
                </span>
              ) : (
                <span className="badge">
                  {options.upgrade.available
                    ? `${formatPriceFromCents(upgradeDisplayPriceCents)}/mo`
                    : "Current top tier"}
                </span>
              )}
            </div>
            <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
              {options.upgrade.description}
            </p>
            {options.upgrade.available ? (
              <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className={`btn btn-sm ${interval === "monthly" ? "btn-primary" : ""}`}
                  onClick={() => setInterval("monthly")}
                >
                  Monthly
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${interval === "annual" ? "btn-primary" : ""}`}
                  onClick={() => setInterval("annual")}
                >
                  Annual (20% off)
                </button>
              </div>
            ) : null}
            <button
              type="button"
              className={`btn btn-sm ${
                options.recommendedOption === "upgrade" ? "btn-primary" : ""
              }`}
              data-testid="oom-upgrade-btn"
              disabled={!options.upgrade.available || busyAction !== null}
              onClick={() => void handleUpgrade()}
            >
              {busyAction === "upgrade"
                ? "Upgrading plan..."
                : options.upgrade.available
                  ? `Upgrade to ${options.upgrade.planName} (${formatPriceFromCents(
                      upgradeDisplayPriceCents
                    )}/mo)`
                  : "Already on Agency"}
            </button>
          </article>
        </div>
      </div>
    </div>
  );
}
