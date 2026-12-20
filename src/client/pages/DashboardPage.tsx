import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { PLANS } from "../../shared/plans.js";
import { formatRetentionRemaining } from "../../shared/retention.js";
import {
  CLIP_TYPE_LABELS,
  type AnalysisJobDto,
  type BoardResponseDto,
  type ProjectDto
} from "../../shared/types.js";
import { extractYouTubeVideoId } from "../../shared/youtube.js";
import { Badge, Button, Card, Input } from "../components/shadcn/primitives.js";
import { DashboardSampleClips } from "../components/DashboardSampleClips.js";
import { AutoGenerateProposalBanner } from "../components/AutoGenerateProposalBanner.js";
import {
  DeleteConfirmationModal,
  type DeleteTarget
} from "../components/DeleteConfirmationModal.js";
import {
  Banner,
  Icon,
  ProgressBar,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography,
  YouTubeBadgeIcon
} from "../components/ui/index.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { MEDIA_UNAVAILABLE_MESSAGE, YOUTUBE_CLIPPING_UNAVAILABLE_MESSAGE } from "../../shared/media-availability.js";
import { useMediaAvailability } from "../lib/media-availability.js";
import { savePendingSource, toPendingSourceFromPreview } from "../lib/pending-source.js";
import { Link, navigate } from "../lib/router.js";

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

type DashboardRead = {
  board: BoardResponseDto | null;
  projects: ProjectDto[];
  jobs: AnalysisJobDto[];
  loading: boolean;
  projectsUnavailable: boolean;
  jobsUnavailable: boolean;
};

const emptyDashboard: DashboardRead = {
  board: null,
  projects: [],
  jobs: [],
  loading: true,
  projectsUnavailable: false,
  jobsUnavailable: false
};

export function DashboardPage({ remainingMinutes }: { remainingMinutes: number }) {
  const { session, refreshSession } = useAuth();
  const [dashboard, setDashboard] = useState(emptyDashboard);
  const { board, projects, jobs, loading, projectsUnavailable, jobsUnavailable } = dashboard;
  const dashboardRequest = useRef(0);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const { mediaUnavailable, youtubeUnavailable } = useMediaAvailability(true);
  const [intakeUrl, setIntakeUrl] = useState("");
  const [intakeLoading, setIntakeLoading] = useState(false);
  const [intakeError, setIntakeError] = useState<string | null>(null);
  const [intakeUploadFallback, setIntakeUploadFallback] = useState(false);
  const intakeInFlight = useRef(false);

  useEffect(() => () => {
    intakeInFlight.current = false;
  }, []);

  const ws = session?.activeWorkspace;
  const workspaceId = ws?.id;

  const loadDashboard = useCallback(async () => {
    if (!workspaceId) return;
    const request = ++dashboardRequest.current;
    setDashboard((previous) => ({ ...previous, loading: true }));
    try {
      const board = await api.getBoard({ workspaceId });
      if (dashboardRequest.current !== request) return;
      setDashboard({
        board,
        projects: board.recentProjects,
        jobs: board.activeJobs,
        loading: false,
        projectsUnavailable: false,
        jobsUnavailable: false
      });
    } catch {
      if (dashboardRequest.current !== request) return;
      const [projects, jobs] = await Promise.allSettled([
        api.listProjects(workspaceId),
        api.listJobs(workspaceId)
      ]);
      if (dashboardRequest.current !== request) return;
      setDashboard((previous) => ({
        board: null,
        projects: projects.status === "fulfilled" ? projects.value.projects : previous.projects,
        jobs: jobs.status === "fulfilled" ? jobs.value.jobs : previous.jobs,
        loading: false,
        projectsUnavailable: projects.status === "rejected",
        jobsUnavailable: jobs.status === "rejected"
      }));
    }
  }, [workspaceId]);

  useEffect(() => {
    void loadDashboard();
    return () => { dashboardRequest.current += 1; };
  }, [loadDashboard]);

  if (!session || !ws) {
    return null;
  }

  const handleIntakeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (youtubeUnavailable || intakeInFlight.current) return;
    const trimmed = intakeUrl.trim();
    if (!extractYouTubeVideoId(trimmed)) {
      setIntakeError("Paste a valid YouTube video link to continue.");
      return;
    }

    intakeInFlight.current = true;
    setIntakeLoading(true);
    setIntakeError(null);
    setIntakeUploadFallback(false);
    try {
      // Only inspect metadata at Home. Configure owns the single analysis action.
      const preview = await api.inspectYoutubeMetadata(trimmed);
      if (!intakeInFlight.current) return;
      savePendingSource(toPendingSourceFromPreview(preview));
      await refreshSession();
      if (intakeInFlight.current) navigate("/dashboard/configure");
    } catch (err: unknown) {
      if (!intakeInFlight.current) return;
      if (err instanceof ApiClientError) {
        setIntakeError(err.message);
        const details = err.details as { manualUploadFallback?: boolean; fallbackAction?: string } | undefined;
        setIntakeUploadFallback(Boolean(details?.manualUploadFallback || details?.fallbackAction === "manual_upload"));
      } else {
        setIntakeError("Couldn’t load this video. Please try again.");
      }
    } finally {
      if (intakeInFlight.current) {
        intakeInFlight.current = false;
        setIntakeLoading(false);
      }
    }
  };

  const unavailableReads = projectsUnavailable && jobsUnavailable
    ? "recent projects or the processing queue"
    : projectsUnavailable ? "recent projects" : "the processing queue";
  const activeQueueJobs = jobs.filter((j) => j.status !== "completed" && j.status !== "failed");
  const needingApprovalProjects = board?.projectsNeedingApproval ??
    projects.filter((p) => !p.isExpired && p.status === "needs_review");
  const pendingApprovalClipCount =
    (board?.counts.ready ?? 0) + (board?.counts.needsReview ?? 0);

  const name = session.actor.name?.trim();
  const firstName = name && name !== "Account Owner" ? name.split(/\s+/)[0] : undefined;

  return (
    <>
      <div className="sv-stack-lg sv-dashboard-home">
        <div className="sv-dashboard-entry">
          <header className="sv-dashboard-greeting">
            <div>
              <p className="sv-dashboard-kicker">CLIP STUDIO</p>
              <h1>{firstName ? `Hey, ${firstName}` : "Your dashboard"}</h1>
            </div>
            <Badge className="sv-dashboard-minutes" title={`${PLANS[session.user.plan].name}: remaining processing minutes`}>
              <span className="sv-dashboard-plan-label">{PLANS[session.user.plan].name}</span>
              <Icon name="schedule" size={15} />
              <span className="sv-tabular" data-testid="header-minutes-badge">{remainingMinutes.toLocaleString()} min</span>
            </Badge>
          </header>

          <Card as="section" className="sv-dashboard-intake" data-testid="dashboard-intake-panel" aria-labelledby="dashboard-intake-title">
            <div className="sv-dashboard-intake-copy">
              <h2 id="dashboard-intake-title">Start with a podcast or stream recording</h2>
              <p role={youtubeUnavailable ? "status" : undefined}>
                {mediaUnavailable ? MEDIA_UNAVAILABLE_MESSAGE : youtubeUnavailable
                  ? YOUTUBE_CLIPPING_UNAVAILABLE_MESSAGE
                  : "Paste an authorized video link or upload your recording to frame speakers and generate vertical shorts."}
              </p>
            </div>

            <div className="sv-input-wrap">
              <form noValidate aria-busy={intakeLoading} className="sv-dashboard-intake-form"
                onSubmit={(event) => void handleIntakeSubmit(event)}>
                <YouTubeBadgeIcon width={24} height={17} />
                <label className="sr-only" htmlFor="dashboard-youtube-url">Paste a YouTube link to analyze</label>
                <Input className="sv-dashboard-input" id="dashboard-youtube-url" type="url" placeholder="Paste a YouTube link..."
                  value={intakeUrl} disabled={youtubeUnavailable} aria-invalid={Boolean(intakeError)}
                  aria-describedby={intakeError ? "dashboard-intake-error" : undefined}
                  onChange={(event) => {
                    setIntakeUrl(event.target.value);
                    setIntakeError(null);
                    setIntakeUploadFallback(false);
                  }} />
                <Button className="sv-dashboard-button" type="submit" disabled={intakeLoading || youtubeUnavailable}>
                  {intakeLoading ? "Checking link…" : "Continue"}
                  <Icon name="chevron_right" size={18} />
                </Button>
              </form>
              <div className="sv-dashboard-intake-options">
                {mediaUnavailable ? null : <Link to="/dashboard/configure">Upload a file</Link>}
                <Link to="/dashboard/configure" aria-label="Add video & configure">Open Configure</Link>
                <a href="#dashboard-samples">See an example</a>
              </div>
              {intakeError ? (
                <Banner tone="danger" role="alert"
                  actions={intakeUploadFallback ? (
                    <SkeuoButton to="/dashboard/configure" variant="tab" size="sm">Upload file instead</SkeuoButton>
                  ) : undefined}
                >
                  <span id="dashboard-intake-error">{intakeError}</span>
                </Banner>
              ) : null}
            </div>
            <p className="sv-dashboard-defaults-note">
              {CLIP_TYPE_LABELS[ws.defaultClipType]} · {ws.aspectRatio} defaults · No minutes used until Get Clips.
            </p>
          </Card>
        </div>

        {session.pendingSource && !youtubeUnavailable ? (
          <Banner
            tone="lime"
            testId="dashboard-pending-source"
            title="Pending video ready to configure"
            actions={
              <SkeuoButton to="/dashboard/configure" variant="lime" size="sm">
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
          {activeQueueJobs.length ? <Card as="section"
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
                          to={`/dashboard/jobs/${job.id}`}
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
          </Card> : null}

          {needingApprovalProjects.length ? <Card as="section"
            className="sv-card-pad sv-stack-md sv-dashboard-panel"
            data-testid="dashboard-projects-section"
          >
            <div className="sv-row-between-wrap">
              <Typography as="h2" variant="title-lg" tone="default">
                Needs Approval
              </Typography>
              <SkeuoButton to="/dashboard/board" variant="tab" size="sm">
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
                          to={`/dashboard/projects/${proj.id}`}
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
          </Card> : null}
        </div>
        ) : null}

        {/* Secondary Section: Recent History, Board Summary & Workspace Defaults */}
        <div className="sv-stack-lg" data-testid="dashboard-secondary-section">
          <Card as="section"
            className="sv-card-pad sv-stack-md sv-dashboard-panel"
            data-testid="dashboard-recent-history"
            aria-labelledby="dashboard-history-title"
            aria-busy={loading}
          >
            <div className="sv-row-between sv-row-wrap sv-gap-md">
              <h2 id="dashboard-history-title">
                <Typography variant="title-lg" tone="default">Recent projects</Typography>
              </h2>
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

            {projectsUnavailable || jobsUnavailable ? (
              <Banner
                tone="danger"
                role="alert"
                actions={(
                  <SkeuoButton variant="tab" size="sm" disabled={loading} onClick={() => void loadDashboard()}>
                    Retry
                  </SkeuoButton>
                )}
              >
                <p>Couldn’t load {unavailableReads}.</p>
                {projectsUnavailable && projects.length > 0 ? <p>Showing the last loaded projects.</p> : null}
                {jobsUnavailable && activeQueueJobs.length > 0 ? <p>The processing queue shows its last loaded status.</p> : null}
              </Banner>
            ) : null}
            {loading && projects.length === 0 ? (
              <p role="status"><Typography variant="body-md" tone="muted">Loading recent projects…</Typography></p>
            ) : !projectsUnavailable && projects.length === 0 ? (
              <Typography as="p" variant="body-md" tone="muted">No projects yet in this workspace.</Typography>
            ) : null}
            {projects.length > 0 ? (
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
                                ? `/dashboard/configure?projectId=${proj.id}`
                                : `/dashboard/projects/${proj.id}`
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
            ) : null}
          </Card>

          <DashboardSampleClips />

          <Card as="section"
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
          </Card>
        </div>
      </div>

      <DeleteConfirmationModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={({ target, preservedPublishedPostsCount }) => {
          setDeleteTarget(null);
          if (target.kind === "project") {
            setDashboard((previous) => ({
              ...previous,
              board: null,
              projects: previous.projects.filter((project) => project.id !== target.id)
            }));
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
