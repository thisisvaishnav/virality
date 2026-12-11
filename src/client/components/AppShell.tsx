import { useEffect, useState, type ReactNode } from "react";
import { PLANS } from "../../shared/plans.js";
import type { BalanceSummaryDto } from "../../shared/types.js";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link, navigate, useLocation } from "../lib/router.js";
import { useMobileDrawer } from "../lib/use-mobile-drawer.js";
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
  { to: "/app", label: "Dashboard", icon: "movie", ownerOnly: false },
  { to: "/app/configure", label: "Configure", icon: "tune", ownerOnly: false },
  { to: "/app/board", label: "Approval Board", icon: "content_cut", ownerOnly: false },
  { to: "/app/workspaces", label: "Workspaces", icon: "workspaces", ownerOnly: false },
  { to: "/app/billing", label: "Billing", icon: "credit_card", ownerOnly: true }
] as const;

export function AppShell({ children, dashboard = false }: {
  children: ReactNode | ((remainingMinutes: number) => ReactNode);
  dashboard?: boolean;
}) {
  const { session, logout } = useAuth();
  const { pathname } = useLocation();
  const { isOpen: mobileMenuOpen, drawerId, close, toggle } = useMobileDrawer(pathname);
  const [balance, setBalance] = useState<BalanceSummaryDto | null>(null);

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
    <div className={dashboard ? "sv-root sv-dashboard-shell" : "sv-root"}>
      <header className="sv-app-topbar" data-testid="app-header">
        <div className="sv-container sv-app-topbar-inner">
          <Link
            to="/app"
            className="sv-brand-link"
            onClick={close}
          >
            <ViralityPixelLogo size={24} />
            <Typography
              variant="title-lg"
              tone="default"
              className="sv-brand-wordmark"
            >
              Virality
            </Typography>
          </Link>

          {dashboard ? (
            <div className="sv-dashboard-workspace"><WorkspaceSwitcher /></div>
          ) : null}

          <nav
            className="sv-nav sv-app-nav-gap"
            aria-label="Workspace navigation"
          >
            {visibleNavItems.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                className="sv-app-nav-link"
                data-testid={dashboard && item.to === "/app/board" ? "dashboard-board-link" : undefined}
                aria-current={pathname === item.to ? "page" : undefined}
              >
                {dashboard ? <Icon name={item.icon} size={17} /> : null}
                {item.label}
              </Link>
            ))}
          </nav>

          <div className="sv-app-controls">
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

            {!dashboard ? <SkeuoBadge
              variant="well"
              size="sm"
              data-testid="header-minutes-badge"
              title="Remaining Processing Minutes"
            >
              <StatusLed size={7} tone={minutesLedTone} />
              <span className="sv-tabular">
                {remainingMinutes.toLocaleString()} min
              </span>
            </SkeuoBadge> : null}

            {!dashboard ? <WorkspaceSwitcher /> : null}

            <SkeuoButton
              variant="tab"
              size="sm"
              onClick={() => void handleLogout()}
              aria-label="Sign out"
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
              onClick={toggle}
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
                    onClick={close}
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

      <PlanBanner compact={dashboard} />

      <main className="sv-app-main">
        <div className="sv-container">{typeof children === "function" ? children(remainingMinutes) : children}</div>
      </main>
    </div>
  );
}
