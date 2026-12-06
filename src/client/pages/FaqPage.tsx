import {
  getVisibleFaqItems,
  type FaqCategory
} from "../../shared/marketing.js";
import { PublicFooter } from "../components/PublicFooter.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { usePublicTrustClaims } from "../lib/public-config.js";
import { Link } from "../lib/router.js";

const FAQ_CATEGORIES: readonly FaqCategory[] = [
  "Trial",
  "Minutes",
  "Privacy",
  "Publishing"
];

export function FaqPage() {
  const trustClaims = usePublicTrustClaims();
  const visibleItems = getVisibleFaqItems(trustClaims.noModelTraining);

  return (
    <div className="marketing-page">
      <PublicHeader />

      <main className="container stack-lg" style={{ paddingBlock: "48px 72px" }}>
        <div className="row-between">
          <div className="stack-sm">
            <span className="eyebrow">Frequently Asked Questions</span>
            <h1 style={{ margin: 0, fontSize: "clamp(2rem, 4vw, 2.75rem)" }}>
              Operational details: Trial, Minutes, Privacy, Publishing
            </h1>
            <p className="muted" style={{ margin: 0, maxWidth: "60ch" }}>
              Straightforward rules on free trial eligibility, processing minute billing,
              client footage handling, and social publishing.
            </p>
          </div>
          <Link to="/signup" className="btn btn-primary btn-sm">
            Start free attempt
          </Link>
        </div>

        <div className="stack-lg">
          {FAQ_CATEGORIES.map((category) => {
            const items = visibleItems.filter((item) => item.category === category);
            return (
              <section key={category} className="stack-md" aria-labelledby={`faq-cat-${category}`}>
                <h2 id={`faq-cat-${category}`} style={{ margin: 0, fontSize: "1.375rem" }}>
                  {category}
                </h2>
                <div className="stack-sm">
                  {items.map((item) => (
                    <article key={item.id} className="card stack-sm">
                      <h3 style={{ margin: 0, fontSize: "1.0625rem" }}>{item.question}</h3>
                      <p className="muted" style={{ margin: 0, fontSize: "0.9375rem" }}>
                        {item.answer}
                      </p>
                    </article>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      </main>

      <PublicFooter />
    </div>
  );
}
