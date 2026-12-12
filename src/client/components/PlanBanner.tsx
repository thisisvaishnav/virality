import { PLANS } from "../../shared/plans.js";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { formatUtcDateTime } from "../lib/format.js";
import { Link } from "../lib/router.js";
import "./plan-banner.css";

export function PlanBanner({
  compact = false,
  remainingMinutes
}: { compact?: boolean; remainingMinutes?: number } = {}) {
  const { session } = useAuth();
  if (!session) return null;

  const plan = PLANS[session.user.plan];
  const trial = session.trial;
  const isOwner = session.actor.isOwner;
  const actorLabel = isOwner ? session.user.email : `${session.actor.email} (Member)`;
  const balance = (remainingMinutes ?? plan.monthlyMinutes).toLocaleString();
  const isTrial = session.user.plan === "free_trial";
  const trackUpgrade = () => {
    void api.trackEvent({
      eventName: "upgrade_clicked",
      properties: { source: "plan_banner", plan: session.user.plan }
    }).catch(() => {
      // Non-fatal analytics tracking error
    });
  };

  let trialStatus = `${balance} min available`;
  let trialTerms =
    "1 free attempt (10 min cap, up to 3 diverse clips) · 720p watermarked · 24h trial expiry after run";
  if (trial.isExpired) {
    trialStatus = "Trial expired";
    trialTerms = "24h trial expired · Projects remain visible with locked actions · Workspace setup stays open";
  } else if (trial.trialIneligible) {
    trialStatus = "Trial already used";
    trialTerms = "Free trial already used on this email, device, or network · Upgrade to Pro or Agency to analyze videos";
  } else if (trial.hasUsedAttempt && trial.trialExpiresAt) {
    trialStatus = `Expires in ${trial.remainingHours ? `${trial.remainingHours}h` : "less than 1h"}`;
    trialTerms = `Active trial · Sources & clips expire ${formatUtcDateTime(
      trial.trialExpiresAt
    )} (${trial.remainingHours ?? 0}h left) · 720p watermarked`;
  }

  return (
    <div className="sv-plan-banner vir-plan-strip" data-testid="plan-banner">
      <div className="vir-plan-strip__inner">
        <div className="vir-plan-strip__status">
          <span className="vir-plan-strip__plan">
            <span
              aria-hidden="true"
              className="vir-plan-strip__dot"
              data-state={isTrial && (trial.isExpired || trial.trialIneligible) ? "inactive" : "active"}
            />
            {plan.name}
          </span>
          <span className="vir-plan-strip__balance">
            {isTrial ? trialStatus : `${balance} min left`}
          </span>
          {!compact && <span className="vir-plan-strip__identity">{actorLabel}</span>}
        </div>
        <div className="vir-plan-strip__actions">
          {isTrial ? (
            <details className="vir-plan-strip__terms">
              <summary>Trial terms</summary>
              <div className="vir-plan-strip__details">
                {trialTerms}
              </div>
            </details>
          ) : (
            <details className="vir-plan-strip__terms">
              <summary>Plan details</summary>
              <div className="vir-plan-strip__details">
                {plan.monthlyMinutes.toLocaleString()} processing min/mo · {plan.maxWorkspaces} workspaces
                {session.user.plan === "agency" ? ` · ${plan.includedSeats + session.user.extraSeats} seats` : ""}
                {session.user.billingInterval === "annual" ? " · Annual 20% off" : ""}
              </div>
            </details>
          )}
          {isOwner ? (
            <Link
              className="vir-plan-strip__billing"
              to="/app/billing"
              data-testid={isTrial ? "plan-banner-upgrade-btn" : undefined}
              onClick={isTrial ? trackUpgrade : undefined}
            >
              {isTrial ? "Upgrade to Pro" : "Manage plan"}
            </Link>
          ) : (
            <span className="vir-plan-strip__owner">
              {isTrial ? "Billing managed by owner" : "Owner-managed billing"}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
