import { useEffect, type ReactNode } from "react";
import { AuthProvider, useAuth } from "./lib/auth-context.js";
import { navigate, useLocation } from "./lib/router.js";
import { ConfigurePage } from "./pages/ConfigurePage.js";
import { DashboardPage } from "./pages/DashboardPage.js";
import { FaqPage } from "./pages/FaqPage.js";
import { JobWaitPage } from "./pages/JobWaitPage.js";
import { LandingPage } from "./pages/LandingPage.js";
import { LoginPage } from "./pages/LoginPage.js";
import { AppStubPage, PublicStubPage } from "./pages/PlaceholderPages.js";
import { PricingPage } from "./pages/PricingPage.js";
import { PrivacyPage } from "./pages/PrivacyPage.js";
import { ProjectReviewPage } from "./pages/ProjectReviewPage.js";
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

  const jobMatch = pathname.match(/^\/app\/jobs\/([^/]+)$/);
  if (jobMatch) {
    const jobId = decodeURIComponent(jobMatch[1]!);
    return (
      <RequireAuth>
        <JobWaitPage jobId={jobId} />
      </RequireAuth>
    );
  }

  const projectMatch = pathname.match(/^\/app\/projects\/([^/]+)$/);
  if (projectMatch) {
    const projectId = decodeURIComponent(projectMatch[1]!);
    return (
      <RequireAuth>
        <ProjectReviewPage projectId={projectId} />
      </RequireAuth>
    );
  }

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
      return <PricingPage />;
    case "/faq":
      return <FaqPage />;
    case "/privacy":
      return <PrivacyPage />;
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
