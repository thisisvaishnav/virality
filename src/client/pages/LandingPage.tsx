import { useEffect } from "react";
import { PodcastCovers } from "../components/PodcastCovers.js";
import { ClipDeliverablesSection } from "../components/landing/ClipDeliverablesSection.js";
import { CtaSection } from "../components/landing/CtaSection.js";
import { DistributionSection } from "../components/landing/DistributionSection.js";
import { FaqSection } from "../components/landing/FaqSection.js";
import { FeaturesSection } from "../components/landing/FeaturesSection.js";
import { HeroSection } from "../components/landing/HeroSection.js";
import { HowItWorksSection } from "../components/landing/HowItWorksSection.js";
import {
  AtmosphericSection,
  MarketingFooter,
  MarketingNav,
  type MarketingNavLinkItem
} from "../components/layout/index.js";
import { bottomPixelGradient, heroPixelGradient } from "../components/ui/index.js";

import "../components/landing/mobile-homepage.css";

const HEADER_NAV_LINKS: readonly MarketingNavLinkItem[] = [
  { label: "Features", href: "#features" },
  { label: "How it works", href: "#how-it-works" },
  { label: "Pricing", href: "/pricing" },
  { label: "FAQ", href: "#faq" }
];

const FOOTER_NAV_LINKS: readonly MarketingNavLinkItem[] = [
  { label: "Features", href: "#features" },
  { label: "Pricing", href: "/pricing" },
  { label: "FAQ", href: "/faq" },
  { label: "Privacy", href: "/privacy" },
  { label: "Sign in", href: "/login" }
];

export function LandingPage() {
  useEffect(() => {
    document.documentElement.classList.add("sv-smooth");
    return () => {
      document.documentElement.classList.remove("sv-smooth");
    };
  }, []);

  return (
    <div className="sv-root sv-homepage">
      {/* Unified Top Atmospheric Wrapper: Header + Hero share the dark pixel gradient */}
      <AtmosphericSection
        canvasId="hero-pixel-gradient"
        pixelSize={6}
        gap={1}
        canvasOpacity={0.9}
        gradient={heroPixelGradient}
        revealTrigger="immediate"
      >
        <MarketingNav
          links={HEADER_NAV_LINKS}
          signInLink={{ label: "Sign in", href: "/login" }}
          primaryCta={{ label: "Generate video", href: "/signup" }}
        />
        <HeroSection />
      </AtmosphericSection>

      <main className="sv-main">
        <FeaturesSection />
        <ClipDeliverablesSection />
        <PodcastCovers />
        <DistributionSection />
        <HowItWorksSection />
        <FaqSection />
      </main>

      {/* Unified Bottom Atmospheric Wrapper: CTA + Footer share the dark pixel gradient */}
      <AtmosphericSection
        canvasId="bottom-pixel-gradient"
        pixelSize={6}
        gap={1}
        canvasOpacity={0.85}
        gradient={bottomPixelGradient}
        revealTrigger="in-view"
      >
        <CtaSection />
        <MarketingFooter links={FOOTER_NAV_LINKS} />
      </AtmosphericSection>
    </div>
  );
}
