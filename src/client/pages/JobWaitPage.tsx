import { ProcessingSourceArtwork, type ProcessingSourcePreview } from "../components/ProcessingSourceArtwork.js";
import { getSourceThumbnail } from "../lib/source-thumbnail.js";
import { useEffect, useRef, useState } from "react";
import type { JobStatusResponseDto, QueueTier } from "../../shared/types.js";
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
import { navigate } from "../lib/router.js";
import "./configure-wait.css";


const PIPELINE_STEPS = [
  { key: "fetching", label: "Fetching stream", minPct: 15 },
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

export function StartingClipPreview({ preview, awaitingStatus = false }: {
  preview: ProcessingSourcePreview;
  awaitingStatus?: boolean;
}) {
  return (
    <section className="sv-job-source" aria-labelledby="job-project-title" data-testid="processing-launch-preview">
      <ProcessingSourceArtwork {...preview} />
      <div className="sv-job-source-body sv-stack-md">
        <div className="sv-job-stage-intro">
          <StatusLed size={8} tone="lime" pulse />
          <strong>{awaitingStatus ? "Checking processing status…" : "Starting clip analysis…"}</strong>
        </div>
        <p className="sv-job-next-copy">{awaitingStatus
          ? "Your request was accepted. Waiting for the first progress update."
          : "Sending your stream and clip settings. Progress will appear once the job starts."}</p>
        <ol className="sv-job-planned-stages" aria-label="Upcoming processing stages">
          {PIPELINE_STEPS.map(({key, label}) => <li key={key}>{label}</li>)}
        </ol>
      </div>
    </section>
  );
}

export function JobWaitPage({
  jobId,
  reportStatus,
  launchPreview
}: {
  jobId: string;
  reportStatus: (jobId: string, data: JobStatusResponseDto | null) => void;
  launchPreview?: ProcessingSourcePreview;
}) {
  const [data, setData] = useState<JobStatusResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [tipIndex, setTipIndex] = useState(0);
  const [notifyPermission, setNotifyPermission] = useState<string>(() =>
    typeof Notification !== "undefined" ? Notification.permission : "unsupported"
  );

  const notifiedCompleteRef = useRef(false);
  const redirectedCompleteRef = useRef(false);
  const previousTitleRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timerId: number | null = null;
    let hasStatus = false;
    let retryDelay = 1000;

    const poll = async () => {
      try {
        const next = await api.getJobStatus(jobId);
        if (cancelled) return;
        hasStatus = true;
        setData(next);
        setRetrying(false);
        retryDelay = 1000;
        setError(null);
        reportStatus(jobId, next);
        if (next.job.status !== "completed" && next.job.status !== "failed") {
          timerId = window.setTimeout(() => void poll(), 200);
        }
      } catch (err: unknown) {
        if (cancelled) return;
        if (!(err instanceof ApiClientError) || err.status === 429 || err.status >= 500) {
          setRetrying(true);
          timerId = window.setTimeout(() => void poll(), retryDelay);
          retryDelay = Math.min(retryDelay * 2, 8000);
        } else {
          setRetrying(false);
          setError(err.message);
          if (!hasStatus) reportStatus(jobId, null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [jobId, reportStatus]);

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
            body: `${data.project.title} finished processing. Opening your clips now.`
          });
        } catch {
          // Ignore browser notification exceptions in headless/restricted contexts
        }
      }
      if (!redirectedCompleteRef.current) {
        redirectedCompleteRef.current = true;
        navigate(`/dashboard/projects/${data.job.projectId}`, { replace: true });
      }
    }
  }, [data?.job.status, data?.job.projectId, data?.project.title]);

  useEffect(() => {
    return () => {
      if (previousTitleRef.current !== null && typeof document !== "undefined") {
        document.title = previousTitleRef.current;
      }
    };
  }, []);

  const handleRequestNotifications = async () => {
    if (typeof Notification === "undefined") {
      setNotifyPermission("unsupported");
      return;
    }
    const perm = await Notification.requestPermission();
    setNotifyPermission(perm);
  };

  if (loading && !data && launchPreview) return <StartingClipPreview preview={launchPreview} awaitingStatus />;

  if (loading && !data) {
    return (
      <>
        <div className="sv-wait-layout">
          <LoadingChassis label="Loading processing queue status..." />
        </div>
      </>
    );
  }

  if (error) {
    return (
      <>
        <div className="sv-wait-layout">
          <HardwareChassis className="sv-card-pad sv-stack-md">
            <Banner tone="danger" role="alert">
              {error}
            </Banner>
            <div>
              <SkeuoButton to="/dashboard" variant="tab" size="sm">
                Back to Dashboard
              </SkeuoButton>
            </div>
          </HardwareChassis>
        </div>
      </>
    );
  }

  if (!data) {
    return retrying ? (
      <div className="sv-wait-layout">
        <Banner tone="warning" role="status" testId="job-status-reconnecting">
          Reconnecting to processing status…
        </Banner>
      </div>
    ) : null;
  }

  const { job, project, source, congestionNotice } = data;
  const isCompleted = job.status === "completed";
  const isFailed = job.status === "failed";
  const currentTip = WAITING_TIPS[tipIndex] ?? WAITING_TIPS[0];

  return (
    <>
      <div className="sv-stack-lg sv-wait-layout" data-testid="job-wait-page">
        {retrying ? (
          <Banner tone="warning" role="status" testId="job-status-reconnecting">
            Reconnecting to processing status…
          </Banner>
        ) : null}
        <section className="sv-job-source" aria-labelledby="job-project-title">
          <ProcessingSourceArtwork kind={source.kind} title={project.title} thumbnail={getSourceThumbnail(source)} />
          <div className="sv-job-source-body sv-row-between sv-row-wrap sv-gap-lg">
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
              to="/dashboard"
              variant="tab"
              size="sm"
              data-testid="leave-wait-page-link"
            >
              Back to Dashboard
            </SkeuoButton>
          </div>
          </div>
        </section>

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
              to={`/dashboard/projects/${job.projectId}`}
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
                to={`/dashboard/configure?projectId=${job.projectId}`}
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

      </div>
    </>
  );
}
