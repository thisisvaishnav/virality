import { CLIP_TYPE_LABELS } from "../../shared/types.js";
import { useAuth } from "../lib/auth-context.js";

export function WorkspaceSwitcher() {
  const { session, switchWorkspace } = useAuth();
  if (!session) {
    return null;
  }

  const { activeWorkspace, workspaces, activeWorkspaceConnections = [] } = session;
  const ytConn = activeWorkspaceConnections.find((c) => c.platform === "youtube");
  const igConn = activeWorkspaceConnections.find((c) => c.platform === "instagram");

  return (
    <div className="workspace-switcher" data-testid="workspace-switcher">
      <label htmlFor="active-workspace-select">Workspace</label>
      <select
        id="active-workspace-select"
        aria-label="Active workspace"
        className="workspace-select"
        value={activeWorkspace.id}
        onChange={(event) => {
          void switchWorkspace(event.target.value);
        }}
      >
        {workspaces.map((ws) => (
          <option key={ws.id} value={ws.id}>
            {ws.creatorName ? `${ws.name} (${ws.creatorName})` : ws.name}
          </option>
        ))}
      </select>
      {activeWorkspace.creatorName ? (
        <span className="badge" data-testid="workspace-switcher-creator">
          {activeWorkspace.creatorName}
        </span>
      ) : null}
      <span className="badge badge-lime">
        {CLIP_TYPE_LABELS[activeWorkspace.defaultClipType]}
      </span>
      <span
        className="workspace-destinations-pill"
        data-testid="workspace-switcher-destinations"
        title="Connected publishing destinations for active workspace"
      >
        {ytConn || igConn
          ? [
              ytConn ? `YT: ${ytConn.handle}` : null,
              igConn ? `IG: ${igConn.handle}` : null
            ]
              .filter(Boolean)
              .join(" · ")
          : "Destinations disconnected"}
      </span>
    </div>
  );
}
