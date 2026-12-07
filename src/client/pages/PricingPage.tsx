import { useState } from "react";
import { formatPriceFromCents } from "../../shared/marketing.js";
import { PLANS, TOPUP_PACKS } from "../../shared/plans.js";
import type { BillingInterval } from "../../shared/types.js";
import { PricingCards } from "../components/PricingCards.js";
import { PublicFooter } from "../components/PublicFooter.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { AtmosphericSection, PageHeader } from "../components/layout/index.js";
import {
  DataTable,
  HardwareChassis,
  Icon,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  Typography,
  heroPixelGradient,
  type DataTableColumn
} from "../components/ui/index.js";
import "./public-pages.css";

interface ComparisonRow {
  feature: string;
  free: string;
  pro: string;
  agency: string;
}

const COMPARISON_ROWS: readonly ComparisonRow[] = [
  {
    feature: "Processing minutes",
    free: "10 min one-time source cap",
    pro: "300 min / month",
    agency: "3,000 min / month"
  },
  {
    feature: "Client workspaces",
    free: "1 default workspace",
    pro: "Up to 3 workspaces",
    agency: "Up to 10 workspaces"
  },
  {
    feature: "Included team seats",
    free: "1 seat",
    pro: "1 seat",
    agency: "3 seats (+ $29/mo extra seat)"
  },
  {
    feature: "Clips per source",
    free: "Up to 3 diverse clips",
    pro: "Up to 20 quality clips",
    agency: "Up to 20 quality clips"
  },
  {
    feature: "Export resolution & watermark",
    free: "720p · watermarked download",
    pro: "1080p clean · no watermark",
    agency: "1080p clean · no watermark"
  },
  {
    feature: "YouTube Shorts & Instagram Reels publishing",
    free: "Locked",
    pro: "Included",
    agency: "Included"
  },
  {
    feature: "Congestion queue priority",
    free: "Standard (lowest under load)",
    pro: "Priority over Free",
    agency: "Highest priority under load"
  },
  {
    feature: "Retention window",
    free: "24 hours",
    pro: "30d sources · 90d clips",
    agency: "30d sources · 90d clips"
  }
];

const COMPARISON_COLUMNS: readonly DataTableColumn<ComparisonRow>[] = [
  {
    key: "feature",
    header: "Capability",
    cell: (row) => (
      <Typography variant="label-lg" tone="default">
        {row.feature}
      </Typography>
    )
  },
  {
    key: "free",
    header: "Free Trial",
    numeric: true,
    cell: (row) => (
      <Typography variant="body-md" tone="muted" tabularNums>
        {row.free}
      </Typography>
    )
  },
  {
    key: "pro",
    header: "Pro · Best for Clippers",
    numeric: true,
    cell: (row) => (
      <Typography variant="body-md" tone="default" tabularNums>
        {row.pro}
      </Typography>
    )
  },
  {
    key: "agency",
    header: "Agency",
    numeric: true,
    cell: (row) => (
      <Typography variant="body-md" tone="default" tabularNums>
        {row.agency}
      </Typography>
    )
  }
];

export function PricingPage() {
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const extraSeatCents = PLANS.agency.extraSeatMonthlyCents ?? 2900;

  return (
    <div className="sv-root">
      <AtmosphericSection
        canvasId="pricing-header-pixel-gradient"
        pixelSize={6}
        gap={1}
        canvasOpacity={0.85}
        gradient={heroPixelGradient}
      >
        <PublicHeader />
        <section className="sv-container sv-public-hero">
          <PageHeader
            className="sv-public-hero-header"
            eyebrow="PRICING & CAPACITY"
            title="Simple minute-based plans for clippers and teams"
            description="Metered by source processing minutes, never per clip. Annual billing saves 20% while keeping monthly minute resets predictable."
            actions={
              <RecessedWell
                role="group"
                aria-label="Billing interval"
                className="sv-billing-toggle"
              >
                <SkeuoButton
                  variant={interval === "monthly" ? "tab-active" : "tab"}
                  size="sm"
                  aria-pressed={interval === "monthly"}
                  onClick={() => setInterval("monthly")}
                >
                  Monthly
                </SkeuoButton>
                <SkeuoButton
                  variant={interval === "annual" ? "tab-active" : "tab"}
                  size="sm"
                  aria-pressed={interval === "annual"}
                  onClick={() => setInterval("annual")}
                >
                  Annual (20% off)
                </SkeuoButton>
              </RecessedWell>
            }
          />
        </section>
      </AtmosphericSection>

      <main className="sv-main sv-container sv-public-main sv-stack-xl">
        <section aria-label="Plan tiers">
          <PricingCards billingInterval={interval} />
        </section>

        <HardwareChassis
          as="section"
          className="sv-card-pad sv-stack-md"
          aria-labelledby="comparison-heading"
        >
          <div className="sv-public-row">
            <h2
              id="comparison-heading"
              className="sv-type-title-lg sv-tone-default"
              data-design-text-token="title-lg"
            >
              Full plan comparison
            </h2>
            <SkeuoBadge variant="neutral">Tabular capacities</SkeuoBadge>
          </div>
          <DataTable
            columns={COMPARISON_COLUMNS}
            rows={COMPARISON_ROWS}
            getRowKey={(row) => row.feature}
            caption="Full plan capability comparison"
          />
        </HardwareChassis>

        <section className="sv-grid-2">
          <HardwareChassis
            as="section"
            className="sv-card-pad sv-stack-md"
            aria-labelledby="topups-heading"
          >
            <div className="sv-stack-xs">
              <h2
                id="topups-heading"
                className="sv-type-title-lg sv-tone-default"
                data-design-text-token="title-lg"
              >
                Optional top-up packs
              </h2>
              <Typography as="p" variant="body-md" tone="muted">
                Add capacity without changing your plan. Top-up minutes remain valid for 12
                months, with lower per-minute pricing on larger packs.
              </Typography>
            </div>
            <div className="sv-stack-sm">
              {TOPUP_PACKS.map((pack) => {
                const perMinCents = Math.round(pack.priceCents / pack.minutes);
                return (
                  <RecessedWell key={pack.code} className="sv-topup-row">
                    <div className="sv-stack-xs">
                      <Typography variant="title-md" tone="default" tabularNums>
                        {pack.label}
                      </Typography>
                      <Typography variant="label-sm" tone="muted" tabularNums>
                        {perMinCents}¢ / min · valid {pack.validMonths} months
                      </Typography>
                    </div>
                    <SkeuoBadge variant="lime" size="md" className="sv-tabular">
                      {formatPriceFromCents(pack.priceCents)}
                    </SkeuoBadge>
                  </RecessedWell>
                );
              })}
            </div>
          </HardwareChassis>

          <HardwareChassis
            as="section"
            className="sv-card-pad sv-stack-md"
            aria-labelledby="addons-heading"
          >
            <div className="sv-stack-xs">
              <h2
                id="addons-heading"
                className="sv-type-title-lg sv-tone-default"
                data-design-text-token="title-lg"
              >
                Extra seats &amp; billing rules
              </h2>
              <Typography as="p" variant="body-md" tone="muted" tabularNums>
                Agency includes {PLANS.agency.includedSeats} team seats. Add extra seats at{" "}
                {formatPriceFromCents(extraSeatCents)}/month per seat as your clipping
                operation grows.
              </Typography>
            </div>

            <RecessedWell className="sv-well-pad">
              <ul className="sv-spec-list">
                <li className="sv-spec-item">
                  <Icon name="check" size={16} className="sv-spec-icon" />
                  <Typography variant="body-md" tone="muted">
                    Monthly processing minutes reset each cycle and do not roll over.
                  </Typography>
                </li>
                <li className="sv-spec-item">
                  <Icon name="check" size={16} className="sv-spec-icon" />
                  <Typography variant="body-md" tone="muted">
                    Zero surprise overages—you choose to trim, top up, or upgrade.
                  </Typography>
                </li>
                <li className="sv-spec-item">
                  <Icon name="check" size={16} className="sv-spec-icon" />
                  <Typography variant="body-md" tone="muted">
                    Cached transcripts reuse prior work at minimal or zero extra minute cost.
                  </Typography>
                </li>
                <li className="sv-spec-item">
                  <Icon name="check" size={16} className="sv-spec-icon" />
                  <Typography variant="body-md" tone="muted">
                    Failed jobs caused by Virality automatically refund reserved minutes.
                  </Typography>
                </li>
              </ul>
            </RecessedWell>

            <div>
              <SkeuoButton variant="tab" size="sm" to="/faq">
                <span>Read all billing &amp; minute questions</span>
                <Icon name="arrow_forward" size={16} />
              </SkeuoButton>
            </div>
          </HardwareChassis>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
