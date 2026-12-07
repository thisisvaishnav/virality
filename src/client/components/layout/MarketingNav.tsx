import { Link } from "../../lib/router.js";
import { Icon, SkeuoButton, Typography, ViralityPixelLogo } from "../ui/index.js";

export interface MarketingNavLinkItem {
  label: string;
  href: string;
}

export interface MarketingNavProps {
  brandLabel?: string;
  brandTo?: string;
  links: readonly MarketingNavLinkItem[];
  signInLink?: MarketingNavLinkItem;
  primaryCta: MarketingNavLinkItem;
}

function isHashHref(href: string): boolean {
  return href.startsWith("#");
}

export function MarketingNav({
  brandLabel = "Virality",
  brandTo = "/",
  links,
  signInLink,
  primaryCta
}: MarketingNavProps) {
  return (
    <header className="sv-header">
      <div className="sv-container sv-header-inner">
        <Link to={brandTo} className="sv-brand-link">
          <ViralityPixelLogo size={26} />
          <Typography variant="title-lg" tone="default" style={{ letterSpacing: "-0.025em" }}>
            {brandLabel}
          </Typography>
        </Link>

        <nav aria-label="Primary navigation" className="sv-nav">
          {links.map((item) =>
            isHashHref(item.href) ? (
              <a key={item.href + item.label} href={item.href} className="sv-nav-link">
                <Typography variant="label-lg" tone="muted">
                  {item.label}
                </Typography>
              </a>
            ) : (
              <Link key={item.href + item.label} to={item.href} className="sv-nav-link">
                <Typography variant="label-lg" tone="muted">
                  {item.label}
                </Typography>
              </Link>
            )
          )}
        </nav>

        <div className="sv-header-actions">
          {signInLink ? (
            <Link to={signInLink.href} className="sv-nav-link sv-header-signin">
              <Typography variant="label-lg" tone="muted">
                {signInLink.label}
              </Typography>
            </Link>
          ) : null}

          <SkeuoButton
            variant="lime"
            size="md"
            data-component-id="button-secondary"
            data-component-type="button"
            data-component-variant="secondary"
            {...(isHashHref(primaryCta.href)
              ? { href: primaryCta.href }
              : { to: primaryCta.href })}
          >
            <Typography variant="label-lg" tone="inverse">
              {primaryCta.label}
            </Typography>
            <Icon name="arrow_forward" size={18} />
          </SkeuoButton>
        </div>
      </div>
    </header>
  );
}
