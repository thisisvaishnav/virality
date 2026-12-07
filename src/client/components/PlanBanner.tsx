import { PLANS } from "../../shared/plans.js";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { navigate } from "../lib/router.js";
import { SkeuoBadge, SkeuoButton, StatusLed, Typography } from "./ui/index.js";

function formatExpiryUtc(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return isoDate;
  }
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short"
  });
}

/**
 * Slim persistent plan and 24-hour trial expiry status bar rendered across authenticated views.
 * Never blocks initial results; provides transparent expiry framing and upgrade CTA.
 */
export function PlanBanner() {
  const { session } = useAuth();
  if (!session) {
    return null;
  }

  const plan = PLANS[session.user.plan];
  const trial = session.trial;
  const isOwner = session.actor.isOwner;
  const actorLabel = isOwner
    ? session.user.email
    : `${session.actor.email} (Member)`;

  const handleUpgradeClick = () => {
    void api
      .trackEvent({
        eventName: "upgrade_clicked",
        properties: { source: "plan_banner", plan: session.user.plan }
      })
      .catch(() => {
        // Non-fatal analytics tracking error
      });
    navigate("/app/billing");
  };

  if (session.user.plan === "free_trial") {
    let summaryText: string;
    if (trial.isExpired) {
      summaryText =
        "24h trial expired · Projects remain visible with locked actions · Workspace setup stays open";
    } else if (trial.trialIneligible) {
      summaryText =
        "Free trial already used on this email, device, or network · Upgrade to Pro or Agency to analyze videos";
    } else if (trial.hasUsedAttempt && trial.trialExpiresAt) {
      summaryText = `Active trial · Sources & clips expire ${formatExpiryUtc(
        trial.trialExpiresAt
      )} (${trial.remainingHours ?? 0}h left) · 720p watermarked`;
    } else {
      summaryText =
        "1 free attempt (10 min cap, up to 3 diverse clips) · 720p watermarked · 24h trial expiry after run";
    }

    return (
      <div
        className={
          trial.isExpired ? "sv-plan-banner sv-plan-banner-expired" : "sv-plan-banner"
        }
        data-testid="plan-banner"
      >
        <div
          className="sv-container sv-row-between"
          style={{ flexWrap: "wrap", gap: "10px" }}
        >
          <div className="sv-cluster" style={{ gap: "10px", minWidth: 0 }}>
            <SkeuoBadge variant={trial.isExpired ? "danger" : "warning"} size="sm">
              <StatusLed
                size={7}
                tone={trial.isExpired ? "danger" : "warning"}
                pulse={!trial.isExpired && trial.hasUsedAttempt}
              />
              <span>{plan.name}</span>
            </SkeuoBadge>
            <Typography
              variant="body-md"
              tone={trial.isExpired ? "default" : "muted"}
              tabularNums
              style={{ fontSize: "13px", lineHeight: "18px", overflowWrap: "anywhere" }}
            >
              {actorLabel} · {summaryText}
            </Typography>
          </div>
          {isOwner ? (
            <SkeuoButton
              variant="lime"
              size="sm"
              data-testid="plan-banner-upgrade-btn"
              onClick={handleUpgradeClick}
            >
              Upgrade to Pro
            </SkeuoButton>
          ) : (
            <SkeuoBadge variant="neutral" size="sm">
              Billing managed by owner
            </SkeuoBadge>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="sv-plan-banner" data-testid="plan-banner">
      <div
        className="sv-container sv-row-between"
        style={{ flexWrap: "wrap", gap: "10px" }}
      >
        <div className="sv-cluster" style={{ gap: "10px", minWidth: 0 }}>
          <SkeuoBadge variant="lime" size="sm">
            <StatusLed size={7} tone="lime" />
            <span>
              {plan.name}
              {session.user.billingInterval === "annual" ? " · Annual 20% off" : ""}
            </span>
          </SkeuoBadge>
          <Typography
            variant="body-md"
            tone="muted"
            tabularNums
            style={{ fontSize: "13px", lineHeight: "18px", overflowWrap: "anywhere" }}
          >
            {actorLabel} · {plan.monthlyMinutes.toLocaleString()} processing min/mo ·{" "}
            {plan.maxWorkspaces} workspaces
            {session.user.plan === "agency"
              ? ` · ${plan.includedSeats + session.user.extraSeats} seats`
              : ""}
          </Typography>
        </div>
        {isOwner ? (
          <SkeuoButton to="/app/billing" variant="tab" size="sm">
            Manage plan
          </SkeuoButton>
        ) : (
          <SkeuoBadge variant="neutral" size="sm">
            Owner-managed billing
          </SkeuoBadge>
        )}
      </div>
    </div>
  );
}
