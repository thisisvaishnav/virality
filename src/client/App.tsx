import { Component, Suspense, lazy, useEffect, type ReactNode } from "react";
import { SuspendedSeatScreen } from "./components/SuspendedSeatScreen.js";
import "./studio-route-loading.css";
import { AuthProvider, useAuth } from "./lib/auth-context.js";
import { rememberDashboardReturn } from "./lib/auth-helpers.js";
import { navigate, useLocation } from "./lib/router.js";

const loadDashboard = () => import("./pages/DashboardRoute.js").then(({ DashboardRoute }) => ({ default: DashboardRoute }));
const DashboardRoute = lazy(loadDashboard);
const AcceptInvitePage = lazy(() => import("./pages/AcceptInvitePage.js").then(({ AcceptInvitePage }) => ({ default: AcceptInvitePage })));
const PublishingCalendarPage = lazy(() => import("./pages/PublishingCalendarPage.js").then(({ PublishingCalendarPage }) => ({ default: PublishingCalendarPage })));
const ApprovalBoardPage = lazy(() => import("./pages/ApprovalBoardPage.js").then(({ ApprovalBoardPage }) => ({ default: ApprovalBoardPage })));
const AuthCallbackPage = lazy(() => import("./pages/AuthCallbackPage.js").then(({ AuthCallbackPage }) => ({ default: AuthCallbackPage })));
const BillingPage = lazy(() => import("./pages/BillingPage.js").then(({ BillingPage }) => ({ default: BillingPage })));
const ClipLibraryPage = lazy(() => import("./pages/ClipLibraryPage.js").then(({ ClipLibraryPage }) => ({ default: ClipLibraryPage })));
const StudioHelpPage = lazy(() => import("./pages/StudioHelpPage.js").then(({ StudioHelpPage }) => ({ default: StudioHelpPage })));
const ClipGenerationRoute = lazy(() => import("./pages/ClipGenerationRoute.js").then(({ ClipGenerationRoute }) => ({ default: ClipGenerationRoute })));
const FaqPage = lazy(() => import("./pages/FaqPage.js").then(({ FaqPage }) => ({ default: FaqPage })));
const LandingPage = lazy(() => import("./pages/LandingPage.js").then(({ LandingPage }) => ({ default: LandingPage })));
const LoginPage = lazy(() => import("./pages/LoginPage.js").then(({ LoginPage }) => ({ default: LoginPage })));
const PublicStubPage = lazy(() => import("./pages/PlaceholderPages.js").then(({ PublicStubPage }) => ({ default: PublicStubPage })));
const PricingPage = lazy(() => import("./pages/PricingPage.js").then(({ PricingPage }) => ({ default: PricingPage })));
const PrivacyPage = lazy(() => import("./pages/PrivacyPage.js").then(({ PrivacyPage }) => ({ default: PrivacyPage })));
const ProjectReviewPage = lazy(() => import("./pages/ProjectReviewPage.js").then(({ ProjectReviewPage }) => ({ default: ProjectReviewPage })));
const ResetPasswordPage = lazy(() => import("./pages/ResetPasswordPage.js").then(({ ResetPasswordPage }) => ({ default: ResetPasswordPage })));
const SignupPage = lazy(() => import("./pages/SignupPage.js").then(({ SignupPage }) => ({ default: SignupPage })));
const VerifyEmailPage = lazy(() => import("./pages/VerifyEmailPage.js").then(({ VerifyEmailPage }) => ({ default: VerifyEmailPage })));
const WorkspacesPage = lazy(() => import("./pages/WorkspacesPage.js").then(({ WorkspacesPage }) => ({ default: WorkspacesPage })));

function RouteLoading({ studio = false }: { studio?: boolean }) {
  return (
    <main className="sv-route-loading" data-testid="route-loading" role="status" aria-live="polite">
      <div className="sv-route-loading-inner">
        <span>{studio ? "Loading Studio…" : "Loading Virality…"}</span>
        {studio ? <div className="sv-route-loading-panel" aria-hidden="true" /> : null}
      </div>
    </main>
  );
}

class RouteLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="sv-route-loading">
        <div className="sv-route-loading-inner">
          <p role="alert">Virality couldn’t open this page.</p>
          <button type="button" onClick={() => window.location.reload()}>Reload page</button>
        </div>
      </main>
    );
  }
}

function RequireAuth({ children, warmDashboard = false }: { children: ReactNode; warmDashboard?: boolean }) {
  const { session, loading, suspendedError, logout } = useAuth();
  const { pathname, search, hash } = useLocation();

  useEffect(() => {
    if (!loading && !session && !suspendedError) {
      rememberDashboardReturn(pathname + search + hash);
      navigate("/login", { replace: true });
    }
  }, [hash, loading, pathname, search, session, suspendedError]);

  useEffect(() => {
    // Code-only warm-up in parallel with session lookup. The component cannot
    // mount or fetch Workspace data until RequireAuth has verified the session.
    if (loading && warmDashboard) void loadDashboard().catch(() => {});
  }, [loading, warmDashboard]);

  if (loading) return <RouteLoading studio />;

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

function RouterView() {
  const { pathname } = useLocation();

  const jobMatch = pathname.match(/^\/dashboard\/jobs\/([^/]+)$/);
  if (pathname === "/dashboard") return <RequireAuth warmDashboard><DashboardRoute /></RequireAuth>;
  if (jobMatch || pathname === "/dashboard/configure") {
    const jobId = jobMatch ? decodeURIComponent(jobMatch[1]!) : undefined;
    return (
      <RequireAuth>
        <ClipGenerationRoute jobId={jobId} />
      </RequireAuth>
    );
  }

  const projectMatch = pathname.match(/^\/dashboard\/projects\/([^/]+)$/);
  if (projectMatch) {
    const projectId = decodeURIComponent(projectMatch[1]!);
    return (
      <RequireAuth>
        <ProjectReviewPage projectId={projectId} />
      </RequireAuth>
    );
  }

  const studioHelp = {
    "/dashboard/settings": "settings",
    "/dashboard/shortcuts": "shortcuts",
    "/dashboard/help": "help",
    "/dashboard/report-issue": "report"
  } as const;
  const helpMode = studioHelp[pathname as keyof typeof studioHelp];
  if (helpMode) return <RequireAuth><StudioHelpPage mode={helpMode} /></RequireAuth>;

  switch (pathname) {
    case "/dashboard/library":
    case "/dashboard/library/favorites":
      return (
        <RequireAuth>
          <ClipLibraryPage mode={pathname === "/dashboard/library" ? "all" : "favorites"} />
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
    case "/dashboard/calendar":
      return <RequireAuth><PublishingCalendarPage /></RequireAuth>;
    case "/dashboard/board":
      return (
        <RequireAuth>
          <ApprovalBoardPage />
        </RequireAuth>
      );
    case "/dashboard/workspaces":
      return (
        <RequireAuth>
          <WorkspacesPage />
        </RequireAuth>
      );
    case "/dashboard/billing":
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

function RouterOutlet() {
  const { pathname } = useLocation();
  const studio = pathname === "/dashboard" || pathname.startsWith("/dashboard/");
  return (
    <RouteLoadBoundary>
      <Suspense fallback={<RouteLoading studio={studio} />}>
        <RouterView />
      </Suspense>
    </RouteLoadBoundary>
  );
}

export function App() {
  return <AuthProvider><RouterOutlet /></AuthProvider>;
}
