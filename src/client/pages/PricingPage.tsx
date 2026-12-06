import { useState } from "react";
import { formatPriceFromCents } from "../../shared/marketing.js";
import { PLANS, TOPUP_PACKS } from "../../shared/plans.js";
import type { BillingInterval } from "../../shared/types.js";
import { PricingCards } from "../components/PricingCards.js";
import { PublicFooter } from "../components/PublicFooter.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { Link } from "../lib/router.js";

const COMPARISON_ROWS: ReadonlyArray<{
  feature: string;
  free: string;
  pro: string;
  agency: string;
}> = [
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

export function PricingPage() {
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const extraSeatCents = PLANS.agency.extraSeatMonthlyCents ?? 2900;

  return (
    <div className="marketing-page">
      <PublicHeader />

      <main className="container stack-lg" style={{ paddingBlock: "48px 72px" }}>
        <section className="stack-md">
          <div className="row-between">
            <div className="stack-sm">
              <span className="eyebrow">Pricing &amp; capacity</span>
              <h1 style={{ margin: 0, fontSize: "clamp(2rem, 4vw, 2.75rem)" }}>
                Simple minute-based plans for clippers and teams
              </h1>
              <p className="muted" style={{ margin: 0, maxWidth: "60ch" }}>
                Metered by source processing minutes, never per clip. Annual billing saves
                20% while keeping monthly minute resets predictable.
              </p>
            </div>

            <div className="billing-toggle" role="group" aria-label="Billing interval">
              <button
                type="button"
                className={`btn btn-sm ${interval === "monthly" ? "btn-primary" : ""}`}
                aria-pressed={interval === "monthly"}
                onClick={() => setInterval("monthly")}
              >
                Monthly
              </button>
              <button
                type="button"
                className={`btn btn-sm ${interval === "annual" ? "btn-primary" : ""}`}
                aria-pressed={interval === "annual"}
                onClick={() => setInterval("annual")}
              >
                Annual (20% off)
              </button>
            </div>
          </div>

          <PricingCards billingInterval={interval} />
        </section>

        <section className="card stack-md" aria-labelledby="comparison-heading">
          <h2 id="comparison-heading" style={{ margin: 0, fontSize: "1.375rem" }}>
            Full plan comparison
          </h2>
          <div className="table-scroll">
            <table className="comparison-table">
              <thead>
                <tr>
                  <th>Capability</th>
                  <th>Free Trial</th>
                  <th>Pro · Best for Clippers</th>
                  <th>Agency</th>
                </tr>
              </thead>
              <tbody>
                {COMPARISON_ROWS.map((row) => (
                  <tr key={row.feature}>
                    <td>{row.feature}</td>
                    <td className="muted">{row.free}</td>
                    <td>{row.pro}</td>
                    <td>{row.agency}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="grid-2">
          <div className="card stack-md" aria-labelledby="topups-heading">
            <div className="stack-sm">
              <h2 id="topups-heading" style={{ margin: 0, fontSize: "1.25rem" }}>
                Optional top-up packs
              </h2>
              <p className="muted" style={{ margin: 0, fontSize: "0.9375rem" }}>
                Add capacity without changing your plan. Top-up minutes remain valid for 12
                months, with lower per-minute pricing on larger packs.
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
                        {perMinCents}¢ / min · valid {pack.validMonths} months
                      </div>
                    </div>
                    <span className="badge badge-lime">
                      {formatPriceFromCents(pack.priceCents)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="card stack-md" aria-labelledby="addons-heading">
            <div className="stack-sm">
              <h2 id="addons-heading" style={{ margin: 0, fontSize: "1.25rem" }}>
                Extra seats &amp; billing rules
              </h2>
              <p className="muted" style={{ margin: 0, fontSize: "0.9375rem" }}>
                Agency includes {PLANS.agency.includedSeats} team seats. Add extra seats
                at {formatPriceFromCents(extraSeatCents)}/month per seat as your clipping
                operation grows.
              </p>
            </div>
            <ul className="pricing-specs">
              <li>Monthly processing minutes reset each cycle and do not roll over.</li>
              <li>Zero surprise overages—you choose to trim, top up, or upgrade.</li>
              <li>
                Cached transcripts reuse prior work at minimal or zero extra minute cost.
              </li>
              <li>
                Failed jobs caused by Virality automatically refund reserved minutes.
              </li>
            </ul>
            <Link to="/faq" className="text-link-lime">
              Read all billing &amp; minute questions →
            </Link>
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
