import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type { JobStatusResponseDto, QueueTier } from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link, navigate } from "../lib/router.js";
import { loadWaitingGame } from "../lib/waiting-game-loader.js";

const LazyWaitingGame = lazy(loadWaitingGame);

const PIPELINE_STEPS = [
  { key: "fetching", label: "Fetching video", minPct: 15 },
  { key: "preparing", label: "Preparing", minPct: 35 },
  { key: "transcribing", label: "Listening to the audio", minPct: 60 },
  { key: "scoring", label: "Finding the best moments", minPct: 82 },
  { key: "rendering", label: "Preparing clips", minPct: 95 }
] as const;

const WAITING_TIPS = [
  {
    title: "Inspect the 5 scoring signals",
    body: "Click \"Why this clip works\" on any candidate to review Hook, Retention, Emotion, Clarity, and Trend Relevance."
  },
  {
    title: "Save client styles per workspace",
    body: "Each creator workspace keeps its own caption presets, framing defaults, and connected YouTube/Instagram channels."
  },
  {
    title: "Reprocess without repaying",
    body: "Changing clip type or quality mode on the same timeframe reuses your cached transcript at zero extra source-minute cost."
  },
  {
    title: "Up to 20 quality clips",
    body: "Virality caps each run at 20 strong moments and never pads weak filler segments when fewer qualify."
  }
] as const;

function formatEta(seconds: number): string {
  if (seconds <= 0) {
    return "Less than 5s";
  }
  if (seconds < 60) {
    return `~${seconds}s`;
  }
  const mins = Math.floor(seconds / 60);
  const remSec = seconds % 60;
  return remSec > 0 ? `~${mins}m ${remSec}s` : `~${mins}m`;
}

function formatTierLabel(tier: QueueTier): string {
  if (tier === "agency") return "Agency Priority";
  if (tier === "pro") return "Pro Priority";
  return "Free Queue";
}

export function JobWaitPage({ jobId }: { jobId: string }) {
  const { refreshSession } = useAuth();
  const [data, setData] = useState<JobStatusResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [tipIndex, setTipIndex] = useState(0);
  const [gameInteracted, setGameInteracted] = useState(false);
  const [hidingGame, setHidingGame] = useState(false);
  const [locallyHidden, setLocallyHidden] = useState(false);
  const [wasLongWait, setWasLongWait] = useState(false);
  const [notifyPermission, setNotifyPermission] = useState<string>(() =>
    typeof Notification !== "undefined" ? Notification.permission : "unsupported"
  );

  const notifiedCompleteRef = useRef(false);
  const previousTitleRef = useRef<string | null>(null);

  useEffect(() => {
    setWasLongWait(false);
    setGameInteracted(false);
    setLocallyHidden(false);
    notifiedCompleteRef.current = false;
  }, [jobId]);

  const fetchStatus = useCallback(async () => {
    try {
      const next = await api.getJobStatus(jobId);
      setData(next);
      setError(null);
      if (next.job.etaSeconds > 60) {
        setWasLongWait(true);
      }
      return next;
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to load processing status."
      );
      return null;
    } finally {
      setLoading(false);
    }
  }, [jobId]);

  // Initial load + polling while active
  useEffect(() => {
    let cancelled = false;
    let timerId: number | null = null;

    const poll = async () => {
      const res = await fetchStatus();
      if (cancelled || !res) {
        return;
      }
      if (res.job.status !== "completed" && res.job.status !== "failed") {
        timerId = window.setTimeout(() => {
          void poll();
        }, 200);
      }
    };

    void poll();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [fetchStatus]);

  // Rotate helpful tips while waiting
  useEffect(() => {
    const id = window.setInterval(() => {
      setTipIndex((prev) => (prev + 1) % WAITING_TIPS.length);
    }, 4500);
    return () => window.clearInterval(id);
  }, []);

  // Title-bar update & optional browser notification on completion
  useEffect(() => {
    if (previousTitleRef.current === null && typeof document !== "undefined") {
      previousTitleRef.current = document.title;
    }
    if (data?.job.status === "completed") {
      if (typeof document !== "undefined") {
        document.title = "Your clips are ready — Virality";
      }
      if (
        !notifiedCompleteRef.current &&
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      ) {
        notifiedCompleteRef.current = true;
        try {
          new Notification("Your clips are ready", {
            body: `${data.project.title} finished analysis and is ready for Moment Review.`
          });
        } catch {
          // Ignore browser notification exceptions in headless/restricted contexts
        }
      }
    }
  }, [data?.job.status, data?.project.title]);

  useEffect(() => {
    return () => {
      if (previousTitleRef.current !== null && typeof document !== "undefined") {
        document.title = previousTitleRef.current;
      }
    };
  }, []);

  // Seamless redirect for non-interactive runs; pause when user is actively playing the game
  useEffect(() => {
    if (data?.job.status !== "completed" || gameInteracted) {
      return;
    }
    const timer = window.setTimeout(() => {
      navigate(`/app/projects/${data.job.projectId}`);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [data?.job.status, data?.job.projectId, gameInteracted]);

  const handleRequestNotifications = async () => {
    if (typeof Notification === "undefined") {
      setNotifyPermission("unsupported");
      return;
    }
    const perm = await Notification.requestPermission();
    setNotifyPermission(perm);
  };

  const handleHideWaitingGame = async () => {
    setHidingGame(true);
    try {
      await api.hideWaitingGame();
      setLocallyHidden(true);
      await refreshSession();
    } finally {
      setHidingGame(false);
    }
  };

  if (loading && !data) {
    return (
      <AppShell>
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            Loading processing queue status...
          </p>
        </div>
      </AppShell>
    );
  }

  if (error && !data) {
    return (
      <AppShell>
        <div className="card stack-md">
          <div className="error-banner" role="alert">
            {error}
          </div>
          <Link to="/app" className="btn btn-sm" style={{ alignSelf: "flex-start" }}>
            Back to Dashboard
          </Link>
        </div>
      </AppShell>
    );
  }

  if (!data) {
    return null;
  }

  const { job, project, source, hideWaitingGame, congestionNotice } = data;
  const isCompleted = job.status === "completed";
  const isFailed = job.status === "failed";
  const isGameHidden = hideWaitingGame || locallyHidden;
  const showWaitingGame =
    !isGameHidden &&
    !isFailed &&
    (job.etaSeconds > 60 || wasLongWait);
  const currentTip = WAITING_TIPS[tipIndex] ?? WAITING_TIPS[0];

  return (
    <AppShell>
      <div className="stack-lg job-wait-layout" data-testid="job-wait-page">
        <div className="row-between">
          <div className="stack-sm" style={{ gap: "4px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <span className="badge badge-lime" data-testid="job-tier-badge">
                {formatTierLabel(job.queueTier)}
              </span>
              <span className="badge">{source.kind === "youtube" ? "YouTube" : "Uploaded file"}</span>
            </div>
            <h1 style={{ margin: 0, fontSize: "1.75rem" }}>{project.title}</h1>
          </div>

          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="enable-browser-notify-btn"
              onClick={() => void handleRequestNotifications()}
              disabled={notifyPermission === "granted" || notifyPermission === "unsupported"}
            >
              {notifyPermission === "granted"
                ? "Browser alerts enabled"
                : notifyPermission === "unsupported"
                  ? "Browser alerts unavailable"
                  : "Notify me when ready"}
            </button>
            <Link to="/app" className="btn btn-sm" data-testid="leave-wait-page-link">
              Back to Dashboard
            </Link>
          </div>
        </div>

        {isCompleted ? (
          <section
            className="card card-prominent row-between"
            role="status"
            data-testid="job-complete-banner"
          >
            <div className="stack-sm" style={{ gap: "4px" }}>
              <span className="badge badge-lime">Complete</span>
              <h2 style={{ margin: 0, fontSize: "1.25rem" }}>Your clips are ready</h2>
              <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                Ranked moments and score breakdowns are ready for review.
              </p>
            </div>
            <Link
              to={`/app/projects/${job.projectId}`}
              className="btn btn-primary"
              data-testid="view-clips-btn"
            >
              View clips
            </Link>
          </section>
        ) : null}

        {isFailed ? (
          <section className="error-banner stack-sm" role="alert" data-testid="job-failed-banner">
            <strong>Processing failed</strong>
            <span>{job.failureReason ?? "An unexpected error occurred during analysis."}</span>
            <Link
              to={`/app/configure?projectId=${job.projectId}`}
              className="btn btn-sm"
              style={{ alignSelf: "flex-start" }}
            >
              Return to Configure
            </Link>
          </section>
        ) : null}

        {congestionNotice ? (
          <div className="congestion-banner" role="status" data-testid="job-congestion-notice">
            <strong>High demand notice:</strong> {congestionNotice}
          </div>
        ) : null}

        <section className="card stack-md" data-testid="job-stage-card">
          <div className="row-between">
            <div className="stack-sm" style={{ gap: "4px" }}>
              <span className="muted" style={{ fontSize: "0.8125rem" }}>
                Current pipeline stage
              </span>
              <h2 style={{ margin: 0, fontSize: "1.375rem" }} data-testid="job-friendly-stage">
                {job.friendlyStage}
              </h2>
            </div>

            <div className="stack-sm" style={{ alignItems: "flex-end", gap: "2px" }} data-testid="job-queue-metrics">
              <span style={{ fontWeight: 700, fontSize: "1.125rem" }} data-testid="job-progress-pct">
                {job.progressPct}%
              </span>
              {job.status === "queued" ? (
                <span className="muted" style={{ fontSize: "0.8125rem" }} data-testid="job-queue-position">
                  Queue position #{job.queuePosition}
                </span>
              ) : null}
              {!isCompleted && !isFailed ? (
                <span className="muted" style={{ fontSize: "0.8125rem" }} data-testid="job-eta">
                  Estimated wait: {formatEta(job.etaSeconds)}
                </span>
              ) : null}
            </div>
          </div>

          <div
            className="progress-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={job.progressPct}
            aria-label="Processing progress"
            data-testid="job-progress-bar"
          >
            <div
              className="progress-fill"
              style={{ width: `${Math.max(0, Math.min(100, job.progressPct))}%` }}
            />
          </div>

          <div className="stage-list" data-testid="job-stage-stepper">
            {PIPELINE_STEPS.map((step) => {
              const isDone = job.progressPct > step.minPct || isCompleted;
              const isCurrent = job.status === step.key;
              return (
                <div
                  key={step.key}
                  className={`stage-item${isDone ? " is-done" : ""}${isCurrent ? " is-current" : ""}`}
                  data-testid={`stage-step-${step.key}`}
                >
                  <span className="stage-dot" aria-hidden="true" />
                  <span>{step.label}</span>
                </div>
              );
            })}
          </div>

          <div className="stack-sm">
            <button
              type="button"
              className="btn btn-sm"
              style={{ alignSelf: "flex-start" }}
              data-testid="job-technical-details-toggle"
              aria-expanded={showTechDetails}
              onClick={() => setShowTechDetails((prev) => !prev)}
            >
              {showTechDetails ? "Hide technical details" : "Show technical details"}
            </button>

            {showTechDetails ? (
              <div className="card-subtle stack-sm" data-testid="job-technical-details">
                <code style={{ fontSize: "0.8125rem" }}>
                  {job.technicalDetail ?? `Stage=${job.status}`}
                </code>
                <span className="muted" style={{ fontSize: "0.8125rem" }}>
                  Job ID: {job.id} · Status: {job.status} · Queue tier: {job.queueTier} ·
                  Timeframe: {job.timeframeStartSec}s–{job.timeframeEndSec}s · Billed:{" "}
                  {job.billedMinutes} min (Reused: {job.reusedMinutes} min)
                </span>
              </div>
            ) : null}
          </div>
        </section>

        <div className="grid-2">
          <section className="card stack-sm" data-testid="safe-to-leave-notice">
            <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>Leave page safely</h2>
            <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
              You can leave this page safely — processing continues in the background and
              we&apos;ll email you a direct link to your clips as soon as analysis finishes.
            </p>
          </section>

          <section className="card stack-sm" data-testid="waiting-tips-card">
            <div className="row-between">
              <span className="badge">Workflow tip</span>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="next-waiting-tip-btn"
                onClick={() => setTipIndex((prev) => (prev + 1) % WAITING_TIPS.length)}
              >
                Next tip
              </button>
            </div>
            <strong data-testid="waiting-tip-title">{currentTip.title}</strong>
            <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
              {currentTip.body}
            </p>
          </section>
        </div>

        {showWaitingGame ? (
          <Suspense
            fallback={
              <section
                className="card stack-md"
                data-testid="waiting-game-loading"
                aria-busy="true"
              >
                <p className="muted" style={{ margin: 0 }}>
                  Loading waiting mini-game...
                </p>
              </section>
            }
          >
            <LazyWaitingGame
              completed={isCompleted}
              projectId={job.projectId}
              onGameInteract={() => setGameInteracted(true)}
              onHidePermanently={handleHideWaitingGame}
              hiding={hidingGame}
            />
          </Suspense>
        ) : null}
      </div>
    </AppShell>
  );
}
