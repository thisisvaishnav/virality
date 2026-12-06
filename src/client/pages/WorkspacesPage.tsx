import { useState, type FormEvent } from "react";
import {
  ASPECT_RATIOS,
  CLIP_TYPES,
  CLIP_TYPE_LABELS,
  type AspectRatio,
  type ClipType
} from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";

/**
 * Client Workspaces view. Allows creating and preparing creator workspaces
 * even when a free trial has expired and processing actions are locked.
 */
export function WorkspacesPage() {
  const { session, refreshSession, switchWorkspace } = useAuth();
  const [name, setName] = useState("");
  const [creatorName, setCreatorName] = useState("");
  const [defaultClipType, setDefaultClipType] = useState<ClipType>("viral_clips");
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>("9:16");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!session) {
    return null;
  }

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const res = await api.createWorkspace({
        name,
        creatorName,
        defaultClipType,
        aspectRatio
      });
      await refreshSession();
      setName("");
      setCreatorName("");
      setNotice(`Workspace "${res.workspace.name}" created and ready for future runs.`);
    } catch (err: unknown) {
      setError(err instanceof ApiClientError ? err.message : "Could not create workspace.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppShell>
      <div className="stack-lg">
        <div className="stack-sm">
          <h1 style={{ margin: 0, fontSize: "1.875rem" }}>Client Workspaces</h1>
          <p className="muted" style={{ margin: 0 }}>
            Every creator gets their own setup. Create and prepare workspaces anytime—even
            after trial expiry.
          </p>
        </div>

        <section className="card stack-md" data-testid="create-workspace-card">
          <h2 style={{ margin: 0, fontSize: "1.125rem" }}>Create client workspace</h2>
          {error ? (
            <div className="error-banner" role="alert">
              {error}
            </div>
          ) : null}
          {notice ? (
            <div className="pending-source-banner" data-testid="workspace-created-banner">
              <strong>{notice}</strong>
            </div>
          ) : null}

          <form className="form-stack" onSubmit={handleCreate}>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="workspace-name-input">Workspace name</label>
                <input
                  id="workspace-name-input"
                  type="text"
                  required
                  className="input"
                  placeholder="e.g. Creator Ops Channel"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="workspace-creator-input">Creator name</label>
                <input
                  id="workspace-creator-input"
                  type="text"
                  className="input"
                  placeholder="e.g. Maya"
                  value={creatorName}
                  onChange={(e) => setCreatorName(e.target.value)}
                />
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <label htmlFor="workspace-clip-type-input">Default clip type</label>
                <select
                  id="workspace-clip-type-input"
                  className="input"
                  value={defaultClipType}
                  onChange={(e) => setDefaultClipType(e.target.value as ClipType)}
                >
                  {CLIP_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {CLIP_TYPE_LABELS[type]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="workspace-aspect-input">Default aspect ratio</label>
                <select
                  id="workspace-aspect-input"
                  className="input"
                  value={aspectRatio}
                  onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
                >
                  {ASPECT_RATIOS.map((ratio) => (
                    <option key={ratio} value={ratio}>
                      {ratio}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button
                type="submit"
                className="btn btn-primary"
                data-testid="create-workspace-btn"
                disabled={submitting}
              >
                {submitting ? "Creating..." : "Create workspace"}
              </button>
            </div>
          </form>
        </section>

        <section className="card stack-md" data-testid="workspaces-list-section">
          <h2 style={{ margin: 0, fontSize: "1.125rem" }}>
            Your workspaces ({session.workspaces.length})
          </h2>
          <div className="stack-sm">
            {session.workspaces.map((ws) => {
              const isActive = ws.id === session.activeWorkspace.id;
              return (
                <div
                  key={ws.id}
                  className="row-between card-subtle"
                  data-testid={`workspace-row-${ws.id}`}
                >
                  <div className="stack-sm" style={{ gap: "4px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                      <strong>{ws.name}</strong>
                      {ws.creatorName ? (
                        <span className="muted" style={{ fontSize: "0.875rem" }}>
                          ({ws.creatorName})
                        </span>
                      ) : null}
                      {ws.isDefault ? <span className="badge">Default</span> : null}
                      {isActive ? <span className="badge badge-lime">Active</span> : null}
                    </div>
                    <span className="muted" style={{ fontSize: "0.8125rem" }}>
                      {CLIP_TYPE_LABELS[ws.defaultClipType]} · {ws.aspectRatio} ·{" "}
                      {ws.durationMinSec}s–{ws.durationMaxSec}s
                    </span>
                  </div>
                  {!isActive ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void switchWorkspace(ws.id)}
                    >
                      Set active
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
