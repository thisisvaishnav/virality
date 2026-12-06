import type { ReactNode } from "react";
import { useAuth } from "../lib/auth-context.js";
import { Link, navigate, useLocation } from "../lib/router.js";
import { BrandMark } from "./BrandMark.js";
import { PlanBanner } from "./PlanBanner.js";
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

  if (!session) {
    return null;
  }

  const isOwner = session.actor.isOwner;
  const visibleNavItems = APP_NAV_ITEMS.filter((item) => !item.ownerOnly || isOwner);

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
            {visibleNavItems.map((item) => (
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
            <span
              className={isOwner ? "badge badge-lime" : "badge"}
              data-testid="actor-badge"
              title={session.actor.email}
            >
              {isOwner
                ? "Owner"
                : `Member · ${session.actor.name || session.actor.email}`}
            </span>
            <WorkspaceSwitcher />
            <button type="button" className="btn btn-sm" onClick={() => void handleLogout()}>
              Sign out
            </button>
          </div>
        </div>
      </header>

      <PlanBanner />

      <main className="app-main">
        <div className="container">{children}</div>
      </main>
    </div>
  );
}
