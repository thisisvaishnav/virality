import { useEffect, useState } from "react";
import {
  CLIP_TYPE_LABELS,
  type AnalysisJobDto,
  type ProjectDto
} from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link } from "../lib/router.js";

export function DashboardPage() {
  const { session } = useAuth();
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [jobs, setJobs] = useState<AnalysisJobDto[]>([]);
  const ws = session?.activeWorkspace;

  useEffect(() => {
    if (!ws) {
      return;
    }
    void api
      .listProjects(ws.id)
      .then((res) => setProjects(res.projects))
      .catch(() => {
        // Non-fatal dashboard project list failure
      });
    void api
      .listJobs(ws.id)
      .then((res) => setJobs(res.jobs))
      .catch(() => {
        // Non-fatal dashboard job list failure
      });
  }, [ws?.id]);

  if (!session || !ws) {
    return null;
  }

  return (
    <AppShell>
      <div className="stack-lg">
        <div className="row-between">
          <div className="stack-sm">
            <h1 style={{ margin: 0, fontSize: "1.875rem" }}>Operations Dashboard</h1>
            <p className="muted" style={{ margin: 0 }}>
              Active workspace: <strong>{ws.name}</strong>
            </p>
          </div>
          <Link to="/app/configure" className="btn btn-primary">
            Add video &amp; configure
          </Link>
        </div>

        {session.pendingSource ? (
          <div className="pending-source-banner" data-testid="dashboard-pending-source">
            <strong>Pending video ready to configure</strong>
            <span className="pending-source-url">{session.pendingSource.url}</span>
            <Link to="/app/configure" className="btn btn-primary btn-sm" style={{ alignSelf: "flex-start", marginTop: "8px" }}>
              Resume in Configure
            </Link>
          </div>
        ) : null}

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

        <div className="grid-2">
          <section className="card stack-sm" data-testid="dashboard-processing-queue">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>Processing Queue</h2>
              <Link to="/app/workspaces" className="btn btn-sm" data-testid="dashboard-workspaces-link">
                Prepare workspaces
              </Link>
            </div>
            {jobs.length > 0 ? (
              <div className="stack-sm">
                {jobs.slice(0, 5).map((job) => (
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
            <h2 style={{ margin: "0 0 8px", fontSize: "1.0625rem" }}>Needs Approval</h2>
            {projects.length > 0 ? (
              <div className="stack-sm">
                {projects.map((proj) => {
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
                              Expired (24h trial ended)
                            </span>
                          ) : null}
                        </div>
                        <span className="muted" style={{ fontSize: "0.8125rem" }}>
                          Status: {proj.status}
                        </span>
                      </div>
                      <Link
                        to={
                          proj.status === "configuring" && !expired
                            ? `/app/configure?projectId=${proj.id}`
                            : `/app/projects/${proj.id}`
                        }
                        className={`btn btn-sm ${expired ? "" : "btn-primary"}`}
                      >
                        {expired
                          ? "View expired project"
                          : proj.status === "configuring"
                          ? "Resume Configure"
                          : "Review moments"}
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
      </div>
    </AppShell>
  );
}
