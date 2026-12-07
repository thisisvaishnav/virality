import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type { JobStatusResponseDto, QueueTier } from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import {
  Banner,
  HardwareChassis,
  Icon,
  LoadingChassis,
  ProgressBar,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "../components/ui/index.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { navigate } from "../lib/router.js";
import { loadWaitingGame } from "../lib/waiting-game-loader.js";
import "./configure-wait.css";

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
    body: "Each creator workspace keeps its own caption presets, framing defaults, and connected YouTube/Instagram accounts."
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
        <div className="sv-wait-layout">
          <LoadingChassis label="Loading processing queue status..." />
        </div>
      </AppShell>
    );
  }

  if (error && !data) {
    return (
      <AppShell>
        <div className="sv-wait-layout">
          <HardwareChassis className="sv-card-pad sv-stack-md">
            <Banner tone="danger" role="alert">
              {error}
            </Banner>
            <div>
              <SkeuoButton to="/app" variant="tab" size="sm">
                Back to Dashboard
              </SkeuoButton>
            </div>
          </HardwareChassis>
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
      <div className="sv-stack-lg sv-wait-layout" data-testid="job-wait-page">
        <div className="sv-row-between sv-row-wrap sv-gap-lg">
          <div className="sv-stack-xs sv-min-0">
            <div className="sv-cluster sv-gap-sm">
              <SkeuoBadge variant="lime" size="sm" data-testid="job-tier-badge">
                <StatusLed size={7} tone="lime" pulse={!isCompleted && !isFailed} />
                <span>{formatTierLabel(job.queueTier)}</span>
              </SkeuoBadge>
              <SkeuoBadge variant="neutral" size="sm">
                {source.kind === "youtube" ? "YouTube" : "Uploaded file"}
              </SkeuoBadge>
            </div>
            <Typography as="h1" variant="headline-md" tone="default" className="sv-wrap-anywhere">
              {project.title}
            </Typography>
          </div>

          <div className="sv-cluster sv-gap-sm">
            <SkeuoButton
              variant="tab"
              size="sm"
              data-testid="enable-browser-notify-btn"
              onClick={() => void handleRequestNotifications()}
              disabled={notifyPermission === "granted" || notifyPermission === "unsupported"}
            >
              {notifyPermission === "granted"
                ? "Browser alerts enabled"
                : notifyPermission === "unsupported"
                  ? "Browser alerts unavailable"
                  : "Notify me when ready"}
            </SkeuoButton>
            <SkeuoButton
              to="/app"
              variant="tab"
              size="sm"
              data-testid="leave-wait-page-link"
            >
              Back to Dashboard
            </SkeuoButton>
          </div>
        </div>

        {isCompleted ? (
          <HardwareChassis
            as="section"
            showScrews
            screwSize="sm"
            className="sv-card-pad sv-row-between sv-row-wrap sv-gap-lg sv-wait-complete-card"
            role="status"
            data-testid="job-complete-banner"
          >
            <div className="sv-stack-xs sv-min-0">
              <div>
                <SkeuoBadge variant="lime" size="sm">
                  <StatusLed size={7} tone="lime" />
                  <span>Complete</span>
                </SkeuoBadge>
              </div>
              <Typography as="h2" variant="title-lg" tone="default">
                Your clips are ready
              </Typography>
              <Typography as="p" variant="body-md" tone="muted" className="sv-text-md">
                Ranked moments and score breakdowns are ready for review.
              </Typography>
            </div>
            <SkeuoButton
              to={`/app/projects/${job.projectId}`}
              variant="lime"
              size="md"
              data-testid="view-clips-btn"
            >
              <span>View clips</span>
              <Icon name="arrow_forward" size={16} />
            </SkeuoButton>
          </HardwareChassis>
        ) : null}

        {isFailed ? (
          <Banner
            tone="danger"
            role="alert"
            testId="job-failed-banner"
            title="Processing failed"
            actions={
              <SkeuoButton
                to={`/app/configure?projectId=${job.projectId}`}
                variant="tab"
                size="sm"
              >
                Return to Configure
              </SkeuoButton>
            }
          >
            {job.failureReason ?? "An unexpected error occurred during analysis."}
          </Banner>
        ) : null}

        {congestionNotice ? (
          <Banner tone="warning" role="status" testId="job-congestion-notice">
            <strong>High demand notice:</strong> {congestionNotice}
          </Banner>
        ) : null}

        <HardwareChassis
          as="section"
          showScrews
          screwSize="sm"
          className="sv-card-pad sv-stack-md"
          data-testid="job-stage-card"
        >
          <div className="sv-row-between sv-row-wrap sv-gap-md">
            <div className="sv-stack-xs sv-min-0">
              <Typography variant="label-sm" tone="muted">
                CURRENT PIPELINE STAGE
              </Typography>
              <Typography as="h2" variant="title-lg" tone="default">
                <span data-testid="job-friendly-stage">{job.friendlyStage}</span>
              </Typography>
            </div>

            <div
              className="sv-stack-xs sv-metrics-end"
              data-testid="job-queue-metrics"
            >
              <Typography variant="title-lg" tone="lime" tabularNums>
                <span data-testid="job-progress-pct">{job.progressPct}%</span>
              </Typography>
              {job.status === "queued" ? (
                <Typography variant="label-sm" tone="muted" tabularNums>
                  <span data-testid="job-queue-position">
                    Queue position #{job.queuePosition}
                  </span>
                </Typography>
              ) : null}
              {!isCompleted && !isFailed ? (
                <Typography variant="label-sm" tone="muted" tabularNums>
                  <span data-testid="job-eta">
                    Estimated wait: {formatEta(job.etaSeconds)}
                  </span>
                </Typography>
              ) : null}
            </div>
          </div>

          <ProgressBar
            value={job.progressPct}
            max={100}
            tone={isFailed ? "danger" : "lime"}
            size="md"
            ariaLabel="Processing progress"
            testId="job-progress-bar"
          />

          <div className="sv-wait-stage-list" data-testid="job-stage-stepper">
            {PIPELINE_STEPS.map((step) => {
              const isDone = job.progressPct > step.minPct || isCompleted;
              const isCurrent = job.status === step.key;
              return (
                <RecessedWell
                  key={step.key}
                  className={[
                    "sv-wait-stage-item",
                    isDone ? "is-done" : "",
                    isCurrent ? "is-current" : ""
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  data-testid={`stage-step-${step.key}`}
                >
                  <StatusLed
                    size={8}
                    tone={isCurrent ? "lime" : isDone ? "success" : "muted"}
                    pulse={isCurrent}
                  />
                  <span>{step.label}</span>
                </RecessedWell>
              );
            })}
          </div>

          <div className="sv-stack-sm">
            <div>
              <SkeuoButton
                variant="tab"
                size="sm"
                data-testid="job-technical-details-toggle"
                aria-expanded={showTechDetails}
                onClick={() => setShowTechDetails((prev) => !prev)}
              >
                {showTechDetails ? "Hide technical details" : "Show technical details"}
              </SkeuoButton>
            </div>

            {showTechDetails ? (
              <RecessedWell className="sv-well-pad sv-stack-xs" data-testid="job-technical-details">
                <code className="sv-tech-code">
                  {job.technicalDetail ?? `Stage=${job.status}`}
                </code>
                <Typography
                  variant="label-sm"
                  tone="muted"
                  tabularNums
                  className="sv-wrap-anywhere"
                >
                  Job ID: {job.id} · Status: {job.status} · Queue tier: {job.queueTier} ·
                  Timeframe: {job.timeframeStartSec}s–{job.timeframeEndSec}s · Billed:{" "}
                  {job.billedMinutes} min (Reused: {job.reusedMinutes} min)
                </Typography>
              </RecessedWell>
            ) : null}
          </div>
        </HardwareChassis>

        <div className="sv-grid-2">
          <HardwareChassis
            as="section"
            className="sv-card-pad sv-stack-sm"
            data-testid="safe-to-leave-notice"
          >
            <div className="sv-cluster sv-gap-sm">
              <Icon name="schedule" size={18} className="sv-tone-lime" />
              <Typography as="h2" variant="title-md" tone="default">
                Leave page safely
              </Typography>
            </div>
            <Typography as="p" variant="body-md" tone="muted" className="sv-text-md">
              You can leave this page safely — processing continues in the background and
              we&apos;ll email you a direct link to your clips as soon as analysis finishes.
            </Typography>
          </HardwareChassis>

          <HardwareChassis
            as="section"
            className="sv-card-pad sv-stack-sm"
            data-testid="waiting-tips-card"
          >
            <div className="sv-row-between sv-row-wrap sv-gap-sm">
              <SkeuoBadge variant="neutral" size="sm">
                Workflow tip
              </SkeuoBadge>
              <SkeuoButton
                variant="tab"
                size="sm"
                data-testid="next-waiting-tip-btn"
                onClick={() => setTipIndex((prev) => (prev + 1) % WAITING_TIPS.length)}
              >
                Next tip
              </SkeuoButton>
            </div>
            <Typography as="strong" variant="title-md" tone="default">
              <span data-testid="waiting-tip-title">{currentTip.title}</span>
            </Typography>
            <Typography as="p" variant="body-md" tone="muted" className="sv-text-md">
              {currentTip.body}
            </Typography>
          </HardwareChassis>
        </div>

        {showWaitingGame ? (
          <Suspense
            fallback={
              <HardwareChassis
                as="section"
                className="sv-card-pad sv-stack-sm"
                data-testid="waiting-game-loading"
                aria-busy="true"
              >
                <Typography as="p" variant="body-md" tone="muted">
                  Loading waiting mini-game...
                </Typography>
              </HardwareChassis>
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
