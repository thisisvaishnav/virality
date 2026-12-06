import type { ReactNode } from "react";
import { PLANS } from "../../shared/plans.js";
import { useAuth } from "../lib/auth-context.js";
import { Link, navigate, useLocation } from "../lib/router.js";
import { BrandMark } from "./BrandMark.js";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher.js";

const APP_NAV_ITEMS = [
  { to: "/app", label: "Dashboard" },
  { to: "/app/configure", label: "Configure" },
  { to: "/app/board", label: "Approval Board" },
  { to: "/app/workspaces", label: "Workspaces" },
  { to: "/app/billing", label: "Billing" }
] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const { session, logout } = useAuth();
  const { pathname } = useLocation();

  if (!session) {
    return null;
  }

  const plan = PLANS[session.user.plan];

  const handleLogout = async () => {
    await logout();
    navigate("/login");
  };

  return (
    <div className="app-shell">
      <header className="app-topbar">
        <div className="container app-topbar-inner">
          <Link to="/app" className="brand-link">
            <BrandMark />
            <span>Virality</span>
          </Link>

          <nav className="app-nav" aria-label="Workspace navigation">
            {APP_NAV_ITEMS.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                aria-current={pathname === item.to ? "page" : undefined}
              >
                {item.label}
              </Link>
            ))}
          </nav>

          <div className="app-controls">
            <WorkspaceSwitcher />
            <button type="button" className="btn btn-sm" onClick={() => void handleLogout()}>
              Sign out
            </button>
          </div>
        </div>
      </header>

      <div className="plan-banner" data-testid="plan-banner">
        <div className="container plan-banner-inner">
          <span>
            <strong>{plan.name}</strong>
            {session.user.billingInterval === "annual" ? " (Annual 20% off)" : ""} ·{" "}
            {session.user.email} ·{" "}
            {session.user.plan === "free_trial"
              ? "1 free attempt · 720p watermarked · 24h retention"
              : `${plan.monthlyMinutes.toLocaleString()} processing min/mo · ${plan.maxWorkspaces} workspaces${
                  session.user.plan === "agency"
                    ? ` · ${plan.includedSeats + session.user.extraSeats} seats`
                    : ""
                }`}
          </span>
          <Link to="/app/billing" className="badge">
            Manage plan
          </Link>
        </div>
      </div>

      <main className="app-main">
        <div className="container">{children}</div>
      </main>
    </div>
  );
}
