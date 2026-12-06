import { useCallback, useEffect, useState } from "react";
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
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link } from "../lib/router.js";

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
      <span
        className={`badge ${project.isExpired ? "badge-warn" : ""}`}
        data-testid={`project-trial-retention-${project.id}`}
      >
        Trial: {label}
      </span>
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
        <span
          className={`badge ${project.isSourceExpired ? "badge-warn" : ""}`}
          data-testid={`project-source-retention-${project.id}`}
        >
          Source: {sourceLabel}
        </span>
      ) : null}
      {clipLabel ? (
        <span
          className={`badge ${project.isClipExpired ? "badge-warn" : ""}`}
          data-testid={`project-clip-retention-${project.id}`}
        >
          Clips: {clipLabel}
        </span>
      ) : null}
    </>
  );
}

export function DashboardPage() {
  const { session } = useAuth();
  const [board, setBoard] = useState<BoardResponseDto | null>(null);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [jobs, setJobs] = useState<AnalysisJobDto[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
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
      <div className="stack-lg">
        <div className="row-between">
          <div className="stack-sm">
            <h1 style={{ margin: 0, fontSize: "1.875rem" }}>Operations Dashboard</h1>
            <p className="muted" style={{ margin: 0 }}>
              Active workspace: <strong>{ws.name}</strong>
              {ws.creatorName ? ` (${ws.creatorName})` : ""}
            </p>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <Link
              to="/app/board"
              className="btn"
              data-testid="dashboard-board-link"
            >
              Approval Board
              {pendingApprovalClipCount > 0 ? ` (${pendingApprovalClipCount})` : ""}
            </Link>
            <Link to="/app/configure" className="btn btn-primary">
              Add video &amp; configure
            </Link>
          </div>
        </div>

        {session.pendingSource ? (
          <div className="pending-source-banner" data-testid="dashboard-pending-source">
            <strong>Pending video ready to configure</strong>
            <span className="pending-source-url">{session.pendingSource.url}</span>
            <Link
              to="/app/configure"
              className="btn btn-primary btn-sm"
              style={{ alignSelf: "flex-start", marginTop: "8px" }}
            >
              Resume in Configure
            </Link>
          </div>
        ) : null}

        <AutoGenerateProposalBanner
          workspace={board?.workspace ?? ws}
          onUpdated={() => void loadDashboard()}
        />

        {actionNotice ? (
          <div
            className="card-subtle"
            data-testid="dashboard-action-notice"
            style={{ borderColor: "rgba(197, 250, 82, 0.4)" }}
          >
            <span style={{ fontSize: "0.875rem", color: "var(--lime)" }}>
              {actionNotice}
            </span>
          </div>
        ) : null}

        {/* Primary Operational Work: Processing Queue + Projects/Clips Needing Approval */}
        <div className="grid-2">
          <section className="card stack-sm" data-testid="dashboard-processing-queue">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>Processing Queue</h2>
              <Link
                to="/app/workspaces"
                className="btn btn-sm"
                data-testid="dashboard-workspaces-link"
              >
                Prepare workspaces
              </Link>
            </div>
            {prioritizedJobs.length > 0 ? (
              <div className="stack-sm">
                {prioritizedJobs.slice(0, 5).map((job) => (
                  <div key={job.id} className="row-between card-subtle">
                    <div className="stack-sm" style={{ gap: "2px" }}>
                      <strong>{job.friendlyStage}</strong>
                      <span className="muted" style={{ fontSize: "0.8125rem" }}>
                        {job.progressPct}% · {job.queueTier.toUpperCase()}
                        {job.status === "queued" ? ` · #${job.queuePosition} in queue` : ""}
                      </span>
                    </div>
                    <Link
                      to={
                        job.status === "completed"
                          ? `/app/projects/${job.projectId}`
                          : `/app/jobs/${job.id}`
                      }
                      className="btn btn-sm btn-primary"
                    >
                      {job.status === "completed" ? "View clips" : "View progress"}
                    </Link>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                {session.trial.isExpired
                  ? "Your 24-hour free trial has expired. You can still inspect past projects and create client workspaces before upgrading."
                  : `No active jobs in ${ws.name}. Add a YouTube link or upload a source video to start discovering strong moments.`}
              </p>
            )}
          </section>

          <section className="card stack-sm" data-testid="dashboard-projects-section">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>Needs Approval</h2>
              <Link to="/app/board" className="btn btn-sm">
                Open board
              </Link>
            </div>
            {needingApprovalProjects.length > 0 ? (
              <div className="stack-sm">
                {needingApprovalProjects.map((proj) => {
                  const expired = proj.isExpired || proj.status === "expired";
                  return (
                    <div
                      key={proj.id}
                      className="row-between card-subtle"
                      data-testid={`dashboard-project-${proj.id}`}
                    >
                      <div className="stack-sm" style={{ gap: "4px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                          <strong>{proj.title}</strong>
                          {expired ? (
                            <span
                              className="badge badge-warn"
                              data-testid={`project-expired-badge-${proj.id}`}
                            >
                              {proj.isTrial ? "Expired (24h trial ended)" : "Expired"}
                            </span>
                          ) : (
                            <span className="badge badge-lime">Needs review</span>
                          )}
                          <ProjectRetentionBadges project={proj} />
                        </div>
                        <span className="muted" style={{ fontSize: "0.8125rem" }}>
                          Status: {proj.status}
                        </span>
                      </div>
                      <Link
                        to={`/app/projects/${proj.id}`}
                        className={`btn btn-sm ${expired ? "" : "btn-primary"}`}
                      >
                        {expired ? "View expired project" : "Review & approve"}
                      </Link>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                Rendered clips awaiting approval will appear here and on the Approval Board.
              </p>
            )}
          </section>
        </div>

        {/* Secondary Section: Recent History, Board Summary & Workspace Defaults */}
        <div className="stack-md" data-testid="dashboard-secondary-section">
          <section className="card stack-sm" data-testid="dashboard-recent-history">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>
                Recent Projects &amp; Publishing Summary
              </h2>
              {board ? (
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                  <span className="badge">Ready: {board.counts.ready}</span>
                  <span className="badge">Approved: {board.counts.approved}</span>
                  <span className="badge">Scheduled: {board.counts.scheduled}</span>
                  <span className="badge badge-lime">Published: {board.counts.published}</span>
                </div>
              ) : null}
            </div>
            {projects.length > 0 ? (
              <div className="stack-sm">
                {projects.slice(0, 5).map((proj) => {
                  const expired = proj.isExpired || proj.status === "expired";
                  return (
                    <div
                      key={proj.id}
                      className="row-between card-subtle"
                      data-testid={`dashboard-recent-project-${proj.id}`}
                    >
                      <div className="stack-sm" style={{ gap: "2px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                          <strong>{proj.title}</strong>
                          {expired ? (
                            <span
                              className="badge badge-warn"
                              data-testid={`project-expired-badge-${proj.id}`}
                            >
                              {proj.isTrial ? "Expired (24h trial ended)" : "Expired"}
                            </span>
                          ) : null}
                          <ProjectRetentionBadges project={proj} />
                        </div>
                        <span className="muted" style={{ fontSize: "0.8125rem" }}>
                          Status: {proj.status}
                        </span>
                      </div>
                      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                        <Link
                          to={
                            proj.status === "configuring" && !expired
                              ? `/app/configure?projectId=${proj.id}`
                              : `/app/projects/${proj.id}`
                          }
                          className="btn btn-sm"
                        >
                          {expired
                            ? "View expired project"
                            : proj.status === "configuring"
                            ? "Resume Configure"
                            : "Open project"}
                        </Link>
                        <button
                          type="button"
                          className="btn btn-sm"
                          data-testid={`dashboard-delete-project-${proj.id}`}
                          onClick={() =>
                            setDeleteTarget({
                              kind: "project",
                              id: proj.id,
                              title: proj.title
                            })
                          }
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                Recent projects and publishing activity for {ws.name} will appear here.
              </p>
            )}
          </section>

          <section className="card" data-testid="default-workspace-summary">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: "1.125rem" }}>
                Workspace Defaults — {ws.name}
              </h2>
              {ws.isDefault ? <span className="badge badge-lime">Default workspace</span> : null}
            </div>

            <div className="kv-list">
              <div className="kv-item">
                <span className="kv-label">Clip Type</span>
                <span className="kv-value">{CLIP_TYPE_LABELS[ws.defaultClipType]}</span>
              </div>
              <div className="kv-item">
                <span className="kv-label">Aspect Ratio</span>
                <span className="kv-value">{ws.aspectRatio}</span>
              </div>
              <div className="kv-item">
                <span className="kv-label">Auto Hook</span>
                <span className="kv-value">{ws.autoHook ? "On" : "Off"}</span>
              </div>
              <div className="kv-item">
                <span className="kv-label">Smart Reframing</span>
                <span className="kv-value">{ws.smartReframing ? "On" : "Off"}</span>
              </div>
              <div className="kv-item">
                <span className="kv-label">AI Music</span>
                <span className="kv-value">{ws.aiMusic ? "On" : "Off"}</span>
              </div>
              <div className="kv-item">
                <span className="kv-label">Background / Split-Screen</span>
                <span className="kv-value">{ws.splitScreenEnabled ? "On" : "Off"}</span>
              </div>
            </div>
          </section>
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
