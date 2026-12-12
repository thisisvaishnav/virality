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
import { StudioPrimitives } from "./shadcn/primitives.js";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher.js";
import { DashboardWorkspaceMenu } from "./DashboardWorkspaceMenu.js";
import "../styles/dashboard-studio.css";

const DASHBOARD_RAIL_KEY = "virality.dashboardRailCollapsed";

function readRailPreference(): boolean {
  try {
    return window.localStorage.getItem(DASHBOARD_RAIL_KEY) === "true";
  } catch {
    return false;
  }
}

const APP_NAV_ITEMS = [
  { to: "/dashboard", label: "Dashboard", icon: "movie", ownerOnly: false },
  { to: "/dashboard/configure", label: "Configure", icon: "tune", ownerOnly: false },
  { to: "/dashboard/board", label: "Approval Board", icon: "content_cut", ownerOnly: false },
  { to: "/dashboard/calendar", label: "Calendar", icon: "calendar", ownerOnly: false },
  { to: "/dashboard/workspaces", label: "Workspaces", icon: "workspaces", ownerOnly: false },
  { to: "/dashboard/billing", label: "Billing", icon: "credit_card", ownerOnly: true }
] as const;

const STUDIO_NAV = [
  {
    heading: null,
    items: [{ to: "/dashboard", label: "Home", name: "Home · Dashboard", icon: "movie", ownerOnly: false }]
  },
  {
    heading: "Library",
    items: [
      { to: "/dashboard/library", label: "All Clips", icon: "content_cut", ownerOnly: false },
      { to: "/dashboard/library/favorites", label: "Favorites", icon: "star", ownerOnly: false }
    ]
  },
  {
    heading: "Tools",
    items: [
      { to: "/dashboard/workspaces?view=templates", label: "Brand Templates", icon: "auto_awesome", ownerOnly: false },
      { to: "/dashboard/calendar", label: "Calendar", icon: "calendar", ownerOnly: false },
      { to: "/dashboard/board?view=schedule", label: "Social Scheduler", icon: "schedule", ownerOnly: false },
      { to: "/dashboard/billing", label: "Minute Usage", name: "Billing and Minute Usage", icon: "credit_card", ownerOnly: true },
      { to: "/dashboard/configure", label: "Clip Settings", name: "Clip Settings · Configure", icon: "tune", ownerOnly: false },
      { to: "/dashboard/workspaces", label: "Workspaces", icon: "workspaces", ownerOnly: false }
    ]
  },
  {
    heading: null,
    items: [
      { to: "/dashboard/settings", label: "Settings", icon: "settings", ownerOnly: false },
      { to: "/dashboard/shortcuts", label: "Shortcuts", icon: "bolt", ownerOnly: false },
      { to: "/dashboard/help", label: "Get Help", icon: "info", ownerOnly: false },
      { to: "/dashboard/board", label: "Review", name: "Review · Approval Board", icon: "check_circle", ownerOnly: false },
      { to: "/dashboard/report-issue", label: "Report Issue", icon: "error", ownerOnly: false }
    ]
  }
] as const;

export function AppShell({ children, dashboard = false, settingsPage = false }: {
  children: ReactNode | ((remainingMinutes: number) => ReactNode);
  dashboard?: boolean;
  settingsPage?: boolean;
}) {
  const { session, logout } = useAuth();
  const { pathname, search } = useLocation();
  const { isOpen: mobileMenuOpen, drawerId, close, toggle } = useMobileDrawer(pathname);
  const [balance, setBalance] = useState<BalanceSummaryDto | null>(null);
  const [railCollapsed, setRailCollapsed] = useState(readRailPreference);

  const toggleRail = () => {
    const next = !railCollapsed;
    setRailCollapsed(next);
    try {
      window.localStorage.setItem(DASHBOARD_RAIL_KEY, String(next));
    } catch {
      // The rail still works when browser storage is unavailable.
    }
  };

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
  const isHome = pathname === "/dashboard";
  const visibleNavItems = APP_NAV_ITEMS.filter((item) => !item.ownerOnly || isOwner);
  const remainingMinutes =
    balance?.remainingMinutes ?? PLANS[session.user.plan].monthlyMinutes;
  const minutesLedTone =
    remainingMinutes <= 0 ? "danger" : remainingMinutes <= 15 ? "warning" : "lime";

  const handleLogout = async () => {
    await logout();
    navigate("/login");
  };

  const currentStudioDestination =
    pathname === "/dashboard/workspaces" && new URLSearchParams(search).get("view") === "templates"
      ? "/dashboard/workspaces?view=templates"
      : pathname === "/dashboard/board" && new URLSearchParams(search).get("view") === "schedule"
        ? "/dashboard/board?view=schedule"
        : pathname;

  const renderStudioNavigation = (mobile: boolean) => STUDIO_NAV.map((group, groupIndex) => (
    <div className="sv-dashboard-nav-group" key={groupIndex}>
      {group.heading ? <p className="sv-dashboard-nav-heading">{group.heading}</p> : null}
      {group.items.filter((item) => !item.ownerOnly || isOwner).map((item) => {
        const name = "name" in item ? item.name : item.label;
        return (
          <Link key={item.to} to={item.to}
            className={mobile ? "sv-mobile-nav-link" : "sv-app-nav-link"}
            aria-label={name} title={item.label}
            data-testid={!mobile && item.to === "/dashboard/board" ? "dashboard-board-link" : undefined}
            aria-current={currentStudioDestination === item.to ? "page" : undefined}
            onClick={mobile ? close : undefined}>
            <Icon name={item.icon} size={17} />
            <span className="sv-dashboard-link-label">{item.label}</span>
          </Link>
        );
      })}
    </div>
  ));

  const workspaceMenuButton = (
    <button
      type="button"
      className="skeuo-pill-tab sv-nav-toggle"
      data-testid="app-mobile-menu-btn"
      aria-expanded={mobileMenuOpen}
      aria-controls={drawerId}
      aria-label={mobileMenuOpen ? "Close workspace menu" : "Open workspace menu"}
      onClick={toggle}
    >
      <Icon name={mobileMenuOpen ? "close" : "menu"} size={20} />
    </button>
  );

  return (
    <StudioPrimitives.Provider value>
    <div className={[
      "sv-root sv-studio-primitives",
      dashboard ? "sv-dashboard-shell" : "",
      dashboard && railCollapsed ? "sv-dashboard-rail-collapsed" : "",
      dashboard && mobileMenuOpen ? "sv-dashboard-menu-open" : ""
    ].filter(Boolean).join(" ")}>
      <header className="sv-app-topbar" data-testid="app-header">
        <div className="sv-container sv-app-topbar-inner">
          <Link
            to="/dashboard"
            className="sv-brand-link"
            aria-label="Virality"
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
            <>
              <button
                type="button"
                className="sv-dashboard-rail-toggle"
                aria-label={railCollapsed ? "Expand sidebar" : "Minimize sidebar"}
                title={railCollapsed ? "Expand sidebar" : "Minimize sidebar"}
                aria-expanded={!railCollapsed}
                aria-controls="dashboard-workspace-tools"
                onClick={toggleRail}
              >
                <Icon name="chevron_right" size={20} />
              </button>
              <div className="sv-dashboard-mobile-trigger">{workspaceMenuButton}</div>
              <div className="sv-dashboard-workspace" id="dashboard-workspace-tools"><DashboardWorkspaceMenu showDestinations={settingsPage} /></div>
            </>
          ) : null}

          <nav
            className="sv-nav sv-app-nav-gap"
            aria-label="Workspace navigation"
          >
            {dashboard ? renderStudioNavigation(false) : visibleNavItems.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                className="sv-app-nav-link"
                aria-label={dashboard ? item.label : undefined}
                title={dashboard ? item.label : undefined}
                data-testid={dashboard && item.to === "/dashboard/board" ? "dashboard-board-link" : undefined}
                aria-current={pathname === item.to ? "page" : undefined}
              >
                {dashboard ? <Icon name={item.icon} size={18} /> : null}
                <span className="sv-dashboard-link-label">{item.label}</span>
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

            {!dashboard || !isHome ? <SkeuoBadge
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

            {!dashboard ? workspaceMenuButton : null}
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
                {dashboard ? renderStudioNavigation(true) : visibleNavItems.map((item) => (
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
    </StudioPrimitives.Provider>
  );
}
