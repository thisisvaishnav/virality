import { useOptionalAuth, type AuthContextValue } from "../../lib/auth-context.js";
import { Link } from "../../lib/router.js";
import { useMobileDrawer } from "../../lib/use-mobile-drawer.js";
import { Icon, SkeuoButton, Typography, ViralityPixelLogo } from "../ui/index.js";
import { PublicIdentityMenu, type PublicIdentityState } from "./PublicIdentityMenu.js";

export type PublicAuthSnapshot = Pick<
  AuthContextValue,
  "loading" | "actor" | "identityEmail" | "suspendedError"
>;

/**
 * Resolves the public header Identity state from client auth state.
 * Any non-loading `suspendedError` resolves to `{ kind: "suspended", email }` even if `email` is null.
 */
export function resolvePublicIdentity(auth: PublicAuthSnapshot | null): PublicIdentityState | null {
  if (!auth || auth.loading) {
    return null;
  }
  if (auth.actor) {
    return { kind: "active", actor: auth.actor };
  }
  if (auth.suspendedError) {
    return { kind: "suspended", email: auth.identityEmail };
  }
  return null;
}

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
  const { isOpen: mobileMenuOpen, drawerId, close, toggle } = useMobileDrawer();
  const auth = useOptionalAuth();
  const publicIdentity = resolvePublicIdentity(auth);
  const resolvedPrimaryCta: MarketingNavLinkItem = publicIdentity
    ? { label: "Go to app", href: "/dashboard" }
    : primaryCta;

  return (
    <header className="sv-header">
      <div className="sv-container sv-header-inner">
        <Link to={brandTo} className="sv-brand-link" onClick={close}>
          <ViralityPixelLogo size={26} />
          <Typography variant="title-lg" tone="default" className="sv-brand-wordmark">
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
          {publicIdentity && auth ? (
            <PublicIdentityMenu
              identity={publicIdentity}
              onSignOut={auth.logout}
              onBeforeOpen={close}
            />
          ) : signInLink ? (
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
            {...(isHashHref(resolvedPrimaryCta.href)
              ? { href: resolvedPrimaryCta.href }
              : { to: resolvedPrimaryCta.href })}
          >
            <Typography variant="label-lg" tone="inverse">
              {resolvedPrimaryCta.label}
            </Typography>
            <Icon name="arrow_forward" size={18} />
          </SkeuoButton>

          <button
            type="button"
            className="skeuo-pill-tab sv-nav-toggle"
            aria-expanded={mobileMenuOpen}
            aria-controls={drawerId}
            aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
            onClick={toggle}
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
                  onNavigate={close}
                />
              ))}
              {!publicIdentity && signInLink ? (
                <NavItemLink
                  item={signInLink}
                  activeHref={activeHref}
                  className="sv-mobile-nav-link"
                  onNavigate={close}
                />
              ) : null}
            </nav>
          </div>
        </div>
      ) : null}
    </header>
  );
}
