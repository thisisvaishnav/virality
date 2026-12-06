import { formatPriceFromCents } from "../../shared/marketing.js";
import { PLANS } from "../../shared/plans.js";
import type { BillingInterval } from "../../shared/types.js";
import { Link } from "../lib/router.js";

interface PricingCardsProps {
  billingInterval?: BillingInterval;
  showCtas?: boolean;
}

export function PricingCards({
  billingInterval = "monthly",
  showCtas = true
}: PricingCardsProps) {
  const free = PLANS.free_trial;
  const pro = PLANS.pro;
  const agency = PLANS.agency;

  const proPrice =
    billingInterval === "annual" ? pro.annualMonthlyEquivalentCents : pro.monthlyPriceCents;
  const agencyPrice =
    billingInterval === "annual"
      ? agency.annualMonthlyEquivalentCents
      : agency.monthlyPriceCents;

  return (
    <div className="pricing-grid">
      <article className="card pricing-card stack-md" data-testid="pricing-card-free">
        <div className="stack-sm">
          <div className="row-between">
            <h3 className="pricing-tier-name">{free.name}</h3>
            <span className="badge">No card required</span>
          </div>
          <p className="muted pricing-tagline">{free.tagline}</p>
        </div>

        <div className="pricing-price-row">
          <span className="pricing-amount">{formatPriceFromCents(free.monthlyPriceCents)}</span>
          <span className="muted">/ one free attempt</span>
        </div>

        <ul className="pricing-specs">
          <li>
            <strong>Up to {free.trialMaxSourceMinutes} processing minutes</strong> (short
            source cap)
          </li>
          <li>
            <strong>{free.maxWorkspaces} default workspace</strong> · {free.includedSeats} seat
          </li>
          <li>Up to {free.maxClipsPerRun} strong, diverse clips</li>
          <li>{free.maxResolution} watermarked downloads</li>
          <li>{free.trialRetentionHours}-hour source &amp; clip retention</li>
          <li>Limited edit preview · No direct social posting</li>
        </ul>

        {showCtas ? (
          <Link to="/signup" className="btn">
            Start free attempt
          </Link>
        ) : null}
      </article>

      <article
        className="card pricing-card pricing-card-featured stack-md"
        data-testid="pricing-card-pro"
      >
        <div className="stack-sm">
          <div className="row-between">
            <h3 className="pricing-tier-name">{pro.name}</h3>
            {pro.badge ? <span className="badge badge-lime">{pro.badge}</span> : null}
          </div>
          <p className="muted pricing-tagline">{pro.tagline}</p>
        </div>

        <div className="pricing-price-row">
          <span className="pricing-amount">{formatPriceFromCents(proPrice)}</span>
          <span className="muted">
            / month{billingInterval === "annual" ? " (billed annually)" : ""}
          </span>
        </div>

        <ul className="pricing-specs">
          <li>
            <strong>{pro.monthlyMinutes.toLocaleString()} processing minutes</strong> / month
          </li>
          <li>
            <strong>{pro.maxWorkspaces} client workspaces</strong> · {pro.includedSeats} seat
          </li>
          <li>Up to {pro.maxClipsPerRun} quality clips per source</li>
          <li>{pro.maxResolution} clean exports · No watermark</li>
          <li>Direct YouTube Shorts &amp; Instagram Reels publishing</li>
          <li>Priority over Free during queue congestion</li>
        </ul>

        {showCtas ? (
          <Link to="/signup" className="btn btn-primary">
            Start with Free Trial
          </Link>
        ) : null}
      </article>

      <article className="card pricing-card stack-md" data-testid="pricing-card-agency">
        <div className="stack-sm">
          <div className="row-between">
            <h3 className="pricing-tier-name">{agency.name}</h3>
            <span className="badge">Team scale</span>
          </div>
          <p className="muted pricing-tagline">{agency.tagline}</p>
        </div>

        <div className="pricing-price-row">
          <span className="pricing-amount">{formatPriceFromCents(agencyPrice)}</span>
          <span className="muted">
            / month{billingInterval === "annual" ? " (billed annually)" : ""}
          </span>
        </div>

        <ul className="pricing-specs">
          <li>
            <strong>{agency.monthlyMinutes.toLocaleString()} processing minutes</strong> / month
          </li>
          <li>
            <strong>{agency.maxWorkspaces} client workspaces</strong> ·{" "}
            <strong>{agency.includedSeats} seats included</strong> (extra seats available)
          </li>
          <li>Up to {agency.maxClipsPerRun} quality clips per source</li>
          <li>{agency.maxResolution} clean exports · No watermark</li>
          <li>Direct YouTube Shorts &amp; Instagram Reels publishing</li>
          <li>Highest congestion queue priority</li>
        </ul>

        {showCtas ? (
          <Link to="/signup" className="btn">
            Start with Free Trial
          </Link>
        ) : null}
      </article>
    </div>
  );
}
