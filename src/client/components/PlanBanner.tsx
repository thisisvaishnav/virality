import { PLANS } from "../../shared/plans.js";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link, navigate } from "../lib/router.js";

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
        className={`plan-banner ${trial.isExpired ? "plan-banner-expired" : ""}`}
        data-testid="plan-banner"
      >
        <div className="container plan-banner-inner">
          <span>
            <strong>{plan.name}</strong> · {actorLabel} · {summaryText}
          </span>
          {isOwner ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid="plan-banner-upgrade-btn"
              onClick={handleUpgradeClick}
            >
              Upgrade to Pro
            </button>
          ) : (
            <span className="muted" style={{ fontSize: "0.8125rem" }}>
              Billing managed by owner
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="plan-banner" data-testid="plan-banner">
      <div className="container plan-banner-inner">
        <span>
          <strong>{plan.name}</strong>
          {session.user.billingInterval === "annual" ? " (Annual 20% off)" : ""} ·{" "}
          {actorLabel} · {plan.monthlyMinutes.toLocaleString()} processing min/mo ·{" "}
          {plan.maxWorkspaces} workspaces
          {session.user.plan === "agency"
            ? ` · ${plan.includedSeats + session.user.extraSeats} seats`
            : ""}
        </span>
        {isOwner ? (
          <Link to="/app/billing" className="badge">
            Manage plan
          </Link>
        ) : (
          <span className="muted" style={{ fontSize: "0.8125rem" }}>
            Owner-managed billing
          </span>
        )}
      </div>
    </div>
  );
}
