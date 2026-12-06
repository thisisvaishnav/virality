import { CLIP_TYPE_LABELS } from "../../shared/types.js";
import { useAuth } from "../lib/auth-context.js";

export function WorkspaceSwitcher() {
  const { session, switchWorkspace } = useAuth();
  if (!session) {
    return null;
  }

  const { activeWorkspace, workspaces } = session;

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
            {ws.name}
          </option>
        ))}
      </select>
      <span className="badge badge-lime">
        {CLIP_TYPE_LABELS[activeWorkspace.defaultClipType]}
      </span>
    </div>
  );
}
