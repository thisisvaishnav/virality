import { CLIP_TYPE_LABELS } from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { useAuth } from "../lib/auth-context.js";
import { Link } from "../lib/router.js";

export function DashboardPage() {
  const { session } = useAuth();
  if (!session) {
    return null;
  }

  const ws = session.activeWorkspace;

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
          <section className="card">
            <h2 style={{ margin: "0 0 8px", fontSize: "1.0625rem" }}>Processing Queue</h2>
            <p className="muted" style={{ margin: 0 }}>
              No active jobs in {ws.name}. Add a YouTube link or upload a source video to
              start discovering strong moments.
            </p>
          </section>

          <section className="card">
            <h2 style={{ margin: "0 0 8px", fontSize: "1.0625rem" }}>Needs Approval</h2>
            <p className="muted" style={{ margin: 0 }}>
              Rendered clips awaiting approval will appear here and on the Approval Board.
            </p>
          </section>
        </div>
      </div>
    </AppShell>
  );
}
