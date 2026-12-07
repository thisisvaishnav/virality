import { useEffect, useId, useState, type ReactNode } from "react";
import { PLANS } from "../../shared/plans.js";
import type { BalanceSummaryDto } from "../../shared/types.js";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link, navigate, useLocation } from "../lib/router.js";
import { PlanBanner } from "./PlanBanner.js";
import {
  Icon,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography,
  ViralityPixelLogo
} from "./ui/index.js";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher.js";

const APP_NAV_ITEMS = [
  { to: "/app", label: "Dashboard", ownerOnly: false },
  { to: "/app/configure", label: "Configure", ownerOnly: false },
  { to: "/app/board", label: "Approval Board", ownerOnly: false },
  { to: "/app/workspaces", label: "Workspaces", ownerOnly: false },
  { to: "/app/billing", label: "Billing", ownerOnly: true }
] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const { session, logout } = useAuth();
  const { pathname } = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [balance, setBalance] = useState<BalanceSummaryDto | null>(null);
  const drawerId = useId();

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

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

  useEffect(() => {
    if (!session) {
      setBalance(null);
      return;
    }
    let cancelled = false;
    void api
      .getConfigureContext()
      .then((ctx) => {
        if (!cancelled) {
          setBalance(ctx.balance);
        }
      })
      .catch(() => {
        // Non-fatal header readout fallback uses plan allowance
      });
    return () => {
      cancelled = true;
    };
  }, [session?.user.plan, session?.activeWorkspace.id, pathname]);

  if (!session) {
    return null;
  }

  const isOwner = session.actor.isOwner;
  const visibleNavItems = APP_NAV_ITEMS.filter((item) => !item.ownerOnly || isOwner);
  const remainingMinutes =
    balance?.remainingMinutes ?? PLANS[session.user.plan].monthlyMinutes;
  const minutesLedTone =
    remainingMinutes <= 0 ? "danger" : remainingMinutes <= 15 ? "warning" : "lime";

  const handleLogout = async () => {
    await logout();
    navigate("/login");
  };

  return (
    <div className="sv-root">
      <header className="sv-app-topbar" data-testid="app-header">
        <div className="sv-container sv-app-topbar-inner">
          <Link
            to="/app"
            className="sv-brand-link"
            onClick={() => setMobileMenuOpen(false)}
          >
            <ViralityPixelLogo size={24} />
            <Typography
              variant="title-lg"
              tone="default"
              style={{ letterSpacing: "-0.025em" }}
            >
              Virality
            </Typography>
          </Link>

          <nav
            className="sv-nav"
            aria-label="Workspace navigation"
            style={{ gap: "6px" }}
          >
            {visibleNavItems.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                className="sv-app-nav-link"
                aria-current={pathname === item.to ? "page" : undefined}
              >
                {item.label}
              </Link>
            ))}
          </nav>

          <div
            className="sv-app-controls"
            style={{ maxWidth: "100%", minWidth: 0 }}
          >
            <SkeuoBadge
              variant={isOwner ? "lime" : "neutral"}
              size="sm"
              data-testid="actor-badge"
              title={session.actor.email}
            >
              <StatusLed size={7} tone={isOwner ? "lime" : "info"} />
              <span>
                {isOwner
                  ? "Owner"
                  : `Member · ${session.actor.name || session.actor.email}`}
              </span>
            </SkeuoBadge>

            <SkeuoBadge
              variant="well"
              size="sm"
              data-testid="header-minutes-badge"
              title="Remaining Processing Minutes"
            >
              <StatusLed size={7} tone={minutesLedTone} />
              <span className="sv-tabular">
                {remainingMinutes.toLocaleString()} min
              </span>
            </SkeuoBadge>

            <WorkspaceSwitcher />

            <SkeuoButton
              variant="tab"
              size="sm"
              onClick={() => void handleLogout()}
            >
              <Icon name="logout" size={15} />
              <span>Sign out</span>
            </SkeuoButton>

            <button
              type="button"
              className="skeuo-pill-tab sv-nav-toggle"
              data-testid="app-mobile-menu-btn"
              aria-expanded={mobileMenuOpen}
              aria-controls={drawerId}
              aria-label={
                mobileMenuOpen ? "Close workspace menu" : "Open workspace menu"
              }
              onClick={() => setMobileMenuOpen((open) => !open)}
            >
              <Icon name={mobileMenuOpen ? "close" : "menu"} size={18} />
            </button>
          </div>
        </div>

        {mobileMenuOpen ? (
          <div
            id={drawerId}
            className="sv-container sv-mobile-drawer-wrap"
            data-testid="app-mobile-drawer"
          >
            <div className="skeuo-chassis sv-mobile-drawer">
              <nav aria-label="Mobile workspace navigation" className="sv-mobile-nav">
                {visibleNavItems.map((item) => (
                  <Link
                    key={`mobile-${item.to}`}
                    to={item.to}
                    className="sv-mobile-nav-link"
                    aria-current={pathname === item.to ? "page" : undefined}
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <Typography
                      variant="label-lg"
                      tone={pathname === item.to ? "lime" : "muted"}
                    >
                      {item.label}
                    </Typography>
                  </Link>
                ))}
              </nav>
            </div>
          </div>
        ) : null}
      </header>

      <PlanBanner />

      <main className="sv-app-main">
        <div className="sv-container">{children}</div>
      </main>
    </div>
  );
}
