import { useEffect, useId, useState } from "react";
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
  activeHref?: string;
}

function isHashHref(href: string): boolean {
  return href.startsWith("#");
}

function NavItemLink({
  item,
  activeHref,
  className,
  onNavigate
}: {
  item: MarketingNavLinkItem;
  activeHref?: string;
  className: string;
  onNavigate?: () => void;
}) {
  const isActive = activeHref !== undefined && item.href === activeHref;

  if (isHashHref(item.href)) {
    return (
      <a
        href={item.href}
        className={className}
        aria-current={isActive ? "page" : undefined}
        onClick={onNavigate}
      >
        <Typography variant="label-lg" tone={isActive ? "default" : "muted"}>
          {item.label}
        </Typography>
      </a>
    );
  }

  return (
    <Link
      to={item.href}
      className={className}
      aria-current={isActive ? "page" : undefined}
      onClick={onNavigate}
    >
      <Typography variant="label-lg" tone={isActive ? "default" : "muted"}>
        {item.label}
      </Typography>
    </Link>
  );
}

export function MarketingNav({
  brandLabel = "Virality",
  brandTo = "/",
  links,
  signInLink,
  primaryCta,
  activeHref
}: MarketingNavProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const drawerId = useId();

  useEffect(() => {
    if (!mobileMenuOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileMenuOpen]);

  return (
    <header className="sv-header">
      <div className="sv-container sv-header-inner">
        <Link to={brandTo} className="sv-brand-link" onClick={() => setMobileMenuOpen(false)}>
          <ViralityPixelLogo size={26} />
          <Typography variant="title-lg" tone="default" style={{ letterSpacing: "-0.025em" }}>
            {brandLabel}
          </Typography>
        </Link>

        <nav aria-label="Primary navigation" className="sv-nav">
          {links.map((item) => (
            <NavItemLink
              key={item.href + item.label}
              item={item}
              activeHref={activeHref}
              className="sv-nav-link"
            />
          ))}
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

          <button
            type="button"
            className="skeuo-pill-tab sv-nav-toggle"
            aria-expanded={mobileMenuOpen}
            aria-controls={drawerId}
            aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
            onClick={() => setMobileMenuOpen((open) => !open)}
          >
            <Icon name={mobileMenuOpen ? "close" : "menu"} size={18} />
          </button>
        </div>
      </div>

      {mobileMenuOpen ? (
        <div id={drawerId} className="sv-container sv-mobile-drawer-wrap">
          <div className="skeuo-chassis sv-mobile-drawer">
            <nav aria-label="Mobile navigation" className="sv-mobile-nav">
              {links.map((item) => (
                <NavItemLink
                  key={`mobile-${item.href}-${item.label}`}
                  item={item}
                  activeHref={activeHref}
                  className="sv-mobile-nav-link"
                  onNavigate={() => setMobileMenuOpen(false)}
                />
              ))}
              {signInLink ? (
                <NavItemLink
                  item={signInLink}
                  activeHref={activeHref}
                  className="sv-mobile-nav-link"
                  onNavigate={() => setMobileMenuOpen(false)}
                />
              ) : null}
            </nav>
          </div>
        </div>
      ) : null}
    </header>
  );
}
