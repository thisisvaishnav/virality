import type { ReactNode } from "react";
import {
  AtmosphericSection,
  MarketingFooter,
  type MarketingNavLinkItem
} from "./layout/index.js";
import { bottomPixelGradient } from "./ui/index.js";

const PUBLIC_FOOTER_LINKS: readonly MarketingNavLinkItem[] = [
  { label: "Pricing", href: "/pricing" },
  { label: "FAQ", href: "/faq" },
  { label: "Privacy & Retention", href: "/privacy" },
  { label: "Start free trial", href: "/signup" },
  { label: "Sign in", href: "/login" }
];

export interface PublicFooterProps {
  children?: ReactNode;
}

export function PublicFooter({ children }: PublicFooterProps = {}) {
  return (
    <AtmosphericSection
      canvasId="public-footer-pixel-gradient"
      pixelSize={6}
      gap={1}
      canvasOpacity={0.85}
      gradient={bottomPixelGradient}
    >
      {children}
      <MarketingFooter brandLabel="Virality" links={PUBLIC_FOOTER_LINKS} />
    </AtmosphericSection>
  );
}
