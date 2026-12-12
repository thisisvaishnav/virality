import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CLIP_TYPE_LABELS } from "../../shared/types.js";
import { useAuth } from "../lib/auth-context.js";
import { Link } from "../lib/router.js";
import { Icon } from "./ui/index.js";
import "./dashboard-sidebar.css";

export function DashboardWorkspaceMenu() {
  const { session, switchWorkspace } = useAuth();
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!position) return;
    panelRef.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !panelRef.current?.contains(event.target) &&
        !triggerRef.current?.contains(event.target)) setPosition(null);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setPosition(null);
      triggerRef.current?.focus();
    };
    const onResize = () => setPosition(null);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onEscape);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onEscape);
      window.removeEventListener("resize", onResize);
    };
  }, [position]);

  if (!session) return null;
  const { activeWorkspace, workspaces, activeWorkspaceConnections = [] } = session;
  const destinations = activeWorkspaceConnections.map((connection) =>
    `${connection.platform === "youtube" ? "YT" : "IG"}: ${connection.handle}`
  ).join(" · ");

  const select = async (workspaceId: string) => {
    if (working) return;
    if (workspaceId === activeWorkspace.id) {
      setPosition(null);
      triggerRef.current?.focus();
      return;
    }
    setWorking(workspaceId);
    setError(false);
    try {
      await switchWorkspace(workspaceId);
      setPosition(null);
      triggerRef.current?.focus();
    } catch {
      setError(true);
    } finally {
      setWorking(null);
    }
  };

  return (
    <div data-testid="workspace-switcher" className="sv-dashboard-workspace-picker" data-workspace-id={activeWorkspace.id}>
      <button
        ref={triggerRef}
        type="button"
        className="sv-dashboard-workspace-trigger"
        aria-label={`Change workspace. Current: ${activeWorkspace.name}`}
        title={activeWorkspace.name}
        aria-expanded={Boolean(position)}
        aria-controls={position ? menuId : undefined}
        onClick={() => {
          if (position) {
            setPosition(null);
          } else if (triggerRef.current) {
            setError(false);
            const rect = triggerRef.current.getBoundingClientRect();
            setPosition({
              left: Math.max(8, Math.min(rect.left, window.innerWidth - 296)),
              top: Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - 220))
            });
          }
        }}
      >
        <span className="sv-dashboard-workspace-icon"><Icon name="workspaces" size={19} /></span>
        <span className="sv-dashboard-workspace-text">
          <strong>{activeWorkspace.name}</strong>
          <small>{activeWorkspace.creatorName || "Change workspace"}</small>
        </span>
        <Icon name="expand_more" size={17} className="sv-dashboard-workspace-chevron" />
      </button>
      <p className="sv-studio-destinations" data-testid="workspace-switcher-destinations"
        title={destinations || undefined}>
        {destinations || "Destinations disconnected"}
      </p>
      {position ? createPortal(
        <div id={menuId} ref={panelRef} className="sv-dashboard-workspace-popup"
          role="group" aria-label="Choose a workspace" style={position}>
          <p>Your workspaces · {CLIP_TYPE_LABELS[activeWorkspace.defaultClipType]}</p>
          <div className="sv-dashboard-workspace-list">
            {workspaces.map((workspace) => (
              <button key={workspace.id} type="button" disabled={Boolean(working)}
                data-workspace-id={workspace.id}
                aria-current={workspace.id === activeWorkspace.id}
                onClick={() => void select(workspace.id)}>
                <span>{workspace.name}</span>
                {workspace.id === activeWorkspace.id ? <Icon name="check" size={16} /> :
                  working === workspace.id ? <small>Switching…</small> : null}
              </button>
            ))}
          </div>
          {error ? <p role="alert">Couldn’t switch workspaces. Try again.</p> : null}
          <Link to="/app/workspaces" onClick={() => setPosition(null)}>Manage workspaces</Link>
        </div>,
        document.body
      ) : null}
    </div>
  );
}
