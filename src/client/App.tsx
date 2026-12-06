import { useEffect, type ReactNode } from "react";
import { AuthProvider, useAuth } from "./lib/auth-context.js";
import { navigate, useLocation } from "./lib/router.js";
import { ConfigurePage } from "./pages/ConfigurePage.js";
import { DashboardPage } from "./pages/DashboardPage.js";
import { LandingPage } from "./pages/LandingPage.js";
import { LoginPage } from "./pages/LoginPage.js";
import { AppStubPage, PublicStubPage } from "./pages/PlaceholderPages.js";
import { SignupPage } from "./pages/SignupPage.js";
import { VerifyEmailPage } from "./pages/VerifyEmailPage.js";

function RequireAuth({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth();

  useEffect(() => {
    if (!loading && !session) {
      navigate("/login", { replace: true });
    }
  }, [loading, session]);

  if (loading) {
    return (
      <main className="auth-page">
        <p className="muted">Loading workspace...</p>
      </main>
    );
  }

  if (!session) {
    return null;
  }

  return <>{children}</>;
}

function RouterView() {
  const { pathname } = useLocation();

  switch (pathname) {
    case "/":
      return <LandingPage />;
    case "/signup":
      return <SignupPage />;
    case "/login":
      return <LoginPage />;
    case "/verify-email":
      return <VerifyEmailPage />;
    case "/pricing":
      return (
        <PublicStubPage
          title="Pricing"
          description="Free Trial, Pro ($39/mo · 300 minutes · 3 workspaces), and Agency ($149/mo · 3,000 minutes · 10 workspaces · 3 seats)."
        />
      );
    case "/faq":
      return (
        <PublicStubPage
          title="Frequently Asked Questions"
          description="Answers covering Free Trial limits, processing minute accounting, client privacy, and YouTube Shorts / Instagram Reels publishing."
        />
      );
    case "/privacy":
      return (
        <PublicStubPage
          title="Privacy & Content Retention"
          description="Uploaded footage is isolated per client workspace, never used for model training, and deletable at any time."
        />
      );
    case "/app":
      return (
        <RequireAuth>
          <DashboardPage />
        </RequireAuth>
      );
    case "/app/configure":
      return (
        <RequireAuth>
          <ConfigurePage />
        </RequireAuth>
      );
    case "/app/board":
      return (
        <RequireAuth>
          <AppStubPage
            title="Approval Board"
            description="Review Ready, Needs Review, Approved, Scheduled, and Published clips per workspace."
          />
        </RequireAuth>
      );
    case "/app/workspaces":
      return (
        <RequireAuth>
          <AppStubPage
            title="Client Workspaces"
            description="Manage per-creator styles, presets, and credential-safe workspace duplication."
          />
        </RequireAuth>
      );
    case "/app/billing":
      return (
        <RequireAuth>
          <AppStubPage
            title="Billing & Processing Minutes"
            description="Manage your plan tier, annual billing discount, top-up packs, and minute ledger."
          />
        </RequireAuth>
      );
    default:
      return (
        <PublicStubPage
          title="Page not found"
          description="The requested route does not exist."
        />
      );
  }
}

export function App() {
  return (
    <AuthProvider>
      <RouterView />
    </AuthProvider>
  );
}
