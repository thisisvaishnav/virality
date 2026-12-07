import { useState } from "react";
import { formatPriceFromCents } from "../../shared/marketing.js";
import type { BillingInterval, OutOfMinutesOptionsDto } from "../../shared/types.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import "../pages/configure-wait.css";
import {
  Banner,
  Modal,
  RecessedWell,
  SegmentedTabs,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "./ui/index.js";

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
  const { session } = useAuth();
  const isOwner = session?.actor.isOwner ?? true;
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const [busyAction, setBusyAction] = useState<"topup" | "upgrade" | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    <Modal
      open
      onClose={onClose}
      size="lg"
      testId="out-of-minutes-modal"
      titleId="oom-modal-title"
      closeButtonLabel="Close"
      closeDisabled={busyAction !== null}
      eyebrow={
        <SkeuoBadge variant="neutral" size="sm">
          <StatusLed size={7} tone="lime" />
          <span>No automatic overage charges</span>
        </SkeuoBadge>
      }
      title="Run exceeds your available balance"
      subtitle={
        <span className="sv-tabular">
          This selection needs{" "}
          <strong>{options.requiredMinutes} processing minutes</strong>, and you have{" "}
          <strong>{options.remainingMinutes} minutes remaining</strong> (shortfall:{" "}
          {options.shortfallMinutes} min). Choose one of the three paths below—Virality never
          triggers surprise overage charges.
        </span>
      }
    >
      {!isOwner ? (
        <Banner tone="info" testId="oom-member-notice">
          Billing is managed by your Account Owner. You can trim the timeframe below ($0) or
          ask your Account Owner to purchase a top-up pack or upgrade the Plan.
        </Banner>
      ) : null}

      {error ? (
        <Banner tone="danger" role="alert">
          {error}
        </Banner>
      ) : null}

      <div className="sv-oom-grid">
        {/* Option 1: Trim timeframe */}
        <RecessedWell
          className={[
            "sv-oom-card",
            options.recommendedOption === "trim_timeframe" ? "sv-oom-card-recommended" : ""
          ]
            .filter(Boolean)
            .join(" ")}
          data-testid="oom-option-trim"
        >
          <div className="sv-stack-sm">
            <div className="sv-row-between" style={{ flexWrap: "wrap", gap: 8 }}>
              <Typography as="strong" variant="title-md" tone="default">
                1. {options.trimTimeframe.label}
              </Typography>
              {options.recommendedOption === "trim_timeframe" ? (
                <SkeuoBadge variant="lime" size="sm" data-testid="oom-recommended-badge">
                  Least-expensive option
                </SkeuoBadge>
              ) : (
                <SkeuoBadge variant="neutral" size="sm" className="sv-tabular">
                  $0
                </SkeuoBadge>
              )}
            </div>
            <Typography as="p" variant="body-md" tone="muted" style={{ fontSize: 13, lineHeight: "19px" }}>
              {options.trimTimeframe.description}
            </Typography>
          </div>
          <SkeuoButton
            variant={options.recommendedOption === "trim_timeframe" ? "lime" : "tab"}
            size="sm"
            fullWidth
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
          </SkeuoButton>
        </RecessedWell>

        {/* Option 2: Buy top-up pack */}
        <RecessedWell
          className={[
            "sv-oom-card",
            options.recommendedOption === "top_up" ? "sv-oom-card-recommended" : ""
          ]
            .filter(Boolean)
            .join(" ")}
          data-testid="oom-option-topup"
        >
          <div className="sv-stack-sm">
            <div className="sv-row-between" style={{ flexWrap: "wrap", gap: 8 }}>
              <Typography as="strong" variant="title-md" tone="default">
                2. Buy top-up pack
              </Typography>
              {options.recommendedOption === "top_up" ? (
                <SkeuoBadge variant="lime" size="sm" data-testid="oom-recommended-badge">
                  Least-expensive option
                </SkeuoBadge>
              ) : (
                <SkeuoBadge variant="neutral" size="sm" className="sv-tabular">
                  {formatPriceFromCents(options.topUp.priceCents)}
                </SkeuoBadge>
              )}
            </div>
            <Typography as="p" variant="body-md" tone="muted" style={{ fontSize: 13, lineHeight: "19px" }}>
              {options.topUp.description}
            </Typography>
          </div>
          <SkeuoButton
            variant={options.recommendedOption === "top_up" ? "lime" : "tab"}
            size="sm"
            fullWidth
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
          </SkeuoButton>
        </RecessedWell>

        {/* Option 3: Upgrade plan */}
        <RecessedWell
          className={[
            "sv-oom-card",
            options.recommendedOption === "upgrade" ? "sv-oom-card-recommended" : ""
          ]
            .filter(Boolean)
            .join(" ")}
          data-testid="oom-option-upgrade"
        >
          <div className="sv-stack-sm">
            <div className="sv-row-between" style={{ flexWrap: "wrap", gap: 8 }}>
              <Typography as="strong" variant="title-md" tone="default">
                3. Upgrade to {options.upgrade.planName}
              </Typography>
              {options.recommendedOption === "upgrade" ? (
                <SkeuoBadge variant="lime" size="sm" data-testid="oom-recommended-badge">
                  Least-expensive option
                </SkeuoBadge>
              ) : (
                <SkeuoBadge variant="neutral" size="sm" className="sv-tabular">
                  {options.upgrade.available
                    ? `${formatPriceFromCents(upgradeDisplayPriceCents)}/mo`
                    : "Current top tier"}
                </SkeuoBadge>
              )}
            </div>
            <Typography as="p" variant="body-md" tone="muted" style={{ fontSize: 13, lineHeight: "19px" }}>
              {options.upgrade.description}
            </Typography>
            {options.upgrade.available ? (
              <SegmentedTabs
                ariaLabel="Billing interval"
                size="sm"
                fullWidth
                value={interval}
                onChange={setInterval}
                items={[
                  { value: "monthly", label: "Monthly" },
                  { value: "annual", label: "Annual (20% off)" }
                ]}
              />
            ) : null}
          </div>
          <SkeuoButton
            variant={options.recommendedOption === "upgrade" ? "lime" : "tab"}
            size="sm"
            fullWidth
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
          </SkeuoButton>
        </RecessedWell>
      </div>
    </Modal>
  );
}
