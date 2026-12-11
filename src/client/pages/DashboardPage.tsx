import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { formatRetentionRemaining } from "../../shared/retention.js";
import {
  CLIP_TYPE_LABELS,
  type AnalysisJobDto,
  type BoardResponseDto,
  type ProjectDto
} from "../../shared/types.js";
import { LANDING_DEMO_SAMPLES } from "../../shared/fixtures/landing-demo.js";
import { extractYouTubeVideoId } from "../../shared/youtube.js";
import { AutoGenerateProposalBanner } from "../components/AutoGenerateProposalBanner.js";
import {
  DeleteConfirmationModal,
  type DeleteTarget
} from "../components/DeleteConfirmationModal.js";
import {
  Banner,
  HardwareChassis,
  Icon,
  ProgressBar,
  RecessedInputBar,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography,
  YouTubeBadgeIcon
} from "../components/ui/index.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { clearPendingAuthIntent, clearStoredPendingSource, savePendingSource, toPendingSourceFromPreview } from "../lib/pending-source.js";
import { Link, navigate } from "../lib/router.js";
import "./dashboard-home.css";

function ProjectRetentionBadges({ project }: { project: ProjectDto }) {
  if (project.isTrial) {
    const label = project.isExpired
      ? "Expired (24h)"
      : formatRetentionRemaining({
          isExpired: project.isExpired,
          remainingDays: project.sourceRemainingDays,
          remainingHours: project.sourceRemainingHours,
          isTrial: true
        });
    if (!label) return null;
    return (
      <SkeuoBadge
        variant={project.isExpired ? "danger" : "neutral"}
        size="sm"
        data-testid={`project-trial-retention-${project.id}`}
      >
        Trial: {label}
      </SkeuoBadge>
    );
  }

  const sourceLabel = project.sourceRetentionExpiresAt
    ? formatRetentionRemaining({
        isExpired: project.isSourceExpired,
        remainingDays: project.sourceRemainingDays,
        remainingHours: project.sourceRemainingHours
      })
    : null;
  const clipLabel = project.clipRetentionExpiresAt
    ? formatRetentionRemaining({
        isExpired: project.isClipExpired,
        remainingDays: project.clipRemainingDays,
        remainingHours: project.clipRemainingHours
      })
    : null;

  return (
    <>
      {sourceLabel ? (
        <SkeuoBadge
          variant={project.isSourceExpired ? "danger" : "neutral"}
          size="sm"
          data-testid={`project-source-retention-${project.id}`}
        >
          Source: {sourceLabel}
        </SkeuoBadge>
      ) : null}
      {clipLabel ? (
        <SkeuoBadge
          variant={project.isClipExpired ? "danger" : "neutral"}
          size="sm"
          data-testid={`project-clip-retention-${project.id}`}
        >
          Clips: {clipLabel}
        </SkeuoBadge>
      ) : null}
    </>
  );
}

export function DashboardPage({
  onStartAnalysis,
  onAnalysisNotStarted,
  onAnalysisQueued,
  remainingMinutes
}: {
  onStartAnalysis: () => void;
  onAnalysisNotStarted: () => void;
  onAnalysisQueued: (jobId: string) => void;
  remainingMinutes: number;
}) {
  const { session, refreshSession } = useAuth();
  const [board, setBoard] = useState<BoardResponseDto | null>(null);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [jobs, setJobs] = useState<AnalysisJobDto[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const [intakeUrl, setIntakeUrl] = useState("");
  const [intakeLoading, setIntakeLoading] = useState(false);
  const [intakeError, setIntakeError] = useState<string | null>(null);
  const [intakeUploadFallback, setIntakeUploadFallback] = useState(false);
  const [prepared, setPrepared] = useState<{ url: string; id: string } | null>(null);
  const intakeInFlight = useRef(false);

  useEffect(() => () => {
    intakeInFlight.current = false;
  }, []);

  const ws = session?.activeWorkspace;

  const loadDashboard = useCallback(async () => {
    if (!ws) {
      return;
    }
    try {
      const boardRes = await api.getBoard({ workspaceId: ws.id });
      setBoard(boardRes);
      setProjects(boardRes.recentProjects);
      setJobs(boardRes.activeJobs);
    } catch {
      // Fallback to individual endpoints if needed
      void api
        .listProjects(ws.id)
        .then((res) => setProjects(res.projects))
        .catch(() => {});
      void api
        .listJobs(ws.id)
        .then((res) => setJobs(res.jobs))
        .catch(() => {});
    }
  }, [ws?.id]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  if (!session || !ws) {
    return null;
  }

  const handleIntake = async (mode: "quick" | "customize") => {
    if (intakeInFlight.current) return;
    const trimmed = intakeUrl.trim();
    if (!extractYouTubeVideoId(trimmed)) {
      setIntakeError("Paste a valid YouTube video link to continue.");
      return;
    }
    if (prepared?.url === trimmed) {
      if (mode === "customize") navigate(`/app/configure?projectId=${prepared.id}`);
      else setIntakeError("This link is already imported. Open its clip settings before trying again.");
      return;
    }

    intakeInFlight.current = true;
    setIntakeLoading(true);
    setIntakeError(null);
    setIntakeUploadFallback(false);
    if (mode === "quick") onStartAnalysis();
    let enqueued = false;
    let importedId: string | null = null;

    try {
      if (mode === "customize") {
        const resolved = await api.inspectYoutubeMetadata(trimmed);
        if (!intakeInFlight.current) return;
        savePendingSource(toPendingSourceFromPreview(resolved));
        await refreshSession();
        if (intakeInFlight.current) navigate("/app/configure");
        return;
      }

      // Ingest snapshots this workspace's defaults for the full source. The
      // existing async analyze endpoint handles billing, trial caps and queueing.
      const imported = await api.ingestYouTube({ url: trimmed, workspaceId: ws.id });
      if (!intakeInFlight.current) return;
      importedId = imported.project.id;
      const queued = await api.enqueueAnalysis(importedId);
      if (!intakeInFlight.current) return;
      enqueued = true;
      if (session.pendingSource?.url === trimmed) {
        clearStoredPendingSource();
        clearPendingAuthIntent();
        void refreshSession();
      }
      onAnalysisQueued(queued.job.id);
    } catch (err: unknown) {
      if (!intakeInFlight.current) return;
      if (importedId) {
        // If the job was accepted but the response was lost, resume it rather
        // than asking the user to submit and reserve processing minutes again.
        const existing = await api.listJobs(ws.id).then(
          (result) => result.jobs.find((job) => job.projectId === importedId),
          () => undefined
        );
        if (!intakeInFlight.current) return;
        if (existing) {
          enqueued = true;
          onAnalysisQueued(existing.id);
          return;
        }
        setPrepared({ url: trimmed, id: importedId });
        void loadDashboard();
      }
      if (err instanceof ApiClientError) {
        setIntakeError(err.message);
        const details = err.details as { manualUploadFallback?: boolean; fallbackAction?: string } | undefined;
        setIntakeUploadFallback(Boolean(details?.manualUploadFallback || details?.fallbackAction === "manual_upload"));
      } else {
        setIntakeError(importedId
          ? "Couldn’t confirm that processing started. Check your recent project before retrying."
          : "Couldn’t load this video. Please try again.");
      }
    } finally {
      if (intakeInFlight.current) {
        intakeInFlight.current = false;
        setIntakeLoading(false);
        if (mode === "quick" && !enqueued) onAnalysisNotStarted();
      }
    }
  };

  const handleIntakeSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleIntake("quick");
  };

  const activeQueueJobs = jobs.filter((j) => j.status !== "completed" && j.status !== "failed");
  const needingApprovalProjects = board?.projectsNeedingApproval ??
    projects.filter((p) => !p.isExpired && p.status === "needs_review");
  const pendingApprovalClipCount =
    (board?.counts.ready ?? 0) + (board?.counts.needsReview ?? 0);

  const firstName = session.actor.name?.trim().split(/\s+/)[0];
  const configureHref = prepared?.url === intakeUrl.trim() ? `/app/configure?projectId=${prepared.id}` : "/app/configure";

  return (
    <>
      <div className="sv-stack-lg sv-dashboard-home">
        <div className="sv-dashboard-entry">
          <header className="sv-dashboard-greeting">
            <div>
              <p className="sv-dashboard-kicker">Clip studio</p>
              <h1>{firstName ? `Hey, ${firstName}` : "Your dashboard"}</h1>
            </div>
            <span className="sv-dashboard-minutes" data-testid="header-minutes-badge" title="Remaining processing minutes">
              <Icon name="schedule" size={15} />
              <span className="sv-tabular">{remainingMinutes.toLocaleString()} min</span>
            </span>
          </header>

          <section className="sv-dashboard-intake" data-testid="dashboard-intake-panel" aria-labelledby="dashboard-intake-title">
            <div className="sv-dashboard-intake-copy">
              <h2 id="dashboard-intake-title">Turn a video into clips</h2>
              <p>Paste a YouTube link and find moments using your workspace defaults.</p>
            </div>

            <RecessedInputBar
              leadingIcon={<YouTubeBadgeIcon width={24} height={17} />}
              inputProps={{
                id: "dashboard-youtube-url",
                type: "url",
                "aria-label": "Paste a YouTube link to analyze",
                placeholder: "Paste a YouTube link...",
                value: intakeUrl,
                onChange: (event) => {
                  setIntakeUrl(event.target.value);
                  setIntakeError(null);
                  setIntakeUploadFallback(false);
                }
              }}
              submitLabel="Find moments"
              submitLoadingLabel="Starting…"
              loading={intakeLoading}
              onSubmit={handleIntakeSubmit}
              belowHint={
                <div className="sv-dashboard-intake-options">
                  <Link to="/app/configure">Upload a file</Link>
                  {intakeUrl.trim() && configureHref === "/app/configure" ? (
                    <button type="button" disabled={intakeLoading} onClick={() => void handleIntake("customize")}>
                      Customize clip settings
                    </button>
                  ) : (
                    <Link to={configureHref} aria-label="Add video & configure">Customize clip settings</Link>
                  )}
                  <a href="#dashboard-samples">See an example</a>
                </div>
              }
              feedback={intakeError ? (
                <Banner
                  tone="danger"
                  role="alert"
                  actions={configureHref !== "/app/configure" ? (
                    <SkeuoButton to={configureHref} variant="tab" size="sm">Open clip settings</SkeuoButton>
                  ) : intakeUploadFallback ? (
                    <SkeuoButton to="/app/configure" variant="tab" size="sm">Upload file instead</SkeuoButton>
                  ) : undefined}
                >
                  {intakeError}
                </Banner>
              ) : null}
            />
            <p className="sv-dashboard-defaults-note">
              {CLIP_TYPE_LABELS[ws.defaultClipType]} · {ws.aspectRatio} · Entire video. Uses available processing minutes.
            </p>
          </section>
        </div>

        {session.pendingSource ? (
          <Banner
            tone="lime"
            testId="dashboard-pending-source"
            title="Pending video ready to configure"
            actions={
              <SkeuoButton to="/app/configure" variant="lime" size="sm">
                Resume in Configure
              </SkeuoButton>
            }
          >
            <Typography
              variant="label-sm"
              tone="default"
              className="sv-break-all"
            >
              {session.pendingSource.url}
            </Typography>
          </Banner>
        ) : null}

        <AutoGenerateProposalBanner
          workspace={board?.workspace ?? ws}
          onUpdated={() => void loadDashboard()}
        />

        {actionNotice ? (
          <Banner tone="lime" testId="dashboard-action-notice">
            {actionNotice}
          </Banner>
        ) : null}

        {/* Primary Operational Work: Processing Queue + Projects/Clips Needing Approval */}
        {activeQueueJobs.length || needingApprovalProjects.length ? (
        <div className="sv-dashboard-activity">
          {activeQueueJobs.length ? <HardwareChassis
            as="section"
            className="sv-card-pad sv-stack-md sv-dashboard-panel"
            data-testid="dashboard-processing-queue"
          >
            <div className="sv-row-between-wrap">
              <Typography as="h2" variant="title-lg" tone="default">
                Processing Queue
              </Typography>
              <SkeuoBadge variant="well" size="sm">{activeQueueJobs.length} active</SkeuoBadge>
            </div>
              <div className="sv-stack-sm">
                {activeQueueJobs.slice(0, 5).map((job) => {
                  const ledTone = "lime";
                  return (
                    <RecessedWell key={job.id} className="sv-well-pad sv-stack-sm">
                      <div className="sv-row-between-wrap">
                        <div className="sv-cluster sv-gap-sm sv-min-0">
                          <StatusLed size={8} tone={ledTone} pulse />
                          <Typography variant="title-md" tone="default">
                            {job.friendlyStage}
                          </Typography>
                        </div>
                        <SkeuoButton
                          to={`/app/jobs/${job.id}`}
                          variant="lime"
                          size="sm"
                        >
                          View progress
                        </SkeuoButton>
                      </div>
                      <ProgressBar
                        value={job.progressPct}
                        max={100}
                        size="sm"
                        tone={ledTone}
                        label={job.queueTier.toUpperCase()}
                        valueText={`${job.progressPct}%${
                          job.status === "queued"
                            ? ` · #${job.queuePosition} in queue`
                            : ""
                        }`}
                      />
                    </RecessedWell>
                  );
                })}
              </div>
          </HardwareChassis> : null}

          {needingApprovalProjects.length ? <HardwareChassis
            as="section"
            className="sv-card-pad sv-stack-md sv-dashboard-panel"
            data-testid="dashboard-projects-section"
          >
            <div className="sv-row-between-wrap">
              <Typography as="h2" variant="title-lg" tone="default">
                Needs Approval
              </Typography>
              <SkeuoButton to="/app/board" variant="tab" size="sm" data-testid="dashboard-board-link">
                Open board{pendingApprovalClipCount > 0 ? ` (${pendingApprovalClipCount})` : ""}
              </SkeuoButton>
            </div>
              <div className="sv-stack-sm">
                {needingApprovalProjects.map((proj) => {
                  const expired = proj.isExpired || proj.status === "expired";
                  return (
                    <RecessedWell
                      key={proj.id}
                      className="sv-well-pad"
                      data-testid={`dashboard-project-${proj.id}`}
                    >
                      <div className="sv-row-between sv-row-wrap sv-gap-md">
                        <div className="sv-stack-xs sv-min-0">
                          <div className="sv-cluster sv-gap-sm sv-min-0">
                            <Typography variant="title-md" tone="default">
                              {proj.title}
                            </Typography>
                            {expired ? (
                              <SkeuoBadge
                                variant="danger"
                                size="sm"
                                data-testid={`project-expired-badge-${proj.id}`}
                              >
                                <StatusLed size={7} tone="danger" />
                                <span>
                                  {proj.isTrial
                                    ? "Expired (24h trial ended)"
                                    : "Expired"}
                                </span>
                              </SkeuoBadge>
                            ) : (
                              <SkeuoBadge variant="lime" size="sm">
                                <StatusLed size={7} tone="lime" />
                                <span>Needs review</span>
                              </SkeuoBadge>
                            )}
                            <ProjectRetentionBadges project={proj} />
                          </div>
                          <Typography variant="label-sm" tone="muted">
                            Status: {proj.status}
                          </Typography>
                        </div>
                        <SkeuoButton
                          to={`/app/projects/${proj.id}`}
                          variant={expired ? "tab" : "lime"}
                          size="sm"
                        >
                          {expired ? "View expired project" : "Review & approve"}
                        </SkeuoButton>
                      </div>
                    </RecessedWell>
                  );
                })}
              </div>
          </HardwareChassis> : null}
        </div>
        ) : null}

        {/* Secondary Section: Recent History, Board Summary & Workspace Defaults */}
        <div className="sv-stack-lg" data-testid="dashboard-secondary-section">
          {projects.length ? <HardwareChassis
            as="section"
            className="sv-card-pad sv-stack-md sv-dashboard-panel"
            data-testid="dashboard-recent-history"
          >
            <div className="sv-row-between sv-row-wrap sv-gap-md">
              <Typography as="h2" variant="title-lg" tone="default">
                Recent projects
              </Typography>
              {board ? (
                <div className="sv-cluster sv-gap-xs">
                  <SkeuoBadge variant="neutral" size="sm">
                    Ready: {board.counts.ready}
                  </SkeuoBadge>
                  <SkeuoBadge variant="info" size="sm">
                    Approved: {board.counts.approved}
                  </SkeuoBadge>
                  <SkeuoBadge variant="warning" size="sm">
                    Scheduled: {board.counts.scheduled}
                  </SkeuoBadge>
                  <SkeuoBadge variant="lime" size="sm">
                    Published: {board.counts.published}
                  </SkeuoBadge>
                </div>
              ) : null}
            </div>

              <div className="sv-stack-sm">
                {projects.slice(0, 5).map((proj) => {
                  const expired = proj.isExpired || proj.status === "expired";
                  return (
                    <RecessedWell
                      key={proj.id}
                      className="sv-well-pad"
                      data-testid={`dashboard-recent-project-${proj.id}`}
                    >
                      <div className="sv-row-between sv-row-wrap sv-gap-md">
                        <div className="sv-stack-xs sv-min-0">
                          <div className="sv-cluster sv-gap-sm sv-min-0">
                            <Typography variant="title-md" tone="default">
                              {proj.title}
                            </Typography>
                            {expired ? (
                              <SkeuoBadge
                                variant="danger"
                                size="sm"
                                data-testid={`project-expired-badge-${proj.id}`}
                              >
                                <StatusLed size={7} tone="danger" />
                                <span>
                                  {proj.isTrial
                                    ? "Expired (24h trial ended)"
                                    : "Expired"}
                                </span>
                              </SkeuoBadge>
                            ) : null}
                            <ProjectRetentionBadges project={proj} />
                          </div>
                          <Typography variant="label-sm" tone="muted">
                            Status: {proj.status}
                          </Typography>
                        </div>

                        <div className="sv-cluster sv-gap-sm">
                          <SkeuoButton
                            to={
                              proj.status === "configuring" && !expired
                                ? `/app/configure?projectId=${proj.id}`
                                : `/app/projects/${proj.id}`
                            }
                            variant="tab"
                            size="sm"
                          >
                            {expired
                              ? "View expired project"
                              : proj.status === "configuring"
                                ? "Resume Configure"
                                : "Open project"}
                          </SkeuoButton>
                          <SkeuoButton
                            variant="danger"
                            size="sm"
                            data-testid={`dashboard-delete-project-${proj.id}`}
                            onClick={() =>
                              setDeleteTarget({
                                kind: "project",
                                id: proj.id,
                                title: proj.title
                              })
                            }
                          >
                            <Icon name="delete" size={14} />
                            <span>Delete</span>
                          </SkeuoButton>
                        </div>
                      </div>
                    </RecessedWell>
                  );
                })}
              </div>
          </HardwareChassis> : null}

          <section className="sv-dashboard-samples" id="dashboard-samples" aria-labelledby="dashboard-samples-title">
            <h2 id="dashboard-samples-title">Sample clips</h2>
            <p>Preview an example result. No upload or processing minutes needed.</p>
            <div className="sv-dashboard-sample-grid">
              {LANDING_DEMO_SAMPLES.map((sample) => {
                const moment = sample.moments[0];
                if (!moment) return null;
                return (
                  <details key={sample.id}>
                    <summary>
                      <span>{sample.formatLabel}</span>
                      <strong>{moment.title}</strong>
                      <small>{moment.predictedLengthLabel} · {moment.clipPreview.aspectRatio}</small>
                    </summary>
                    <div className="sv-dashboard-sample-caption">
                      <p>{moment.whyThisClipWorks}</p>
                      <blockquote>{moment.clipPreview.cues[0]?.text}</blockquote>
                    </div>
                  </details>
                );
              })}
            </div>
          </section>

          <HardwareChassis
            as="section"
            className="sv-card-pad sv-stack-md sv-dashboard-panel"
            data-testid="default-workspace-summary"
          >
            <div className="sv-row-between-wrap">
              <Typography as="h2" variant="title-lg" tone="default">
                Workspace Defaults — {ws.name}
              </Typography>
              {ws.isDefault ? (
                <SkeuoBadge variant="lime" size="sm">
                  Default workspace
                </SkeuoBadge>
              ) : null}
            </div>

            <div className="sv-grid-auto">
              {[
                {
                  label: "Clip Type",
                  value: CLIP_TYPE_LABELS[ws.defaultClipType],
                  lime: false,
                  tabular: false
                },
                {
                  label: "Aspect Ratio",
                  value: ws.aspectRatio,
                  lime: false,
                  tabular: true
                },
                {
                  label: "Auto Hook",
                  value: ws.autoHook ? "On" : "Off",
                  lime: ws.autoHook,
                  tabular: false
                },
                {
                  label: "Smart Reframing",
                  value: ws.smartReframing ? "On" : "Off",
                  lime: ws.smartReframing,
                  tabular: false
                },
                {
                  label: "AI Music",
                  value: ws.aiMusic ? "On" : "Off",
                  lime: ws.aiMusic,
                  tabular: false
                },
                {
                  label: "Background / Split-Screen",
                  value: ws.splitScreenEnabled ? "On" : "Off",
                  lime: ws.splitScreenEnabled,
                  tabular: false
                }
              ].map((item) => (
                <RecessedWell key={item.label} className="sv-well-pad sv-stack-xs">
                  <Typography variant="label-sm" tone="muted">
                    {item.label}
                  </Typography>
                  <Typography
                    variant="title-md"
                    tone={item.lime ? "lime" : "default"}
                    tabularNums={item.tabular}
                  >
                    {item.value}
                  </Typography>
                </RecessedWell>
              ))}
            </div>
          </HardwareChassis>
        </div>
      </div>

      <DeleteConfirmationModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={({ target, preservedPublishedPostsCount }) => {
          setDeleteTarget(null);
          if (target.kind === "project") {
            setProjects((prev) => prev.filter((proj) => proj.id !== target.id));
          }
          setActionNotice(
            preservedPublishedPostsCount > 0
              ? `Deleted project "${target.title}" from Virality. ${preservedPublishedPostsCount} already-published social post(s) remain untouched.`
              : `Deleted project "${target.title}" from Virality.`
          );
          void loadDashboard();
        }}
      />
    </>
  );
}
