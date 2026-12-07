import { CLIP_TYPE_LABELS } from "../../shared/types.js";
import { useAuth } from "../lib/auth-context.js";
import { Icon, SkeuoBadge, StatusLed } from "./ui/index.js";

export function WorkspaceSwitcher() {
  const { session, switchWorkspace } = useAuth();
  if (!session) {
    return null;
  }

  const { activeWorkspace, workspaces, activeWorkspaceConnections = [] } = session;
  const ytConn = activeWorkspaceConnections.find((c) => c.platform === "youtube");
  const igConn = activeWorkspaceConnections.find((c) => c.platform === "instagram");

  return (
    <div
      className="skeuo-well"
      data-testid="workspace-switcher"
      style={{
        display: "inline-flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "8px",
        padding: "5px 10px",
        borderRadius: "var(--sv-radius-md)",
        maxWidth: "100%",
        minWidth: 0
      }}
    >
      <div
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "6px",
          minWidth: 0,
          maxWidth: "100%"
        }}
      >
        <Icon name="workspaces" size={14} className="sv-tone-lime" />
        <label
          htmlFor="active-workspace-select"
          className="sv-type-label-sm sv-tone-muted"
          style={{
            textTransform: "uppercase",
            letterSpacing: "0.05em",
            flexShrink: 0
          }}
        >
          Workspace
        </label>
        <div className="sv-select-wrap" style={{ width: "auto", maxWidth: "100%" }}>
          <select
            id="active-workspace-select"
            aria-label="Active workspace"
            className="sv-select"
            data-testid="workspace-switcher-btn"
            style={{
              background: "transparent",
              borderWidth: 0,
              boxShadow: "none",
              padding: "2px 24px 2px 4px",
              fontSize: "13px",
              lineHeight: "18px",
              fontWeight: 600,
              width: "auto",
              maxWidth: "200px"
            }}
            value={activeWorkspace.id}
            onChange={(event) => {
              void switchWorkspace(event.target.value);
            }}
          >
            {workspaces.map((ws) => (
              <option
                key={ws.id}
                value={ws.id}
                style={{ background: "#131313", color: "#f1f1f1" }}
              >
                {ws.creatorName ? `${ws.name} (${ws.creatorName})` : ws.name}
              </option>
            ))}
          </select>
          <Icon
            name="expand_more"
            size={14}
            className="sv-select-chevron"
            style={{ right: "4px" }}
          />
        </div>
      </div>

      {activeWorkspace.creatorName ? (
        <SkeuoBadge variant="neutral" size="sm" data-testid="workspace-switcher-creator">
          {activeWorkspace.creatorName}
        </SkeuoBadge>
      ) : null}

      <SkeuoBadge variant="lime" size="sm">
        {CLIP_TYPE_LABELS[activeWorkspace.defaultClipType]}
      </SkeuoBadge>

      <SkeuoBadge
        variant={ytConn || igConn ? "success" : "neutral"}
        size="sm"
        data-testid="workspace-switcher-destinations"
        title="Connected publishing destinations for active workspace"
        style={{ maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis" }}
      >
        <StatusLed size={7} tone={ytConn || igConn ? "success" : "muted"} />
        <span>
          {ytConn || igConn
            ? [
                ytConn ? `YT: ${ytConn.handle}` : null,
                igConn ? `IG: ${igConn.handle}` : null
              ]
                .filter(Boolean)
                .join(" · ")
            : "Destinations disconnected"}
        </span>
      </SkeuoBadge>
    </div>
  );
}
