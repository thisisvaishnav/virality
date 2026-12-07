import { Link } from "../../lib/router.js";
import { Typography, ViralityPixelLogo } from "../ui/index.js";
import type { MarketingNavLinkItem } from "./MarketingNav.js";

export interface MarketingFooterProps {
  brandLabel?: string;
  links: readonly MarketingNavLinkItem[];
}

export function MarketingFooter({
  brandLabel = "Virality",
  links
}: MarketingFooterProps) {
  return (
    <footer className="sv-footer">
      <div className="sv-container sv-footer-inner">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <ViralityPixelLogo size={20} />
          <Typography variant="title-md" tone="default">
            {brandLabel}
          </Typography>
        </div>

        <nav aria-label="Footer navigation" className="sv-footer-links">
          {links.map((item) =>
            item.href.startsWith("#") ? (
              <a key={item.href + item.label} href={item.href} className="sv-footer-link">
                {item.label}
              </a>
            ) : (
              <Link key={item.href + item.label} to={item.href} className="sv-footer-link">
                {item.label}
              </Link>
            )
          )}
        </nav>
      </div>
    </footer>
  );
}
