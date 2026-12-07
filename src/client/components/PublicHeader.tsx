import { useLocation } from "../lib/router.js";
import { MarketingNav, type MarketingNavLinkItem } from "./layout/index.js";

const PUBLIC_NAV_LINKS: readonly MarketingNavLinkItem[] = [
  { label: "Pricing", href: "/pricing" },
  { label: "FAQ", href: "/faq" },
  { label: "Privacy", href: "/privacy" }
];

export interface PublicHeaderProps {
  activeHref?: string;
}

export function PublicHeader({ activeHref }: PublicHeaderProps = {}) {
  const { pathname } = useLocation();

  return (
    <MarketingNav
      brandLabel="Virality"
      brandTo="/"
      links={PUBLIC_NAV_LINKS}
      signInLink={{ label: "Sign in", href: "/login" }}
      primaryCta={{ label: "Generate video", href: "/signup" }}
      activeHref={activeHref ?? pathname}
    />
  );
}
