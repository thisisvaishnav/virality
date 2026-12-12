import { getVisibleFaqItems, type FaqCategory } from "../../shared/marketing.js";
import { PublicFooter } from "../components/PublicFooter.js";
import { PublicHeader } from "../components/PublicHeader.js";
import { AtmosphericSection, PageHeader } from "../components/layout/index.js";
import {
  AccordionGroup,
  AccordionItem,
  Icon,
  SkeuoButton,
  StatusLed,
  Typography,
  heroPixelGradient
} from "../components/ui/index.js";
import { usePublicTrustClaims } from "../lib/public-config.js";
import "./public-pages.css";

const FAQ_CATEGORY_META: ReadonlyArray<{
  category: FaqCategory;
  subtitle: string;
}> = [
  {
    category: "Trial",
    subtitle: "Free trial eligibility, email verification, and preserved source links."
  },
  {
    category: "Minutes",
    subtitle: "Source-duration metering, transcript caching, top-ups, and automatic refunds."
  },
  {
    category: "Privacy",
    subtitle: "Retention windows, project deletion scope, and verified vendor handling."
  },
  {
    category: "Publishing",
    subtitle: "YouTube Shorts, Instagram Reels, and isolated client workspaces."
  }
];

export function FaqPage() {
  const trustClaims = usePublicTrustClaims();
  const visibleItems = getVisibleFaqItems(trustClaims.noModelTraining);

  return (
    <div className="sv-root">
      <AtmosphericSection
        canvasId="faq-header-pixel-gradient"
        pixelSize={6}
        gap={1}
        canvasOpacity={0.85}
        gradient={heroPixelGradient}
      >
        <PublicHeader />
        <section className="sv-container sv-public-hero" aria-label="FAQ introduction">
          <PageHeader
            className="sv-public-hero-header"
            eyebrow="FREQUENTLY ASKED QUESTIONS"
            title="Operational details: Trial, Minutes, Privacy, Publishing"
            description="Straightforward rules on free trial eligibility, processing minute billing, client footage handling, and social publishing."
            actions={
              <SkeuoButton variant="lime" size="md" to="/signup">
                <Typography variant="label-lg" tone="inverse">
                  Start free attempt
                </Typography>
                <Icon name="arrow_forward" size={18} />
              </SkeuoButton>
            }
          />
        </section>
      </AtmosphericSection>

      <main className="sv-main sv-container sv-public-main sv-stack-xl">
        {FAQ_CATEGORY_META.map(({ category, subtitle }, categoryIndex) => {
          const items = visibleItems.filter((item) => item.category === category);
          return (
            <section
              key={category}
              className="sv-split-grid"
              aria-labelledby={`faq-cat-${category}`}
            >
              <div className="sv-col-4 sv-stack-sm">
                <div className="sv-cluster">
                  <StatusLed size={8} tone={categoryIndex === 0 ? "lime" : "muted"} />
                  <Typography variant="label-md" tone="lime">
                    SECTION {String(categoryIndex + 1).padStart(2, "0")}
                  </Typography>
                </div>
                <h2
                  id={`faq-cat-${category}`}
                  className="sv-type-headline-md sv-tone-default"
                  data-design-text-token="headline-md"
                >
                  {category}
                </h2>
                <Typography as="p" variant="body-md" tone="muted">
                  {subtitle}
                </Typography>
              </div>

              <div className="sv-col-8">
                <AccordionGroup>
                  {items.map((item, itemIndex) => (
                    <AccordionItem
                      key={item.id}
                      question={item.question}
                      answer={item.answer}
                      defaultOpen={categoryIndex === 0 && itemIndex === 0}
                    />
                  ))}
                </AccordionGroup>
              </div>
            </section>
          );
        })}
      </main>

      <PublicFooter />
    </div>
  );
}
