import { useCallback, useEffect, useState, type FormEvent } from "react";
import { formatRetentionRemaining } from "../../shared/retention.js";
import {
  CLIP_TYPE_LABELS,
  type AnalysisJobDto,
  type BoardResponseDto,
  type ProjectDto
} from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { AutoGenerateProposalBanner } from "../components/AutoGenerateProposalBanner.js";
import {
  DeleteConfirmationModal,
  type DeleteTarget
} from "../components/DeleteConfirmationModal.js";
import { PageHeader } from "../components/layout/index.js";
import {
  Banner,
  EmptyState,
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

export function DashboardPage() {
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

  const handleIntakeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = intakeUrl.trim();
    if (!trimmed) {
      navigate("/app/configure");
      return;
    }
    setIntakeLoading(true);
    setIntakeError(null);
    setIntakeUploadFallback(false);
    try {
      const resolved = await api.inspectYoutubeMetadata(trimmed);
      savePendingSource(toPendingSourceFromPreview(resolved));
      await refreshSession();
      navigate("/app/configure");
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setIntakeError(err.message);
        const details = err.details as { manualUploadFallback?: boolean } | undefined;
        setIntakeUploadFallback(Boolean(details?.manualUploadFallback));
      } else {
        setIntakeError("Could not inspect YouTube link. Please try again.");
      }
    } finally {
      setIntakeLoading(false);
    }
  };

  const activeQueueJobs = jobs.filter(
    (j) => j.status !== "completed" && j.status !== "failed"
  );
  const prioritizedJobs = activeQueueJobs.length > 0 ? activeQueueJobs : jobs.slice(0, 5);
  const needingApprovalProjects =
    board?.projectsNeedingApproval ??
    projects.filter((p) => !p.isExpired && p.status === "needs_review");
  const pendingApprovalClipCount =
    (board?.counts.ready ?? 0) + (board?.counts.needsReview ?? 0);

  return (
    <AppShell>
      <div className="sv-stack-lg">
        <PageHeader
          eyebrow="Studio Control Surface"
          title="Operations Dashboard"
          description={
            <>
              Active workspace: <strong>{ws.name}</strong>
              {ws.creatorName ? ` (${ws.creatorName})` : ""}
            </>
          }
          actions={
            <>
              <SkeuoButton
                to="/app/board"
                variant="tab"
                size="md"
                data-testid="dashboard-board-link"
              >
                Approval Board
                {pendingApprovalClipCount > 0 ? ` (${pendingApprovalClipCount})` : ""}
              </SkeuoButton>
              <SkeuoButton to="/app/configure" variant="lime" size="md">
                Add video &amp; configure
              </SkeuoButton>
            </>
          }
        />

        {/* Studio Intake Bar */}
        <HardwareChassis
          as="section"
          showScrews
          screwSize="sm"
          className="sv-card-pad sv-stack-sm"
          data-testid="dashboard-intake-panel"
        >
          <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "10px" }}>
            <div className="sv-cluster" style={{ gap: "8px" }}>
              <StatusLed size={8} tone="lime" />
              <Typography variant="label-md" tone="lime">
                NEW VIDEO INTAKE
              </Typography>
            </div>
            <SkeuoBadge variant="well" size="sm">
              {CLIP_TYPE_LABELS[ws.defaultClipType]} · {ws.aspectRatio}
            </SkeuoBadge>
          </div>

          <RecessedInputBar
            leadingIcon={<YouTubeBadgeIcon width={26} height={18} />}
            inputProps={{
              id: "dashboard-youtube-url",
              type: "url",
              "aria-label": "Paste a YouTube link to analyze",
              placeholder: "Paste a YouTube link...",
              value: intakeUrl,
              onChange: (event) => {
                setIntakeUrl(event.target.value);
                if (intakeError) {
                  setIntakeError(null);
                }
              }
            }}
            submitLabel="Configure clips"
            submitLoadingLabel="Inspecting..."
            loading={intakeLoading}
            onSubmit={(event) => void handleIntakeSubmit(event)}
            belowHint={
              <Link to="/app/configure" className="sv-upload-fallback-link">
                Or upload a video file manually in Configure
              </Link>
            }
            feedback={
              intakeError ? (
                <div style={{ marginTop: "12px" }}>
                  <Banner
                    tone="danger"
                    role="alert"
                    actions={
                      intakeUploadFallback ? (
                        <SkeuoButton to="/app/configure" variant="tab" size="sm">
                          Upload file instead
                        </SkeuoButton>
                      ) : undefined
                    }
                  >
                    {intakeError}
                  </Banner>
                </div>
              ) : null
            }
          />
        </HardwareChassis>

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
              style={{ wordBreak: "break-all" }}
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
        <div className="sv-grid-2">
          <HardwareChassis
            as="section"
            showScrews
            screwSize="sm"
            className="sv-card-pad sv-stack-md"
            data-testid="dashboard-processing-queue"
          >
            <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "10px" }}>
              <Typography as="h2" variant="title-lg" tone="default">
                Processing Queue
              </Typography>
              <SkeuoButton
                to="/app/workspaces"
                variant="tab"
                size="sm"
                data-testid="dashboard-workspaces-link"
              >
                Prepare workspaces
              </SkeuoButton>
            </div>
            {prioritizedJobs.length > 0 ? (
              <div className="sv-stack-sm">
                {prioritizedJobs.slice(0, 5).map((job) => {
                  const isActive =
                    job.status !== "completed" && job.status !== "failed";
                  const ledTone =
                    job.status === "failed"
                      ? "danger"
                      : job.status === "completed"
                        ? "success"
                        : "lime";
                  return (
                    <RecessedWell key={job.id} className="sv-well-pad sv-stack-sm">
                      <div
                        className="sv-row-between"
                        style={{ flexWrap: "wrap", gap: "10px" }}
                      >
                        <div className="sv-cluster" style={{ gap: "8px", minWidth: 0 }}>
                          <StatusLed size={8} tone={ledTone} pulse={isActive} />
                          <Typography variant="title-md" tone="default">
                            {job.friendlyStage}
                          </Typography>
                        </div>
                        <SkeuoButton
                          to={
                            job.status === "completed"
                              ? `/app/projects/${job.projectId}`
                              : `/app/jobs/${job.id}`
                          }
                          variant="lime"
                          size="sm"
                        >
                          {job.status === "completed" ? "View clips" : "View progress"}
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
            ) : (
              <EmptyState
                compact
                icon="movie"
                title={
                  session.trial.isExpired
                    ? "24-hour free trial expired"
                    : `No active jobs in ${ws.name}`
                }
                description={
                  session.trial.isExpired
                    ? "Your 24-hour free trial has expired. You can still inspect past projects and create client workspaces before upgrading."
                    : `No active jobs in ${ws.name}. Add a YouTube link or upload a source video to start discovering strong moments.`
                }
              />
            )}
          </HardwareChassis>

          <HardwareChassis
            as="section"
            showScrews
            screwSize="sm"
            className="sv-card-pad sv-stack-md"
            data-testid="dashboard-projects-section"
          >
            <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "10px" }}>
              <Typography as="h2" variant="title-lg" tone="default">
                Needs Approval
              </Typography>
              <SkeuoButton to="/app/board" variant="tab" size="sm">
                Open board
              </SkeuoButton>
            </div>
            {needingApprovalProjects.length > 0 ? (
              <div className="sv-stack-sm">
                {needingApprovalProjects.map((proj) => {
                  const expired = proj.isExpired || proj.status === "expired";
                  return (
                    <RecessedWell
                      key={proj.id}
                      className="sv-well-pad"
                      data-testid={`dashboard-project-${proj.id}`}
                    >
                      <div
                        className="sv-row-between"
                        style={{ flexWrap: "wrap", gap: "12px" }}
                      >
                        <div className="sv-stack-xs" style={{ minWidth: 0 }}>
                          <div className="sv-cluster" style={{ gap: "8px" }}>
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
            ) : (
              <EmptyState
                compact
                icon="check_circle"
                title="All caught up"
                description="Rendered clips awaiting approval will appear here and on the Approval Board."
              />
            )}
          </HardwareChassis>
        </div>

        {/* Secondary Section: Recent History, Board Summary & Workspace Defaults */}
        <div className="sv-stack-lg" data-testid="dashboard-secondary-section">
          <HardwareChassis
            as="section"
            showScrews
            screwSize="sm"
            className="sv-card-pad sv-stack-md"
            data-testid="dashboard-recent-history"
          >
            <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "12px" }}>
              <Typography as="h2" variant="title-lg" tone="default">
                Recent Projects &amp; Publishing Summary
              </Typography>
              {board ? (
                <div className="sv-cluster" style={{ gap: "6px" }}>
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
                      <div
                        className="sv-row-between"
                        style={{ flexWrap: "wrap", gap: "12px" }}
                      >
                        <div className="sv-stack-xs" style={{ minWidth: 0 }}>
                          <div className="sv-cluster" style={{ gap: "8px" }}>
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

                        <div className="sv-cluster" style={{ gap: "8px" }}>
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
            ) : (
              <EmptyState
                compact
                icon="movie"
                title="No projects yet"
                description={`Recent projects and publishing activity for ${ws.name} will appear here.`}
              />
            )}
          </HardwareChassis>

          <HardwareChassis
            as="section"
            className="sv-card-pad sv-stack-md"
            data-testid="default-workspace-summary"
          >
            <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "10px" }}>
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
          setActionNotice(
            preservedPublishedPostsCount > 0
              ? `Deleted project "${target.title}" from Virality. ${preservedPublishedPostsCount} already-published social post(s) remain untouched.`
              : `Deleted project "${target.title}" from Virality.`
          );
          void loadDashboard();
        }}
      />
    </AppShell>
  );
}
