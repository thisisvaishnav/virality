import { Component, Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { JobStatusResponseDto } from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { LoadingChassis } from "../components/ui/index.js";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link, navigate } from "../lib/router.js";
import { loadWaitingGame, preloadWaitingGame } from "../lib/waiting-game-loader.js";
import { DashboardPage } from "./DashboardPage.js";
import { ConfigurePage } from "./ConfigurePage.js";
import { JobWaitPage } from "./JobWaitPage.js";
import "./job-studio.css";

const LazyWaitingGame = lazy(loadWaitingGame);

class GameBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function ClipGenerationRoute({ jobId, dashboard = false }: { jobId?: string; dashboard?: boolean }) {
  const { session, refreshSession } = useAuth();
  const canShowGame = session?.user.hideWaitingGame === false;
  const workspaceId = session?.activeWorkspace.id;
  const [launch, setLaunch] = useState<{ path: string; workspaceId?: string; jobId: string | null } | null>(null);
  const [status, setStatus] = useState<{
    id: string;
    data: JobStatusResponseDto | null;
    hadActiveJob: boolean;
  } | null>(null);
  const [locallyHidden, setLocallyHidden] = useState(false);
  const [hiding, setHiding] = useState(false);
  const launchPath = dashboard ? "/app" : "/app/configure";
  const starting = !jobId && launch?.jobId === null && launch.path === launchPath && launch.workspaceId === workspaceId;
  const startingStatus = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLaunch((current) => {
      if (!current || current.jobId !== null) return current;
      return jobId || current.path !== launchPath || current.workspaceId !== workspaceId ? null : current;
    });
  }, [jobId, launchPath, workspaceId]);

  useEffect(() => {
    if (canShowGame && !jobId) void preloadWaitingGame({ hideWaitingGame: false });
  }, [canShowGame, jobId]);

  useEffect(() => {
    if (!jobId) window.scrollTo({ top: 0, behavior: "instant" });
  }, [dashboard, jobId]);

  useEffect(() => {
    if (starting) {
      window.scrollTo({ top: 0, behavior: "instant" });
      startingStatus.current?.focus({ preventScroll: true });
    }
  }, [starting]);

  const reportStatus = useCallback((id: string, data: JobStatusResponseDto | null) => {
    setStatus((previous) => ({
      id,
      data,
      hadActiveJob: (previous?.id === id && previous.hadActiveJob) ||
        Boolean(data && data.job.status !== "completed" && data.job.status !== "failed")
    }));
  }, []);

  const jobStatus = status?.id === jobId ? status : null;
  const job = jobStatus?.data?.job;
  const completesLaunch = Boolean(jobId && launch?.jobId === jobId);
  const showGame = canShowGame && !locallyHidden && (
    starting || (jobStatus
      ? Boolean(job && !jobStatus.data?.hideWaitingGame && job.status !== "failed" &&
        (job.status !== "completed" || jobStatus.hadActiveJob || completesLaunch))
      : completesLaunch)
  );

  const hideGame = async () => {
    setHiding(true);
    try {
      await api.hideWaitingGame();
      setLocallyHidden(true);
      await refreshSession();
    } finally {
      setHiding(false);
    }
  };

  const launchHandlers = {
    onStartAnalysis: () => setLaunch({ path: launchPath, workspaceId, jobId: null }),
    onAnalysisNotStarted: () => setLaunch((current) => current?.path === launchPath && current.jobId === null ? null : current),
    onAnalysisQueued: (id: string) => {
      if (window.location.pathname !== launchPath) return;
      setLaunch({ path: launchPath, workspaceId, jobId: id });
      navigate(`/app/jobs/${id}`);
    }
  };

  return (
    <AppShell dashboard>
      {(remainingMinutes) => (
        <div className={jobId || starting ? "sv-job-studio" : undefined}>
          {jobId || starting ? (
            <nav aria-label="Breadcrumb" className="sv-job-breadcrumb">
              <Link to="/app">Dashboard</Link><span aria-hidden="true">/</span>
              <Link to="/app/library">Clips</Link><span aria-hidden="true">/</span>
              <span aria-current="page">Processing</span>
            </nav>
          ) : null}
          <div className={jobId || starting ? "sv-job-columns" : undefined}>
          {jobId ? (
            <JobWaitPage key={jobId} jobId={jobId} reportStatus={reportStatus} />
          ) : starting ? (
            <div ref={startingStatus} tabIndex={-1} role="status" data-testid="clip-analysis-starting">
              <LoadingChassis label="Starting clip analysis..." />
            </div>
          ) : null}
          {showGame ? (
            <aside className="sv-job-game" aria-label="Waiting game">
                <GameBoundary key={starting || completesLaunch ? "current-launch" : jobId}>
                  <Suspense fallback={<LoadingChassis label="Loading waiting mini-game..." />}>
                    <LazyWaitingGame
                      completed={job?.status === "completed"}
                      projectId={job?.projectId ?? ""}
                      onHidePermanently={hideGame}
                      hiding={hiding}
                    />
                  </Suspense>
                </GameBoundary>
            </aside>
          ) : null}
          </div>
          {!jobId ? (
            <div hidden={starting}>
              {dashboard ? <DashboardPage key={workspaceId} remainingMinutes={remainingMinutes} /> : (
                <ConfigurePage key={workspaceId} {...launchHandlers} />
              )}
            </div>
          ) : null}
        </div>
      )}
    </AppShell>
  );
}
