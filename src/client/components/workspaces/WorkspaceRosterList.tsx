import {
  CLIP_TYPE_LABELS,
  type SocialConnectionDto,
  type SocialPlatform,
  type WorkspaceDto,
  type WorkspaceOverviewItemDto
} from "../../../shared/types.js";
import {
  HardwareChassis,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "../ui/index.js";

const SOCIAL_DESTINATION_META: Record<
  SocialPlatform,
  { label: string; shortCode: string }
> = {
  youtube: { label: "YouTube Shorts:", shortCode: "yt" },
  instagram: { label: "Instagram Reels:", shortCode: "ig" }
};

interface SocialDestinationRowProps {
  workspace: WorkspaceDto;
  platform: SocialPlatform;
  connection: SocialConnectionDto | undefined;
  canConnect: boolean;
  busyKey: string | null;
  onConnect: (ws: WorkspaceDto, platform: SocialPlatform) => void;
  onDisconnect: (ws: WorkspaceDto, platform: SocialPlatform) => void;
}

function SocialDestinationRow({
  workspace,
  platform,
  connection,
  canConnect,
  busyKey,
  onConnect,
  onDisconnect
}: SocialDestinationRowProps) {
  const meta = SOCIAL_DESTINATION_META[platform];
  const shortUpper = meta.shortCode.toUpperCase();

  return (
    <div className="sv-row-between-wrap">
      <div className="sv-cluster sv-gap-sm">
        <Typography variant="label-lg" tone="default">
          <strong>{meta.label}</strong>{" "}
        </Typography>
        {connection && canConnect ? (
          <SkeuoBadge variant="lime" size="sm">
            <StatusLed size={7} tone="lime" />
            <span>{connection.handle}</span>
          </SkeuoBadge>
        ) : (
          <Typography variant="label-sm" tone="muted">
            {canConnect ? "Disconnected" : "Unavailable"}
          </Typography>
        )}
      </div>
      {connection ? (
        <SkeuoButton
          variant="tab"
          size="sm"
          data-testid={`disconnect-${meta.shortCode}-${workspace.id}`}
          disabled={busyKey === `disconn_${workspace.id}_${platform}`}
          onClick={() => onDisconnect(workspace, platform)}
        >
          {canConnect ? `Disconnect ${shortUpper}` : "Remove saved destination"}
        </SkeuoButton>
      ) : (
        <SkeuoButton
          variant="tab"
          size="sm"
          data-testid={`connect-${meta.shortCode}-${workspace.id}`}
          disabled={!canConnect || busyKey === `conn_${workspace.id}_${platform}`}
          onClick={() => onConnect(workspace, platform)}
        >
          Connect {shortUpper}
        </SkeuoButton>
      )}
    </div>
  );
}

export interface WorkspaceRosterListProps {
  overviews: WorkspaceOverviewItemDto[];
  activeWorkspaceId: string;
  selectedWorkspaceId: string | null;
  createMode: boolean;
  isOwner: boolean;
  busyKey: string | null;
  onSwitchWorkspace: (ws: WorkspaceDto) => void;
  onSelectWorkspace: (ws: WorkspaceDto) => void;
  onDuplicateWorkspace: (ws: WorkspaceDto) => void;
  onDeleteWorkspace: (ws: WorkspaceDto) => void;
  canConnectSocial: boolean;
  onConnectSocial: (ws: WorkspaceDto, platform: SocialPlatform) => void;
  onDisconnectSocial: (ws: WorkspaceDto, platform: SocialPlatform) => void;
}

/**
 * Renders the Account's Workspace roster with brand swatches, social destination
 * connection toggles, asset counts, and Workspace actions.
 */
export function WorkspaceRosterList({
  overviews,
  activeWorkspaceId,
  selectedWorkspaceId,
  createMode,
  isOwner,
  busyKey,
  onSwitchWorkspace,
  onSelectWorkspace,
  onDuplicateWorkspace,
  onDeleteWorkspace,
  canConnectSocial,
  onConnectSocial,
  onDisconnectSocial
}: WorkspaceRosterListProps) {
  return (
    <div className="sv-stack-md" data-testid="workspaces-list-section">
      {overviews.map((item) => {
        const ws = item.workspace;
        const isActive = ws.id === activeWorkspaceId;
        const isSelected = !createMode && ws.id === selectedWorkspaceId;
        const ytConn = item.socialConnections.find((c) => c.platform === "youtube");
        const igConn = item.socialConnections.find((c) => c.platform === "instagram");

        return (
          <HardwareChassis
            key={ws.id}
            as="article"
            showScrews={isSelected}
            screwSize="sm"
            className={[
              "sv-card-pad",
              "sv-stack-sm",
              isSelected ? "sv-wb-ws-card-selected" : ""
            ]
              .filter(Boolean)
              .join(" ")}
            data-testid={`workspace-card-${ws.id}`}
          >
            <div className="sv-row-between-wrap">
              <div className="sv-stack-xs sv-min-0">
                <div className="sv-cluster sv-gap-sm">
                  <Typography as="strong" variant="title-md" tone="default">
                    {ws.name}
                  </Typography>
                  {isActive ? (
                    <SkeuoBadge variant="lime" size="sm">
                      <StatusLed size={7} tone="lime" />
                      <span>Active</span>
                    </SkeuoBadge>
                  ) : null}
                  {ws.isDefault ? (
                    <SkeuoBadge variant="neutral" size="sm">
                      Default
                    </SkeuoBadge>
                  ) : null}
                </div>
                <Typography variant="label-sm" tone="muted">
                  Creator: {ws.creatorName || "Not set"} ·{" "}
                  {CLIP_TYPE_LABELS[ws.defaultClipType]} · {ws.aspectRatio} ·{" "}
                  {ws.captionStyle}
                </Typography>
              </div>
              <div className="sv-cluster sv-gap-xs">
                <span
                  className="sv-wb-color-dot"
                  style={{ background: ws.primaryColor }}
                  title={`Primary color ${ws.primaryColor}`}
                />
                <span
                  className="sv-wb-color-dot"
                  style={{ background: ws.accentColor }}
                  title={`Accent color ${ws.accentColor}`}
                />
              </div>
            </div>

            <RecessedWell
              className="sv-well-pad sv-stack-sm"
              data-testid={`ws-destinations-${ws.id}`}
            >
              <SocialDestinationRow
                workspace={ws}
                platform="youtube"
                connection={ytConn}
                canConnect={canConnectSocial}
                busyKey={busyKey}
                onConnect={onConnectSocial}
                onDisconnect={onDisconnectSocial}
              />
              <SocialDestinationRow
                workspace={ws}
                platform="instagram"
                connection={igConn}
                canConnect={canConnectSocial}
                busyKey={busyKey}
                onConnect={onConnectSocial}
                onDisconnect={onDisconnectSocial}
              />
            </RecessedWell>

            <div className="sv-row-between-wrap">
              <Typography variant="label-sm" tone="muted" tabularNums>
                {item.presets.length} preset{item.presets.length === 1 ? "" : "s"} ·{" "}
                {item.counts.sources} source{item.counts.sources === 1 ? "" : "s"} ·{" "}
                {item.counts.projects} project{item.counts.projects === 1 ? "" : "s"} ·{" "}
                {item.counts.clips} clip{item.counts.clips === 1 ? "" : "s"}
              </Typography>
              <div className="sv-cluster sv-gap-sm">
                {!isActive ? (
                  <SkeuoButton
                    variant="lime"
                    size="sm"
                    data-testid={`switch-ws-${ws.id}`}
                    disabled={busyKey === `switch_${ws.id}`}
                    onClick={() => onSwitchWorkspace(ws)}
                  >
                    Switch
                  </SkeuoButton>
                ) : null}
                <SkeuoButton
                  variant="tab"
                  size="sm"
                  data-testid={`edit-ws-${ws.id}`}
                  onClick={() => onSelectWorkspace(ws)}
                >
                  Edit
                </SkeuoButton>
                <SkeuoButton
                  variant="tab"
                  size="sm"
                  data-testid={`duplicate-ws-${ws.id}`}
                  disabled={busyKey === `dup_${ws.id}`}
                  onClick={() => onDuplicateWorkspace(ws)}
                >
                  {busyKey === `dup_${ws.id}` ? "Duplicating..." : "Duplicate"}
                </SkeuoButton>
                {isOwner && !ws.isDefault ? (
                  <SkeuoButton
                    variant="danger"
                    size="sm"
                    data-testid={`delete-ws-${ws.id}`}
                    disabled={busyKey === `del_${ws.id}`}
                    onClick={() => onDeleteWorkspace(ws)}
                  >
                    Delete
                  </SkeuoButton>
                ) : null}
              </div>
            </div>
          </HardwareChassis>
        );
      })}
    </div>
  );
}
