import { useCallback, useEffect, useState, type FormEvent } from "react";
import { DEFAULT_WORKSPACE_CONFIG, PLANS } from "../../shared/plans.js";
import {
  ASPECT_RATIOS,
  CAPTION_STYLES,
  CLIP_TYPES,
  CLIP_TYPE_LABELS,
  DURATION_MODES,
  EDITOR_FONT_FAMILIES,
  QUALITY_MODES,
  QUALITY_MODE_LABELS,
  SPLIT_RATIOS,
  SPLIT_SCREEN_PRESETS,
  SUPPORTED_LANGUAGES,
  type AspectRatio,
  type ClipType,
  type DurationMode,
  type QualityMode,
  type SeatStatus,
  type SocialPlatform,
  type WorkspaceDto,
  type WorkspaceLimitsDto,
  type WorkspaceOverviewItemDto,
  type WorkspaceSeatSummaryDto
} from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { LookPreview } from "../components/LookPreview.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { clearStoredPendingSource } from "../lib/pending-source.js";
import { Link, navigate } from "../lib/router.js";

interface WorkspaceFormState {
  name: string;
  creatorName: string;
  captionStyle: string;
  fontFamily: string;
  primaryColor: string;
  accentColor: string;
  logoUrl: string;
  watermarkEnabled: boolean;
  defaultClipType: ClipType;
  aspectRatio: AspectRatio;
  durationMode: DurationMode;
  durationMinSec: number;
  durationMaxSec: number;
  language: string;
  qualityMode: QualityMode;
  autoHook: boolean;
  smartReframing: boolean;
  aiMusic: boolean;
  splitScreenEnabled: boolean;
  splitScreenPreset: string;
  splitRatio: string;
  scheduleTimezone: string;
  scheduleDays: string;
  scheduleTimes: string;
  scheduleCadenceNote: string;
}

function emptyWorkspaceForm(): WorkspaceFormState {
  const cfg = DEFAULT_WORKSPACE_CONFIG;
  return {
    name: "",
    creatorName: "",
    captionStyle: cfg.captionStyle,
    fontFamily: cfg.fontFamily,
    primaryColor: cfg.primaryColor,
    accentColor: cfg.accentColor,
    logoUrl: "",
    watermarkEnabled: cfg.watermarkEnabled,
    defaultClipType: cfg.defaultClipType,
    aspectRatio: cfg.aspectRatio,
    durationMode: cfg.durationMode,
    durationMinSec: cfg.durationMinSec,
    durationMaxSec: cfg.durationMaxSec,
    language: cfg.language,
    qualityMode: cfg.qualityMode,
    autoHook: cfg.autoHook,
    smartReframing: cfg.smartReframing,
    aiMusic: cfg.aiMusic,
    splitScreenEnabled: cfg.splitScreenEnabled,
    splitScreenPreset: SPLIT_SCREEN_PRESETS[0].id,
    splitRatio: cfg.splitRatio,
    scheduleTimezone: "UTC",
    scheduleDays: "Mon, Wed, Fri",
    scheduleTimes: "11:30, 17:00",
    scheduleCadenceNote: ""
  };
}

function formFromWorkspace(ws: WorkspaceDto): WorkspaceFormState {
  return {
    name: ws.name,
    creatorName: ws.creatorName,
    captionStyle: ws.captionStyle,
    fontFamily: ws.fontFamily,
    primaryColor: ws.primaryColor,
    accentColor: ws.accentColor,
    logoUrl: ws.logoUrl ?? "",
    watermarkEnabled: ws.watermarkEnabled,
    defaultClipType: ws.defaultClipType,
    aspectRatio: ws.aspectRatio,
    durationMode: ws.durationMode,
    durationMinSec: ws.durationMinSec,
    durationMaxSec: ws.durationMaxSec,
    language: ws.language,
    qualityMode: ws.qualityMode,
    autoHook: ws.autoHook,
    smartReframing: ws.smartReframing,
    aiMusic: ws.aiMusic,
    splitScreenEnabled: ws.splitScreenEnabled,
    splitScreenPreset: ws.splitScreenPreset ?? SPLIT_SCREEN_PRESETS[0].id,
    splitRatio: ws.splitRatio,
    scheduleTimezone: ws.postingSchedule?.timezone ?? "UTC",
    scheduleDays: ws.postingSchedule?.preferredDays.join(", ") ?? "",
    scheduleTimes: ws.postingSchedule?.preferredTimes.join(", ") ?? "",
    scheduleCadenceNote: ws.postingSchedule?.cadenceNote ?? ""
  };
}

function parseCsvList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

const SEAT_STATUS_BADGE: Record<SeatStatus, { label: string; className: string }> = {
  active: { label: "Active", className: "badge badge-lime" },
  invited: { label: "Invited (pending)", className: "badge badge-amber" },
  suspended: { label: "Suspended", className: "badge badge-warn" }
};

/**
 * Multi-client Workspaces management surface: brand kits, defaults, named Configure
 * presets, credential-safe duplication, plan workspace/seat enforcement, and trial prep.
 */
export function WorkspacesPage() {
  const { session, refreshSession, switchWorkspace, logout } = useAuth();

  const [overviews, setOverviews] = useState<WorkspaceOverviewItemDto[]>([]);
  const [limits, setLimits] = useState<WorkspaceLimitsDto | null>(null);
  const [seats, setSeats] = useState<WorkspaceSeatSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  // Start in Create mode by default so trial users can prepare a new workspace in one step
  const [createMode, setCreateMode] = useState(true);
  const [form, setForm] = useState<WorkspaceFormState>(emptyWorkspaceForm);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [presetName, setPresetName] = useState("");
  const [seatEmail, setSeatEmail] = useState("");
  const [seatName, setSeatName] = useState("");
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [deleteAccountConfirm, setDeleteAccountConfirm] = useState("");

  const loadWorkspaces = useCallback(
    async (preferWorkspaceId?: string) => {
      setError(null);
      try {
        const data = await api.listWorkspaces();
        setOverviews(data.overviews);
        setLimits(data.limits);
        setSeats(data.seats);

        const targetId =
          preferWorkspaceId ?? selectedWorkspaceId ?? data.activeWorkspaceId;
        const matched =
          data.overviews.find((item) => item.workspace.id === targetId) ??
          data.overviews[0];
        if (matched) {
          setSelectedWorkspaceId(matched.workspace.id);
          if (!createMode) {
            setForm(formFromWorkspace(matched.workspace));
          }
        }
      } catch (err: unknown) {
        setError(
          err instanceof ApiClientError ? err.message : "Could not load workspaces."
        );
      } finally {
        setLoading(false);
      }
    },
    [createMode, selectedWorkspaceId]
  );

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  const selectedOverview =
    overviews.find((item) => item.workspace.id === selectedWorkspaceId) ??
    overviews.find((item) => item.workspace.id === session?.activeWorkspace.id) ??
    overviews[0] ??
    null;

  const selectWorkspaceForEdit = (ws: WorkspaceDto) => {
    setCreateMode(false);
    setSelectedWorkspaceId(ws.id);
    setForm(formFromWorkspace(ws));
    setError(null);
    setNotice(null);
  };

  const enterCreateMode = () => {
    setCreateMode(true);
    setForm(emptyWorkspaceForm());
    setError(null);
    setNotice(null);
  };

  const handleSaveWorkspace = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setBusyKey("save_ws");

    const hasSchedule =
      form.scheduleTimezone.trim().length > 0 ||
      form.scheduleDays.trim().length > 0 ||
      form.scheduleTimes.trim().length > 0 ||
      form.scheduleCadenceNote.trim().length > 0;

    const payload = {
      name: form.name.trim(),
      creatorName: form.creatorName.trim(),
      captionStyle: form.captionStyle,
      fontFamily: form.fontFamily,
      primaryColor: form.primaryColor,
      accentColor: form.accentColor,
      logoUrl: form.logoUrl.trim() ? form.logoUrl.trim() : null,
      watermarkEnabled: form.watermarkEnabled,
      defaultClipType: form.defaultClipType,
      aspectRatio: form.aspectRatio,
      durationMode: form.durationMode,
      durationMinSec: form.durationMinSec,
      durationMaxSec: form.durationMaxSec,
      language: form.language,
      qualityMode: form.qualityMode,
      autoHook: form.autoHook,
      smartReframing: form.smartReframing,
      aiMusic: form.aiMusic,
      splitScreenEnabled: form.splitScreenEnabled,
      splitScreenPreset: form.splitScreenEnabled ? form.splitScreenPreset : null,
      splitRatio: form.splitRatio,
      postingSchedule: hasSchedule
        ? {
            timezone: form.scheduleTimezone.trim() || "UTC",
            preferredDays: parseCsvList(form.scheduleDays),
            preferredTimes: parseCsvList(form.scheduleTimes),
            cadenceNote: form.scheduleCadenceNote.trim()
          }
        : null
    };

    try {
      if (createMode) {
        const res = await api.createWorkspace({ ...payload, activate: true });
        setCreateMode(false);
        setSelectedWorkspaceId(res.workspace.id);
        setForm(formFromWorkspace(res.workspace));
        await refreshSession();
        await loadWorkspaces(res.workspace.id);
        setNotice(`Created workspace "${res.workspace.name}" and switched active context.`);
      } else if (selectedOverview) {
        const res = await api.updateWorkspace(selectedOverview.workspace.id, payload);
        setForm(formFromWorkspace(res.workspace));
        await refreshSession();
        await loadWorkspaces(res.workspace.id);
        setNotice(`Saved brand kit & defaults for "${res.workspace.name}".`);
      }
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not save workspace."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDuplicate = async (ws: WorkspaceDto) => {
    setError(null);
    setNotice(null);
    setBusyKey(`dup_${ws.id}`);
    try {
      const duplicated = await api.duplicateWorkspace(ws.id);
      setCreateMode(false);
      setSelectedWorkspaceId(duplicated.workspace.id);
      setForm(formFromWorkspace(duplicated.workspace));
      await refreshSession();
      await loadWorkspaces(duplicated.workspace.id);
      setNotice(
        `Duplicated "${ws.name}" into "${duplicated.workspace.name}". Style and ${duplicated.presets.length} preset(s) copied; social destinations are disconnected and must be reconnected.`
      );
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not duplicate workspace."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteWorkspace = async (ws: WorkspaceDto) => {
    setError(null);
    setNotice(null);
    setBusyKey(`del_${ws.id}`);
    try {
      const res = await api.deleteWorkspace(ws.id);
      setSelectedWorkspaceId(res.activeWorkspaceId);
      await refreshSession();
      await loadWorkspaces(res.activeWorkspaceId);
      setNotice(`Deleted workspace "${ws.name}".`);
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not delete workspace."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleSwitchWorkspace = async (ws: WorkspaceDto) => {
    setError(null);
    setBusyKey(`switch_${ws.id}`);
    try {
      await switchWorkspace(ws.id);
      selectWorkspaceForEdit(ws);
      setNotice(`Switched active workspace to "${ws.name}".`);
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not switch workspace."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreatePreset = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedOverview || !presetName.trim()) {
      return;
    }
    setError(null);
    setNotice(null);
    setBusyKey("create_preset");
    try {
      const res = await api.createWorkspacePreset(selectedOverview.workspace.id, {
        name: presetName.trim(),
        config: {
          clipType: form.defaultClipType,
          durationMode: form.durationMode,
          durationMinSec: form.durationMinSec,
          durationMaxSec: form.durationMaxSec,
          aspectRatio: form.aspectRatio,
          language: form.language,
          qualityMode: form.qualityMode,
          autoHook: form.autoHook,
          smartReframing: form.smartReframing,
          aiMusic: form.aiMusic,
          captionStyle: form.captionStyle,
          fontFamily: form.fontFamily,
          primaryColor: form.primaryColor,
          accentColor: form.accentColor,
          splitScreenEnabled: form.splitScreenEnabled,
          splitScreenPreset: form.splitScreenEnabled ? form.splitScreenPreset : null,
          splitRatio: form.splitRatio
        }
      });
      setPresetName("");
      await loadWorkspaces(selectedOverview.workspace.id);
      setNotice(`Saved Configure preset "${res.preset.name}".`);
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not save preset."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleApplyPreset = async (workspaceId: string, presetId: string) => {
    setError(null);
    setNotice(null);
    setBusyKey(`apply_preset_${presetId}`);
    try {
      const res = await api.applyWorkspacePreset(workspaceId, presetId);
      setCreateMode(false);
      setForm(formFromWorkspace(res.workspace));
      await refreshSession();
      await loadWorkspaces(workspaceId);
      setNotice(`Applied preset "${res.preset.name}" to workspace "${res.workspace.name}".`);
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not apply preset."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeletePreset = async (workspaceId: string, presetId: string) => {
    setError(null);
    setNotice(null);
    setBusyKey(`del_preset_${presetId}`);
    try {
      await api.deleteWorkspacePreset(workspaceId, presetId);
      await loadWorkspaces(workspaceId);
      setNotice("Deleted named preset.");
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not delete preset."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleConnectSocial = async (ws: WorkspaceDto, platform: SocialPlatform) => {
    setError(null);
    setNotice(null);
    setBusyKey(`conn_${ws.id}_${platform}`);
    try {
      const handleBase =
        (ws.creatorName || ws.name || "creator")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "") || "creator";
      const res = await api.connectSocialDestination(ws.id, {
        platform,
        accountLabel:
          platform === "youtube"
            ? `${ws.creatorName || ws.name} Shorts`
            : `${ws.creatorName || ws.name} Reels`,
        handle: platform === "youtube" ? `@${handleBase}_shorts` : `@${handleBase}.reels`
      });
      await refreshSession();
      await loadWorkspaces(ws.id);
      setNotice(
        `Connected ${platform === "youtube" ? "YouTube Shorts" : "Instagram Reels"} (${res.connection.handle}) to "${ws.name}".`
      );
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not connect social account."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDisconnectSocial = async (ws: WorkspaceDto, platform: SocialPlatform) => {
    setError(null);
    setNotice(null);
    setBusyKey(`disconn_${ws.id}_${platform}`);
    try {
      await api.disconnectSocialDestination(ws.id, platform);
      await refreshSession();
      await loadWorkspaces(ws.id);
      setNotice(`Disconnected ${platform} from "${ws.name}".`);
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not disconnect social account."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddSeat = async (event: FormEvent) => {
    event.preventDefault();
    if (!seatEmail.trim()) {
      return;
    }
    setError(null);
    setNotice(null);
    setBusyKey("add_seat");
    try {
      const res = await api.addTeamSeat({
        email: seatEmail.trim(),
        name: seatName.trim() || undefined
      });
      setSeatEmail("");
      setSeatName("");
      setSeats(res.summary);
      setNotice(
        `Added team member ${res.seat.email} (${res.summary.usedSeats}/${res.summary.totalSeats} seats).`
      );
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not add team seat."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemoveSeat = async (seatId: string) => {
    setError(null);
    setNotice(null);
    setBusyKey(`rem_seat_${seatId}`);
    try {
      const res = await api.removeTeamSeat(seatId);
      setSeats(res.summary);
      setNotice(`Removed team member (${res.summary.usedSeats}/${res.summary.totalSeats} seats).`);
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not remove team seat."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleResendInvite = async (seatId: string) => {
    setError(null);
    setNotice(null);
    setBusyKey(`resend_seat_${seatId}`);
    try {
      const res = await api.resendSeatInvite(seatId);
      setSeats(res.summary);
      setNotice(`Resent invite to ${res.seat.email}.`);
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not resend invite."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleBuyExtraSeat = async () => {
    setError(null);
    setNotice(null);
    setBusyKey("buy_extra_seat");
    try {
      const res = await api.addExtraSeats(1);
      await refreshSession();
      await loadWorkspaces();
      setNotice(`Added 1 extra Agency seat (${res.totalSeats} seats total).`);
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not purchase extra seat."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteAccount = async () => {
    setError(null);
    setBusyKey("delete_account");
    try {
      await api.deleteAccount(deleteAccountConfirm.trim());
      clearStoredPendingSource();
      await logout();
      navigate("/", { replace: true });
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not delete account."
      );
    } finally {
      setBusyKey(null);
    }
  };

  if (!session) {
    return null;
  }

  const isOwner = session.actor.isOwner;

  return (
    <AppShell>
      <div className="stack-lg">
        <div className="row-between">
          <div className="stack-sm">
            <h1 style={{ margin: 0, fontSize: "1.875rem" }}>
              Client Workspaces &amp; Brand Kits
            </h1>
            <p className="muted" style={{ margin: 0 }}>
              Every client gets their own isolated setup, saved styles, named Configure
              presets, and credential-safe duplication—even to prepare before upgrading.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="new-workspace-btn"
            onClick={enterCreateMode}
          >
            + New workspace
          </button>
        </div>

        {error ? (
          <div className="error-banner" role="alert" data-testid="workspaces-error-banner">
            {error}
          </div>
        ) : null}

        {notice ? (
          <div className="pending-source-banner" data-testid="workspace-created-banner">
            <strong>{notice}</strong>
          </div>
        ) : null}

        {/* Plan Workspace & Team Seat Capacity */}
        {limits ? (
          <div className="grid-2" data-testid="workspaces-capacity-panel">
            <section className="card stack-sm">
              <div className="row-between">
                <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>Workspace capacity</h2>
                <span className="badge badge-lime" data-testid="workspace-capacity-badge">
                  {limits.enforcesCap
                    ? `${limits.usedWorkspaces}/${limits.maxWorkspaces} workspaces`
                    : `${limits.usedWorkspaces} prepared (Trial prep)`}
                </span>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                {limits.plan === "free_trial"
                  ? "Free Trial includes 1 active workspace and lets you prepare additional client setups before upgrading."
                  : `${PLANS[limits.plan].name} includes up to ${limits.maxWorkspaces} isolated client workspaces.`}
              </p>
              {limits.enforcesCap && !limits.canCreateMore && isOwner ? (
                <div className="row-between">
                  <span className="muted" style={{ fontSize: "0.8125rem" }}>
                    Workspace limit reached ({limits.usedWorkspaces}/{limits.maxWorkspaces}).
                  </span>
                  <Link to="/app/billing" className="btn btn-sm btn-primary">
                    Upgrade plan
                  </Link>
                </div>
              ) : null}
            </section>

            <section className="card stack-sm" data-testid="workspaces-seat-panel">
              <div className="row-between">
                <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>Team seats</h2>
                {isOwner && seats ? (
                  <span className="badge" data-testid="seat-capacity-badge">
                    {seats.usedSeats}/{seats.totalSeats} seats
                    {seats.extraSeats > 0 ? ` (${seats.includedSeats} + ${seats.extraSeats} add-on)` : ""}
                  </span>
                ) : null}
              </div>

              {isOwner && seats ? (
                <>
                  <div className="stack-sm">
                    {seats.seats.map((seat) => {
                      const statusMeta = SEAT_STATUS_BADGE[seat.status];
                      return (
                        <div
                          key={seat.id}
                          className="row-between card-subtle"
                          data-testid={`seat-row-${seat.id}`}
                        >
                          <div>
                            <strong>{seat.name}</strong>{" "}
                            <span className="muted" style={{ fontSize: "0.8125rem" }}>
                              {seat.email}
                            </span>
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                            {seat.isOwner ? (
                              <span className="badge badge-lime">Owner</span>
                            ) : (
                              <>
                                <span
                                  className={statusMeta.className}
                                  data-testid={`seat-status-${seat.id}`}
                                >
                                  {statusMeta.label}
                                </span>
                                {seat.status === "invited" ? (
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    data-testid={`resend-seat-${seat.id}`}
                                    disabled={busyKey === `resend_seat_${seat.id}`}
                                    onClick={() => void handleResendInvite(seat.id)}
                                  >
                                    {busyKey === `resend_seat_${seat.id}` ? "Sending..." : "Resend invite"}
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  disabled={busyKey === `rem_seat_${seat.id}`}
                                  onClick={() => void handleRemoveSeat(seat.id)}
                                >
                                  Remove
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <form className="source-url-form" onSubmit={handleAddSeat}>
                    <input
                      type="email"
                      aria-label="Team member email"
                      placeholder="teammate@agency.com"
                      className="input"
                      style={{ flex: "1 1 180px" }}
                      value={seatEmail}
                      onChange={(event) => setSeatEmail(event.target.value)}
                      required
                    />
                    <input
                      type="text"
                      aria-label="Team member name"
                      placeholder="Name (optional)"
                      className="input"
                      style={{ flex: "1 1 120px" }}
                      value={seatName}
                      onChange={(event) => setSeatName(event.target.value)}
                    />
                    <button
                      type="submit"
                      className="btn btn-sm btn-primary"
                      data-testid="add-seat-btn"
                      disabled={busyKey === "add_seat"}
                    >
                      Add seat
                    </button>
                  </form>

                  {seats.plan === "agency" ? (
                    <div className="row-between">
                      <span className="muted" style={{ fontSize: "0.8125rem" }}>
                        Agency includes 3 seats. Extra seats are $29/mo each.
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid="buy-extra-seat-btn"
                        disabled={busyKey === "buy_extra_seat"}
                        onClick={() => void handleBuyExtraSeat()}
                      >
                        +1 extra seat ($29/mo)
                      </button>
                    </div>
                  ) : (
                    <div className="row-between">
                      <span className="muted" style={{ fontSize: "0.8125rem" }}>
                        {PLANS[seats.plan].name} includes 1 seat. Agency unlocks 3 included seats + add-on seat support.
                      </span>
                      <Link to="/app/billing" className="badge">
                        Billing
                      </Link>
                    </div>
                  )}
                </>
              ) : (
                <p
                  className="muted"
                  style={{ margin: 0, fontSize: "0.8125rem" }}
                  data-testid="member-owner-controls-note"
                >
                  Account owner controls billing, seats, and workspace deletion.
                </p>
              )}
            </section>
          </div>
        ) : null}

        {loading ? (
          <div className="card">
            <p className="muted" style={{ margin: 0 }}>
              Loading client workspaces...
            </p>
          </div>
        ) : (
          <div className="workspaces-layout">
            {/* Left column: Workspace roster */}
            <div className="stack-md" data-testid="workspaces-list-section">
              {overviews.map((item) => {
                const ws = item.workspace;
                const isActive = ws.id === session.activeWorkspace.id;
                const isSelected = !createMode && ws.id === selectedWorkspaceId;
                const ytConn = item.socialConnections.find((c) => c.platform === "youtube");
                const igConn = item.socialConnections.find((c) => c.platform === "instagram");

                return (
                  <article
                    key={ws.id}
                    className={`card stack-sm ${isSelected ? "card-prominent" : ""}`}
                    data-testid={`workspace-card-${ws.id}`}
                  >
                    <div className="row-between">
                      <div className="stack-sm" style={{ gap: "2px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                          <strong style={{ fontSize: "1.0625rem" }}>{ws.name}</strong>
                          {isActive ? (
                            <span className="badge badge-lime">Active</span>
                          ) : null}
                          {ws.isDefault ? <span className="badge">Default</span> : null}
                        </div>
                        <span className="muted" style={{ fontSize: "0.8125rem" }}>
                          Creator: {ws.creatorName || "Not set"} · {CLIP_TYPE_LABELS[ws.defaultClipType]} ·{" "}
                          {ws.aspectRatio} · {ws.captionStyle}
                        </span>
                      </div>
                      <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                        <span
                          className="color-dot"
                          style={{ background: ws.primaryColor }}
                          title={`Primary color ${ws.primaryColor}`}
                        />
                        <span
                          className="color-dot"
                          style={{ background: ws.accentColor }}
                          title={`Accent color ${ws.accentColor}`}
                        />
                      </div>
                    </div>

                    <div className="card-subtle stack-sm" data-testid={`ws-destinations-${ws.id}`}>
                      <div className="row-between">
                        <span style={{ fontSize: "0.8125rem" }}>
                          <strong>YouTube Shorts:</strong>{" "}
                          {ytConn ? (
                            <span className="badge badge-lime">{ytConn.handle}</span>
                          ) : (
                            <span className="muted">Disconnected</span>
                          )}
                        </span>
                        {ytConn ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            data-testid={`disconnect-yt-${ws.id}`}
                            disabled={busyKey === `disconn_${ws.id}_youtube`}
                            onClick={() => void handleDisconnectSocial(ws, "youtube")}
                          >
                            Disconnect YT
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm"
                            data-testid={`connect-yt-${ws.id}`}
                            disabled={busyKey === `conn_${ws.id}_youtube`}
                            onClick={() => void handleConnectSocial(ws, "youtube")}
                          >
                            Connect YT
                          </button>
                        )}
                      </div>

                      <div className="row-between">
                        <span style={{ fontSize: "0.8125rem" }}>
                          <strong>Instagram Reels:</strong>{" "}
                          {igConn ? (
                            <span className="badge badge-lime">{igConn.handle}</span>
                          ) : (
                            <span className="muted">Disconnected</span>
                          )}
                        </span>
                        {igConn ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            data-testid={`disconnect-ig-${ws.id}`}
                            disabled={busyKey === `disconn_${ws.id}_instagram`}
                            onClick={() => void handleDisconnectSocial(ws, "instagram")}
                          >
                            Disconnect IG
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm"
                            data-testid={`connect-ig-${ws.id}`}
                            disabled={busyKey === `conn_${ws.id}_instagram`}
                            onClick={() => void handleConnectSocial(ws, "instagram")}
                          >
                            Connect IG
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="row-between">
                      <span className="muted" style={{ fontSize: "0.8125rem" }}>
                        {item.presets.length} preset{item.presets.length === 1 ? "" : "s"} ·{" "}
                        {item.counts.sources} source{item.counts.sources === 1 ? "" : "s"} ·{" "}
                        {item.counts.projects} project{item.counts.projects === 1 ? "" : "s"} ·{" "}
                        {item.counts.clips} clip{item.counts.clips === 1 ? "" : "s"}
                      </span>
                      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                        {!isActive ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            data-testid={`switch-ws-${ws.id}`}
                            disabled={busyKey === `switch_${ws.id}`}
                            onClick={() => void handleSwitchWorkspace(ws)}
                          >
                            Switch
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="btn btn-sm"
                          data-testid={`edit-ws-${ws.id}`}
                          onClick={() => selectWorkspaceForEdit(ws)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          data-testid={`duplicate-ws-${ws.id}`}
                          disabled={busyKey === `dup_${ws.id}`}
                          onClick={() => void handleDuplicate(ws)}
                        >
                          {busyKey === `dup_${ws.id}` ? "Duplicating..." : "Duplicate"}
                        </button>
                        {isOwner && !ws.isDefault ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            data-testid={`delete-ws-${ws.id}`}
                            disabled={busyKey === `del_${ws.id}`}
                            onClick={() => void handleDeleteWorkspace(ws)}
                          >
                            Delete
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Right column: Workspace Brand Kit Editor + Named Presets */}
            <div className="stack-lg">
              <form
                className="card stack-md"
                data-testid="workspace-editor-form"
                onSubmit={handleSaveWorkspace}
              >
                <div className="row-between">
                  <h2 style={{ margin: 0, fontSize: "1.125rem" }}>
                    {createMode
                      ? "Create new client workspace"
                      : `Brand kit & defaults — ${selectedOverview?.workspace.name ?? ""}`}
                  </h2>
                  {createMode ? (
                    <span className="badge badge-lime">New client setup</span>
                  ) : null}
                </div>

                <div className="grid-2">
                  <div className="field">
                    <label htmlFor="ws-name">Workspace name</label>
                    <input
                      id="ws-name"
                      type="text"
                      className="input"
                      placeholder="e.g. Alex Rivera Podcast"
                      value={form.name}
                      onChange={(event) => setForm({ ...form, name: event.target.value })}
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="ws-creator-name">Creator name</label>
                    <input
                      id="ws-creator-name"
                      type="text"
                      className="input"
                      placeholder="e.g. Alex Rivera"
                      value={form.creatorName}
                      onChange={(event) =>
                        setForm({ ...form, creatorName: event.target.value })
                      }
                    />
                  </div>
                </div>

                <div className="grid-2">
                  <div className="field">
                    <label htmlFor="ws-caption-style">Caption style</label>
                    <select
                      id="ws-caption-style"
                      className="input"
                      value={form.captionStyle}
                      onChange={(event) =>
                        setForm({ ...form, captionStyle: event.target.value })
                      }
                    >
                      {CAPTION_STYLES.map((style) => (
                        <option key={style.id} value={style.id}>
                          {style.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="ws-font-family">Font family</label>
                    <select
                      id="ws-font-family"
                      className="input"
                      value={form.fontFamily}
                      onChange={(event) =>
                        setForm({ ...form, fontFamily: event.target.value })
                      }
                    >
                      {EDITOR_FONT_FAMILIES.map((font) => (
                        <option key={font} value={font}>
                          {font}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid-2">
                  <div className="field">
                    <label htmlFor="ws-primary-color">Primary color</label>
                    <input
                      id="ws-primary-color"
                      type="text"
                      className="input"
                      value={form.primaryColor}
                      onChange={(event) =>
                        setForm({ ...form, primaryColor: event.target.value })
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="ws-accent-color">Accent color</label>
                    <input
                      id="ws-accent-color"
                      type="text"
                      className="input"
                      value={form.accentColor}
                      onChange={(event) =>
                        setForm({ ...form, accentColor: event.target.value })
                      }
                    />
                  </div>
                </div>

                <div className="grid-2">
                  <div className="field">
                    <label htmlFor="ws-logo-url">Logo / watermark URL</label>
                    <input
                      id="ws-logo-url"
                      type="text"
                      className="input"
                      placeholder="https://cdn.example.com/client-logo.png"
                      value={form.logoUrl}
                      onChange={(event) => setForm({ ...form, logoUrl: event.target.value })}
                    />
                  </div>
                  <label className="kv-item toggle-item" style={{ alignSelf: "end" }}>
                    <input
                      type="checkbox"
                      checked={form.watermarkEnabled}
                      onChange={(event) =>
                        setForm({ ...form, watermarkEnabled: event.target.checked })
                      }
                    />
                    <span>Workspace watermark ({form.watermarkEnabled ? "On" : "Off"})</span>
                  </label>
                </div>

                <div className="grid-2">
                  <div className="field">
                    <label htmlFor="ws-clip-type">Default clip type</label>
                    <select
                      id="ws-clip-type"
                      className="input"
                      value={form.defaultClipType}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          defaultClipType: event.target.value as ClipType
                        })
                      }
                    >
                      {CLIP_TYPES.map((ct) => (
                        <option key={ct} value={ct}>
                          {CLIP_TYPE_LABELS[ct]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="ws-quality-mode">Default quality mode</label>
                    <select
                      id="ws-quality-mode"
                      className="input"
                      value={form.qualityMode}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          qualityMode: event.target.value as QualityMode
                        })
                      }
                    >
                      {QUALITY_MODES.map((qm) => (
                        <option key={qm} value={qm}>
                          {QUALITY_MODE_LABELS[qm]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid-2">
                  <div className="field">
                    <label htmlFor="ws-aspect-ratio">Framing / aspect ratio</label>
                    <select
                      id="ws-aspect-ratio"
                      className="input"
                      value={form.aspectRatio}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          aspectRatio: event.target.value as AspectRatio
                        })
                      }
                    >
                      {ASPECT_RATIOS.map((ar) => (
                        <option key={ar} value={ar}>
                          {ar}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="ws-language">Language</label>
                    <select
                      id="ws-language"
                      className="input"
                      value={form.language}
                      onChange={(event) => setForm({ ...form, language: event.target.value })}
                    >
                      {SUPPORTED_LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid-3">
                  <div className="field">
                    <label htmlFor="ws-duration-mode">Duration mode</label>
                    <select
                      id="ws-duration-mode"
                      className="input"
                      value={form.durationMode}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          durationMode: event.target.value as DurationMode
                        })
                      }
                    >
                      {DURATION_MODES.map((dm) => (
                        <option key={dm} value={dm}>
                          {dm === "auto" ? "Auto" : "Custom"}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="ws-duration-min">Min duration (sec)</label>
                    <input
                      id="ws-duration-min"
                      type="number"
                      min={5}
                      max={180}
                      className="input"
                      value={form.durationMinSec}
                      onChange={(event) =>
                        setForm({ ...form, durationMinSec: Number(event.target.value) || 5 })
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="ws-duration-max">Max duration (sec)</label>
                    <input
                      id="ws-duration-max"
                      type="number"
                      min={5}
                      max={180}
                      className="input"
                      value={form.durationMaxSec}
                      onChange={(event) =>
                        setForm({ ...form, durationMaxSec: Number(event.target.value) || 60 })
                      }
                    />
                  </div>
                </div>

                <div className="kv-list" style={{ marginTop: 0 }}>
                  <label className="kv-item toggle-item">
                    <input
                      type="checkbox"
                      checked={form.autoHook}
                      onChange={(event) =>
                        setForm({ ...form, autoHook: event.target.checked })
                      }
                    />
                    <span>Auto Hook ({form.autoHook ? "On" : "Off"})</span>
                  </label>
                  <label className="kv-item toggle-item">
                    <input
                      type="checkbox"
                      checked={form.smartReframing}
                      onChange={(event) =>
                        setForm({ ...form, smartReframing: event.target.checked })
                      }
                    />
                    <span>Smart Reframing ({form.smartReframing ? "On" : "Off"})</span>
                  </label>
                  <label className="kv-item toggle-item">
                    <input
                      type="checkbox"
                      checked={form.aiMusic}
                      onChange={(event) =>
                        setForm({ ...form, aiMusic: event.target.checked })
                      }
                    />
                    <span>AI Music ({form.aiMusic ? "On" : "Off"})</span>
                  </label>
                  <label className="kv-item toggle-item">
                    <input
                      type="checkbox"
                      checked={form.splitScreenEnabled}
                      onChange={(event) =>
                        setForm({ ...form, splitScreenEnabled: event.target.checked })
                      }
                    />
                    <span>
                      Background / Split-screen ({form.splitScreenEnabled ? "On" : "Off"})
                    </span>
                  </label>
                </div>

                {form.splitScreenEnabled ? (
                  <div className="grid-2">
                    <div className="field">
                      <label htmlFor="ws-split-preset">Split-screen preset</label>
                      <select
                        id="ws-split-preset"
                        className="input"
                        value={form.splitScreenPreset}
                        onChange={(event) =>
                          setForm({ ...form, splitScreenPreset: event.target.value })
                        }
                      >
                        {SPLIT_SCREEN_PRESETS.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="ws-split-ratio">Split ratio</label>
                      <select
                        id="ws-split-ratio"
                        className="input"
                        value={form.splitRatio}
                        onChange={(event) =>
                          setForm({ ...form, splitRatio: event.target.value })
                        }
                      >
                        {SPLIT_RATIOS.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ) : null}

                <div className="card-subtle stack-sm">
                  <strong style={{ fontSize: "0.875rem" }}>Posting schedule preferences</strong>
                  <div className="grid-2">
                    <div className="field">
                      <label htmlFor="ws-sched-tz">Timezone</label>
                      <input
                        id="ws-sched-tz"
                        type="text"
                        className="input"
                        value={form.scheduleTimezone}
                        onChange={(event) =>
                          setForm({ ...form, scheduleTimezone: event.target.value })
                        }
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="ws-sched-days">Preferred days</label>
                      <input
                        id="ws-sched-days"
                        type="text"
                        className="input"
                        placeholder="Mon, Wed, Fri"
                        value={form.scheduleDays}
                        onChange={(event) =>
                          setForm({ ...form, scheduleDays: event.target.value })
                        }
                      />
                    </div>
                  </div>
                  <div className="grid-2">
                    <div className="field">
                      <label htmlFor="ws-sched-times">Preferred times</label>
                      <input
                        id="ws-sched-times"
                        type="text"
                        className="input"
                        placeholder="11:30, 17:00"
                        value={form.scheduleTimes}
                        onChange={(event) =>
                          setForm({ ...form, scheduleTimes: event.target.value })
                        }
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="ws-sched-note">Cadence note</label>
                      <input
                        id="ws-sched-note"
                        type="text"
                        className="input"
                        placeholder="e.g. 3 Shorts + 2 Reels weekly"
                        value={form.scheduleCadenceNote}
                        onChange={(event) =>
                          setForm({ ...form, scheduleCadenceNote: event.target.value })
                        }
                      />
                    </div>
                  </div>
                </div>

                <LookPreview
                  aspectRatio={form.aspectRatio}
                  captionStyle={form.captionStyle}
                  fontFamily={form.fontFamily}
                  primaryColor={form.primaryColor}
                  accentColor={form.accentColor}
                  autoHook={form.autoHook}
                  smartReframing={form.smartReframing}
                  aiMusic={form.aiMusic}
                  splitScreenEnabled={form.splitScreenEnabled}
                  splitScreenPreset={form.splitScreenEnabled ? form.splitScreenPreset : null}
                  splitRatio={form.splitRatio}
                  workspaceName={form.name || "New Workspace"}
                  sourceTitle={form.creatorName ? `Client: ${form.creatorName}` : null}
                />

                <div className="row-between">
                  {createMode && selectedOverview ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => selectWorkspaceForEdit(selectedOverview.workspace)}
                    >
                      Cancel
                    </button>
                  ) : (
                    <span className="muted" style={{ fontSize: "0.8125rem" }}>
                      Changes prefill Configure automatically for this workspace.
                    </span>
                  )}
                  <button
                    type="submit"
                    className="btn btn-primary"
                    data-testid={createMode ? "create-workspace-btn" : "save-workspace-btn"}
                    disabled={busyKey === "save_ws"}
                  >
                    {busyKey === "save_ws"
                      ? "Saving..."
                      : createMode
                        ? "Create workspace"
                        : "Save workspace defaults"}
                  </button>
                </div>
              </form>

              {/* Named Configure Presets for selected workspace */}
              {selectedOverview ? (
                <section className="card stack-md" data-testid="workspace-presets-panel">
                  <div className="row-between">
                    <h2 style={{ margin: 0, fontSize: "1.125rem" }}>
                      Named Configure presets — {selectedOverview.workspace.name}
                    </h2>
                    <span className="badge">
                      {selectedOverview.presets.length} preset
                      {selectedOverview.presets.length === 1 ? "" : "s"}
                    </span>
                  </div>

                  <form className="source-url-form" onSubmit={handleCreatePreset}>
                    <div className="field" style={{ flex: "1 1 240px" }}>
                      <label htmlFor="new-preset-name">Save current form settings as preset</label>
                      <input
                        id="new-preset-name"
                        type="text"
                        className="input"
                        placeholder="e.g. Punchy Shorts Hook"
                        value={presetName}
                        onChange={(event) => setPresetName(event.target.value)}
                        required
                      />
                    </div>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      data-testid="create-preset-btn"
                      style={{ alignSelf: "flex-end" }}
                      disabled={busyKey === "create_preset"}
                    >
                      Save preset
                    </button>
                  </form>

                  {selectedOverview.presets.length > 0 ? (
                    <div className="stack-sm">
                      {selectedOverview.presets.map((preset) => (
                        <div
                          key={preset.id}
                          className="row-between card-subtle"
                          data-testid={`preset-item-${preset.id}`}
                        >
                          <div className="stack-sm" style={{ gap: "2px" }}>
                            <strong>{preset.name}</strong>
                            <span className="muted" style={{ fontSize: "0.8125rem" }}>
                              {CLIP_TYPE_LABELS[preset.config.clipType]} · {preset.config.aspectRatio} ·{" "}
                              {QUALITY_MODE_LABELS[preset.config.qualityMode]} ·{" "}
                              {preset.config.captionStyle}
                            </span>
                          </div>
                          <div style={{ display: "flex", gap: "8px" }}>
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              data-testid={`apply-preset-${preset.id}`}
                              disabled={busyKey === `apply_preset_${preset.id}`}
                              onClick={() =>
                                void handleApplyPreset(
                                  selectedOverview.workspace.id,
                                  preset.id
                                )
                              }
                            >
                              Apply to workspace
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              data-testid={`delete-preset-${preset.id}`}
                              disabled={busyKey === `del_preset_${preset.id}`}
                              onClick={() =>
                                void handleDeletePreset(
                                  selectedOverview.workspace.id,
                                  preset.id
                                )
                              }
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                      No named presets yet. Save multiple presets per client to switch formats
                      in one click on Configure.
                    </p>
                  )}
                </section>
              ) : null}
            </div>
          </div>
        )}

        {isOwner ? (
          <section className="card stack-sm" data-testid="account-deletion-section">
            <div className="row-between">
              <div className="stack-sm" style={{ gap: "4px" }}>
                <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>Delete account</h2>
                <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                  Permanently delete this account, all workspaces, sources, clips, billing
                  records, and all associated team member identities.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="delete-account-btn"
                onClick={() => {
                  setDeleteAccountConfirm("");
                  setDeleteAccountOpen(true);
                }}
              >
                Delete account
              </button>
            </div>
          </section>
        ) : null}
      </div>

      {deleteAccountOpen ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-account-modal-title"
          data-testid="delete-account-modal"
        >
          <div className="card paywall-dialog stack-md">
            <div className="stack-sm">
              <span className="badge badge-warn">Permanent action</span>
              <h2 id="delete-account-modal-title" style={{ margin: 0, fontSize: "1.375rem" }}>
                Delete your Virality account?
              </h2>
              <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                This permanently purges your account, workspaces, footage, clips, and team
                seats. Type <strong>DELETE</strong> to confirm.
              </p>
            </div>
            <div className="field">
              <label htmlFor="delete-account-confirm-input">Confirmation</label>
              <input
                id="delete-account-confirm-input"
                type="text"
                className="input"
                placeholder="DELETE"
                value={deleteAccountConfirm}
                onChange={(event) => setDeleteAccountConfirm(event.target.value)}
              />
            </div>
            <div className="row-between" style={{ gap: "10px", justifyContent: "flex-end" }}>
              <button
                type="button"
                className="btn"
                data-testid="cancel-delete-account-btn"
                disabled={busyKey === "delete_account"}
                onClick={() => setDeleteAccountOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="confirm-delete-account-btn"
                disabled={
                  busyKey === "delete_account" ||
                  deleteAccountConfirm.trim().toUpperCase() !== "DELETE"
                }
                onClick={() => void handleDeleteAccount()}
              >
                {busyKey === "delete_account" ? "Deleting..." : "Delete account permanently"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}
