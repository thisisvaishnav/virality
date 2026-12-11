import { Component, Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { JobStatusResponseDto } from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { LoadingChassis } from "../components/ui/index.js";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { navigate } from "../lib/router.js";
import { loadWaitingGame, preloadWaitingGame } from "../lib/waiting-game-loader.js";
import { ConfigurePage } from "./ConfigurePage.js";
import { JobWaitPage } from "./JobWaitPage.js";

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

export function ClipGenerationRoute({ jobId }: { jobId?: string }) {
  const { session, refreshSession } = useAuth();
  const canShowGame = session?.user.hideWaitingGame === false;
  const [launch, setLaunch] = useState<{ jobId: string | null } | null>(null);
  const [status, setStatus] = useState<{
    id: string;
    data: JobStatusResponseDto | null;
    hadActiveJob: boolean;
  } | null>(null);
  const [locallyHidden, setLocallyHidden] = useState(false);
  const [hiding, setHiding] = useState(false);
  const starting = !jobId && launch?.jobId === null;
  const startingStatus = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (canShowGame && !jobId) void preloadWaitingGame({ hideWaitingGame: false });
  }, [canShowGame, jobId]);

  useEffect(() => {
    if (starting) startingStatus.current?.focus();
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

  return (
    <AppShell>
      {starting || showGame ? (
        <div className="sv-stack-lg sv-wait-layout">
          {starting ? (
            <div ref={startingStatus} tabIndex={-1} role="status" data-testid="clip-analysis-starting">
              <LoadingChassis label="Starting clip analysis..." />
            </div>
          ) : null}
          {showGame ? (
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
          ) : null}
        </div>
      ) : null}
      {jobId ? (
        <JobWaitPage key={jobId} jobId={jobId} reportStatus={reportStatus} />
      ) : (
        <div hidden={starting}>
          <ConfigurePage
            onStartAnalysis={() => setLaunch({ jobId: null })}
            onAnalysisNotStarted={() => setLaunch(null)}
            onAnalysisQueued={(id) => {
              if (window.location.pathname !== "/app/configure") return;
              setLaunch({ jobId: id });
              navigate(`/app/jobs/${id}`);
            }}
          />
        </div>
      )}
    </AppShell>
  );
}
