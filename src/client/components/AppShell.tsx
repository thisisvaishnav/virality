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
import { DashboardWorkspaceMenu } from "./DashboardWorkspaceMenu.js";
import "../styles/studio-ui.css";

const DASHBOARD_RAIL_KEY = "virality.dashboardRailCollapsed";

function readRailPreference(): boolean {
  try {
    return window.localStorage.getItem(DASHBOARD_RAIL_KEY) === "true";
  } catch {
    return false;
  }
}

const STUDIO_NAV = [
  {
    heading: null,
    items: [{ to: "/app", label: "Home", name: "Home · Dashboard", icon: "movie", ownerOnly: false }]
  },
  {
    heading: "Library",
    items: [
      { to: "/app/library", label: "All Clips", icon: "content_cut", ownerOnly: false },
      { to: "/app/library/favorites", label: "Favorites", icon: "star", ownerOnly: false }
    ]
  },
  {
    heading: "Tools",
    items: [
      { to: "/app/workspaces?view=templates", label: "Brand Templates", icon: "auto_awesome", ownerOnly: false },
      { to: "/app/board?view=schedule", label: "Social Scheduler", icon: "schedule", ownerOnly: false },
      { to: "/app/billing", label: "Minute Usage", name: "Billing and Minute Usage", icon: "credit_card", ownerOnly: true },
      { to: "/app/configure", label: "Clip Settings", name: "Clip Settings · Configure", icon: "tune", ownerOnly: false },
      { to: "/app/workspaces", label: "Workspaces", icon: "workspaces", ownerOnly: false }
    ]
  },
  {
    heading: null,
    items: [
      { to: "/app/settings", label: "Settings", icon: "settings", ownerOnly: false },
      { to: "/app/shortcuts", label: "Shortcuts", icon: "bolt", ownerOnly: false },
      { to: "/app/help", label: "Get Help", icon: "info", ownerOnly: false },
      { to: "/app/board", label: "Review", name: "Review · Approval Board", icon: "check_circle", ownerOnly: false },
      { to: "/app/report-issue", label: "Report Issue", icon: "error", ownerOnly: false }
    ]
  }
] as const;

export function AppShell({ children }: {
  children: ReactNode | ((remainingMinutes: number) => ReactNode);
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
  const isHome = pathname === "/app";
  const remainingMinutes =
    balance?.remainingMinutes ?? PLANS[session.user.plan].monthlyMinutes;
  const minutesLedTone =
    remainingMinutes <= 0 ? "danger" : remainingMinutes <= 15 ? "warning" : "lime";

  const currentUrl = `${pathname}${search}`;
  const activeNav = STUDIO_NAV.some((group) => group.items.some((item) => item.to === currentUrl)) ? currentUrl : pathname;

  const handleLogout = async () => {
    await logout();
    navigate("/login");
  };

  const renderStudioNavigation = (mobile: boolean) => STUDIO_NAV.map((group, groupIndex) => (
    <div className="sv-dashboard-nav-group" key={groupIndex}>
      {group.heading ? <p className="sv-dashboard-nav-heading">{group.heading}</p> : null}
      {group.items.filter((item) => !item.ownerOnly || isOwner).map((item) => {
        const name = "name" in item ? item.name : item.label;
        return (
          <Link key={item.to} to={item.to}
            className={mobile ? "sv-mobile-nav-link" : "sv-app-nav-link"}
            aria-label={name} title={item.label}
            data-testid={!mobile && item.to === "/app/board" ? "dashboard-board-link" : undefined}
            aria-current={activeNav === item.to ? "page" : undefined}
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
    <div className={[
      "sv-root sv-dashboard-shell",
      railCollapsed ? "sv-dashboard-rail-collapsed" : "",
      mobileMenuOpen ? "sv-dashboard-menu-open" : ""
    ].filter(Boolean).join(" ")}>
      <header className="sv-app-topbar" data-testid="app-header">
        <div className="sv-container sv-app-topbar-inner">
          <Link
            to="/app"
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

          <button
            type="button"
            className="sv-dashboard-rail-toggle"
            aria-label={railCollapsed ? "Expand sidebar" : "Minimize sidebar"}
            title={railCollapsed ? "Expand sidebar" : "Minimize sidebar"}
            aria-expanded={!railCollapsed}
            aria-controls="studio-rail-navigation"
            onClick={toggleRail}
          >
            <Icon name="chevron_right" size={20} />
          </button>
          <div className="sv-dashboard-mobile-trigger">{workspaceMenuButton}</div>
          <div className="sv-dashboard-workspace"><DashboardWorkspaceMenu /></div>

          <nav id="studio-rail-navigation" className="sv-nav sv-app-nav-gap" aria-label="Workspace navigation">
            {renderStudioNavigation(false)}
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

            {!isHome ? <SkeuoBadge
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

            <SkeuoButton
              variant="tab"
              size="sm"
              onClick={() => void handleLogout()}
              aria-label="Sign out"
            >
              <Icon name="logout" size={15} />
              <span>Sign out</span>
            </SkeuoButton>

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
                {renderStudioNavigation(true)}
              </nav>
            </div>
          </div>
        ) : null}
      </header>

      <PlanBanner compact remainingMinutes={remainingMinutes} />

      <main className="sv-app-main">
        <div className="sv-container">{typeof children === "function" ? children(remainingMinutes) : children}</div>
      </main>
    </div>
  );
}
