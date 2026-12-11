import { useEffect, type ReactNode } from "react";
import { SuspendedSeatScreen } from "./components/SuspendedSeatScreen.js";
import { LoadingChassis } from "./components/ui/index.js";
import { AuthProvider, useAuth } from "./lib/auth-context.js";
import { navigate, useLocation } from "./lib/router.js";
import { AcceptInvitePage } from "./pages/AcceptInvitePage.js";
import { ApprovalBoardPage } from "./pages/ApprovalBoardPage.js";
import { AuthCallbackPage } from "./pages/AuthCallbackPage.js";
import { BillingPage } from "./pages/BillingPage.js";
import { ClipLibraryPage } from "./pages/ClipLibraryPage.js";
import { StudioHelpPage } from "./pages/StudioHelpPage.js";
import { ClipGenerationRoute } from "./pages/ClipGenerationRoute.js";
import { FaqPage } from "./pages/FaqPage.js";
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
          <div className="sv-auth-stage-sm">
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
          <SuspendedSeatScreen
            description={suspendedError}
            onSignOut={() => {
              void logout().then(() => navigate("/login", { replace: true }));
            }}
          />
        </main>
      </div>
    );
  }

  if (!session) {
    return null;
  }

  return <>{children}</>;
}

function NotFoundPage() {
  return <PublicStubPage title="Page not found" description="The requested route does not exist." />;
}

function decodeRouteId(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    return null;
  }
}

function RouterView() {
  const { pathname } = useLocation();

  const jobMatch = pathname.match(/^\/app\/jobs\/([^/]+)$/);
  if (jobMatch || pathname === "/app/configure" || pathname === "/app") {
    const jobId = jobMatch ? decodeRouteId(jobMatch[1]!) : undefined;
    if (jobId === null) return <NotFoundPage />;
    return (
      <RequireAuth>
        <ClipGenerationRoute jobId={jobId} dashboard={pathname === "/app"} />
      </RequireAuth>
    );
  }

  const projectMatch = pathname.match(/^\/app\/projects\/([^/]+)$/);
  if (projectMatch) {
    const projectId = decodeRouteId(projectMatch[1]!);
    if (projectId === null) return <NotFoundPage />;
    return (
      <RequireAuth>
        <ProjectReviewPage projectId={projectId} />
      </RequireAuth>
    );
  }

  const studioHelp = {
    "/app/settings": "settings",
    "/app/shortcuts": "shortcuts",
    "/app/help": "help",
    "/app/report-issue": "report"
  } as const;
  const helpMode = studioHelp[pathname as keyof typeof studioHelp];
  if (helpMode) return <RequireAuth><StudioHelpPage mode={helpMode} /></RequireAuth>;

  switch (pathname) {
    case "/app/library":
    case "/app/library/favorites":
      return (
        <RequireAuth>
          <ClipLibraryPage mode={pathname === "/app/library" ? "all" : "favorites"} />
        </RequireAuth>
      );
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
      return <NotFoundPage />;
  }
}

export function App() {
  return (
    <AuthProvider>
      <RouterView />
    </AuthProvider>
  );
}
