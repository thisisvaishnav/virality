import type { ReactNode } from "react";
import { formatPriceFromCents } from "../../shared/marketing.js";
import { PLANS } from "../../shared/plans.js";
import type { BillingInterval } from "../../shared/types.js";
import "../pages/public-pages.css";
import {
  HardwareChassis,
  Icon,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "./ui/index.js";

interface PricingCardsProps {
  billingInterval?: BillingInterval;
  showCtas?: boolean;
}

interface PricingTierConfig {
  testId: string;
  name: string;
  tagline: string;
  badge: ReactNode;
  priceText: string;
  pricePeriod: string;
  featured?: boolean;
  specs: readonly ReactNode[];
  ctaLabel: string;
}

function PricingTierCard({
  tier,
  showCta
}: {
  tier: PricingTierConfig;
  showCta: boolean;
}) {
  return (
    <HardwareChassis
      as="article"
      showScrews={Boolean(tier.featured)}
      screwSize="sm"
      className={[
        "sv-pricing-card",
        tier.featured ? "sv-pricing-card-featured" : ""
      ]
        .filter(Boolean)
        .join(" ")}
      data-testid={tier.testId}
    >
      <div className="sv-stack-md">
        <div className="sv-stack-sm">
          <div className="sv-public-row">
            <Typography as="h3" variant="title-lg" tone="default">
              {tier.name}
            </Typography>
            {tier.badge}
          </div>
          <Typography as="p" variant="body-md" tone="muted">
            {tier.tagline}
          </Typography>
        </div>

        <RecessedWell className="sv-well-pad sv-pricing-price-row">
          <Typography
            variant="headline-lg"
            tone={tier.featured ? "lime" : "default"}
            tabularNums
          >
            {tier.priceText}
          </Typography>
          <Typography variant="body-md" tone="muted">
            {tier.pricePeriod}
          </Typography>
        </RecessedWell>

        <ul className="sv-spec-list">
          {tier.specs.map((spec, idx) => (
            <li key={idx} className="sv-spec-item">
              <Icon name="check" size={16} className="sv-spec-icon" />
              <Typography variant="body-md" tone="muted">
                {spec}
              </Typography>
            </li>
          ))}
        </ul>
      </div>

      {showCta ? (
        <SkeuoButton
          variant={tier.featured ? "lime" : "tab"}
          size="md"
          fullWidth
          to="/signup"
        >
          {tier.featured ? (
            <>
              <Typography variant="label-lg" tone="inverse">
                {tier.ctaLabel}
              </Typography>
              <Icon name="arrow_forward" size={18} />
            </>
          ) : (
            tier.ctaLabel
          )}
        </SkeuoButton>
      ) : null}
    </HardwareChassis>
  );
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
  const paidPeriod = `/ month${billingInterval === "annual" ? " (billed annually)" : ""}`;

  const tiers: readonly PricingTierConfig[] = [
    {
      testId: "pricing-card-free",
      name: free.name,
      tagline: free.tagline,
      badge: <SkeuoBadge variant="neutral">No card required</SkeuoBadge>,
      priceText: formatPriceFromCents(free.monthlyPriceCents),
      pricePeriod: "/ one free attempt",
      specs: [
        <>
          <strong className="sv-tone-default">
            Up to {free.trialMaxSourceMinutes} processing minutes
          </strong>{" "}
          (short source cap)
        </>,
        <>
          <strong className="sv-tone-default">
            {free.maxWorkspaces} default workspace
          </strong>{" "}
          · {free.includedSeats} seat
        </>,
        <>Up to {free.maxClipsPerRun} strong, diverse clips</>,
        <>{free.maxResolution} watermarked downloads</>,
        <>{free.trialRetentionHours}-hour source &amp; clip retention</>,
        <>Limited edit preview · No direct social posting</>
      ],
      ctaLabel: "Start free attempt"
    },
    {
      testId: "pricing-card-pro",
      name: pro.name,
      tagline: pro.tagline,
      featured: true,
      badge: pro.badge ? (
        <SkeuoBadge variant="lime">
          <StatusLed size={8} tone="lime" />
          {pro.badge}
        </SkeuoBadge>
      ) : null,
      priceText: formatPriceFromCents(proPrice),
      pricePeriod: paidPeriod,
      specs: [
        <>
          <strong className="sv-tone-default sv-tabular">
            {pro.monthlyMinutes.toLocaleString()} processing minutes
          </strong>{" "}
          / month
        </>,
        <>
          <strong className="sv-tone-default">
            {pro.maxWorkspaces} client workspaces
          </strong>{" "}
          · {pro.includedSeats} seat
        </>,
        <>Up to {pro.maxClipsPerRun} quality clips per source</>,
        <>{pro.maxResolution} clean exports · No watermark</>,
        <>Direct YouTube Shorts &amp; Instagram Reels publishing</>,
        <>Priority over Free during queue congestion</>
      ],
      ctaLabel: "Start with Free Trial"
    },
    {
      testId: "pricing-card-agency",
      name: agency.name,
      tagline: agency.tagline,
      badge: <SkeuoBadge variant="neutral">Team scale</SkeuoBadge>,
      priceText: formatPriceFromCents(agencyPrice),
      pricePeriod: paidPeriod,
      specs: [
        <>
          <strong className="sv-tone-default sv-tabular">
            {agency.monthlyMinutes.toLocaleString()} processing minutes
          </strong>{" "}
          / month
        </>,
        <>
          <strong className="sv-tone-default">
            {agency.maxWorkspaces} client workspaces
          </strong>{" "}
          ·{" "}
          <strong className="sv-tone-default">
            {agency.includedSeats} seats included
          </strong>{" "}
          (extra seats available)
        </>,
        <>Up to {agency.maxClipsPerRun} quality clips per source</>,
        <>{agency.maxResolution} clean exports · No watermark</>,
        <>Direct YouTube Shorts &amp; Instagram Reels publishing</>,
        <>Highest congestion queue priority</>
      ],
      ctaLabel: "Start with Free Trial"
    }
  ];

  return (
    <div className="sv-grid-3">
      {tiers.map((tier) => (
        <PricingTierCard key={tier.testId} tier={tier} showCta={showCtas} />
      ))}
    </div>
  );
}
