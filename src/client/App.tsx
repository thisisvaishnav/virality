import { useEffect, type ReactNode } from "react";
import {
  LoadingChassis,
  SkeuoButton,
  SuspendedState
} from "./components/ui/index.js";
import { AuthProvider, useAuth } from "./lib/auth-context.js";
import { navigate, useLocation } from "./lib/router.js";
import { AcceptInvitePage } from "./pages/AcceptInvitePage.js";
import { ApprovalBoardPage } from "./pages/ApprovalBoardPage.js";
import { AuthCallbackPage } from "./pages/AuthCallbackPage.js";
import { BillingPage } from "./pages/BillingPage.js";
import { ConfigurePage } from "./pages/ConfigurePage.js";
import { DashboardPage } from "./pages/DashboardPage.js";
import { FaqPage } from "./pages/FaqPage.js";
import { JobWaitPage } from "./pages/JobWaitPage.js";
import { LandingPage } from "./pages/LandingPage.js";
import { LoginPage } from "./pages/LoginPage.js";
import { PublicStubPage } from "./pages/PlaceholderPages.js";
import { PricingPage } from "./pages/PricingPage.js";
import { PrivacyPage } from "./pages/PrivacyPage.js";
import { ProjectReviewPage } from "./pages/ProjectReviewPage.js";
import { ResetPasswordPage } from "./pages/ResetPasswordPage.js";
import { SignupPage } from "./pages/SignupPage.js";
import { VerifyEmailPage } from "./pages/VerifyEmailPage.js";
import { WorkspacesPage } from "./pages/WorkspacesPage.js";

function RequireAuth({ children }: { children: ReactNode }) {
  const { session, loading, suspendedError, logout } = useAuth();

  useEffect(() => {
    if (!loading && !session && !suspendedError) {
      navigate("/login", { replace: true });
    }
  }, [loading, session, suspendedError]);

  if (loading) {
    return (
      <div className="sv-root">
        <main className="sv-auth-wrap">
          <div style={{ width: "100%", maxWidth: 480 }}>
            <LoadingChassis label="Loading Workspace..." />
          </div>
        </main>
      </div>
    );
  }

  if (suspendedError) {
    return (
      <div className="sv-root">
        <main className="sv-auth-wrap">
          <div style={{ width: "100%", maxWidth: 520 }}>
            <SuspendedState
              testId="seat-suspended-screen"
              badge="Seat suspended"
              title="Team Seat suspended"
              message={suspendedError}
              action={
                <SkeuoButton
                  variant="lime"
                  onClick={() => {
                    void logout().then(() => navigate("/login", { replace: true }));
                  }}
                >
                  Sign out
                </SkeuoButton>
              }
            />
          </div>
        </main>
      </div>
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
    case "/auth/callback":
      return <AuthCallbackPage />;
    case "/reset-password":
      return <ResetPasswordPage />;
    case "/accept-invite":
      return <AcceptInvitePage />;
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
          <ApprovalBoardPage />
        </RequireAuth>
      );
    case "/app/workspaces":
      return (
        <RequireAuth>
          <WorkspacesPage />
        </RequireAuth>
      );
    case "/app/billing":
      return (
        <RequireAuth>
          <BillingPage />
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
