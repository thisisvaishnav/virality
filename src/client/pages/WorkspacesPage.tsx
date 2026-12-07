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
import { PageHeader } from "../components/layout/index.js";
import {
  Banner,
  Checkbox,
  Field,
  HardwareChassis,
  Icon,
  Input,
  LoadingChassis,
  Modal,
  RecessedWell,
  Select,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography,
  type SkeuoBadgeVariant,
  type StatusLedTone
} from "../components/ui/index.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { clearStoredPendingSource } from "../lib/pending-source.js";
import { navigate } from "../lib/router.js";
import "./workspaces-billing.css";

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

const SEAT_STATUS_META: Record<
  SeatStatus,
  { label: string; badgeVariant: SkeuoBadgeVariant; ledTone: StatusLedTone }
> = {
  active: { label: "Active", badgeVariant: "lime", ledTone: "lime" },
  invited: { label: "Invited (pending)", badgeVariant: "warning", ledTone: "warning" },
  suspended: { label: "Suspended", badgeVariant: "danger", ledTone: "danger" }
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
      <div className="sv-stack-lg">
        <PageHeader
          eyebrow="Workspace Administration"
          title="Client Workspaces & Brand Kits"
          description="Every client gets their own isolated setup, saved styles, named Configure presets, and credential-safe duplication—even to prepare before upgrading."
          actions={
            <SkeuoButton
              variant="lime"
              size="md"
              data-testid="new-workspace-btn"
              onClick={enterCreateMode}
            >
              <Icon name="add" size={16} />
              <span>New workspace</span>
            </SkeuoButton>
          }
        />

        {error ? (
          <Banner tone="danger" role="alert" testId="workspaces-error-banner">
            {error}
          </Banner>
        ) : null}

        {notice ? (
          <Banner tone="lime" testId="workspace-created-banner">
            {notice}
          </Banner>
        ) : null}

        {/* Plan Workspace & Team Seat Capacity */}
        {limits ? (
          <div className="sv-grid-2" data-testid="workspaces-capacity-panel">
            <HardwareChassis
              as="section"
              showScrews
              screwSize="sm"
              className="sv-card-pad sv-stack-sm"
            >
              <div className="sv-wb-row-between">
                <Typography as="h2" variant="title-lg" tone="default">
                  Workspace capacity
                </Typography>
                <SkeuoBadge
                  variant="lime"
                  size="sm"
                  className="sv-tabular"
                  data-testid="workspace-capacity-badge"
                >
                  {limits.enforcesCap
                    ? `${limits.usedWorkspaces}/${limits.maxWorkspaces} workspaces`
                    : `${limits.usedWorkspaces} prepared (Trial prep)`}
                </SkeuoBadge>
              </div>
              <Typography as="p" variant="body-md" tone="muted">
                {limits.plan === "free_trial"
                  ? "Free Trial includes 1 active Workspace and lets you prepare additional client setups before upgrading."
                  : `${PLANS[limits.plan].name} includes up to ${limits.maxWorkspaces} isolated client Workspaces.`}
              </Typography>
              {limits.enforcesCap && !limits.canCreateMore && isOwner ? (
                <RecessedWell className="sv-wb-list-item">
                  <Typography variant="label-sm" tone="muted" tabularNums>
                    Workspace limit reached ({limits.usedWorkspaces}/{limits.maxWorkspaces}).
                  </Typography>
                  <SkeuoButton to="/app/billing" variant="lime" size="sm">
                    Upgrade plan
                  </SkeuoButton>
                </RecessedWell>
              ) : null}
            </HardwareChassis>

            <HardwareChassis
              as="section"
              showScrews
              screwSize="sm"
              className="sv-card-pad sv-stack-sm"
              data-testid="workspaces-seat-panel"
            >
              <div className="sv-wb-row-between">
                <Typography as="h2" variant="title-lg" tone="default">
                  Team seats
                </Typography>
                {isOwner && seats ? (
                  <SkeuoBadge
                    variant="neutral"
                    size="sm"
                    className="sv-tabular"
                    data-testid="seat-capacity-badge"
                  >
                    {seats.usedSeats}/{seats.totalSeats} seats
                    {seats.extraSeats > 0
                      ? ` (${seats.includedSeats} + ${seats.extraSeats} add-on)`
                      : ""}
                  </SkeuoBadge>
                ) : null}
              </div>

              {isOwner && seats ? (
                <>
                  <div className="sv-stack-sm">
                    {seats.seats.map((seat) => {
                      const statusMeta = SEAT_STATUS_META[seat.status];
                      return (
                        <RecessedWell
                          key={seat.id}
                          className="sv-wb-list-item"
                          data-testid={`seat-row-${seat.id}`}
                        >
                          <div className="sv-stack-xs" style={{ minWidth: 0 }}>
                            <Typography variant="title-md" tone="default">
                              {seat.name}
                            </Typography>
                            <Typography
                              variant="label-sm"
                              tone="muted"
                              style={{ wordBreak: "break-all" }}
                            >
                              {seat.email}
                            </Typography>
                          </div>

                          <div className="sv-cluster" style={{ gap: "8px" }}>
                            {seat.isOwner ? (
                              <SkeuoBadge variant="lime" size="sm">
                                <StatusLed size={7} tone="lime" />
                                <span>Account Owner</span>
                              </SkeuoBadge>
                            ) : (
                              <>
                                <SkeuoBadge
                                  variant={statusMeta.badgeVariant}
                                  size="sm"
                                  data-testid={`seat-status-${seat.id}`}
                                >
                                  <StatusLed size={7} tone={statusMeta.ledTone} />
                                  <span>{statusMeta.label}</span>
                                </SkeuoBadge>
                                {seat.status === "invited" ? (
                                  <SkeuoButton
                                    variant="tab"
                                    size="sm"
                                    data-testid={`resend-seat-${seat.id}`}
                                    disabled={busyKey === `resend_seat_${seat.id}`}
                                    onClick={() => void handleResendInvite(seat.id)}
                                  >
                                    {busyKey === `resend_seat_${seat.id}`
                                      ? "Sending..."
                                      : "Resend invite"}
                                  </SkeuoButton>
                                ) : null}
                                <SkeuoButton
                                  variant="danger"
                                  size="sm"
                                  disabled={busyKey === `rem_seat_${seat.id}`}
                                  onClick={() => void handleRemoveSeat(seat.id)}
                                >
                                  Remove
                                </SkeuoButton>
                              </>
                            )}
                          </div>
                        </RecessedWell>
                      );
                    })}
                  </div>

                  <form className="sv-wb-inline-form" onSubmit={handleAddSeat}>
                    <div className="sv-wb-seat-email-field">
                      <Input
                        type="email"
                        aria-label="Team member email"
                        placeholder="teammate@agency.com"
                        value={seatEmail}
                        onChange={(event) => setSeatEmail(event.target.value)}
                        required
                      />
                    </div>
                    <div className="sv-wb-seat-name-field">
                      <Input
                        type="text"
                        aria-label="Team member name"
                        placeholder="Name (optional)"
                        value={seatName}
                        onChange={(event) => setSeatName(event.target.value)}
                      />
                    </div>
                    <SkeuoButton
                      type="submit"
                      variant="lime"
                      size="sm"
                      data-testid="add-seat-btn"
                      disabled={busyKey === "add_seat"}
                    >
                      Add seat
                    </SkeuoButton>
                  </form>

                  {seats.plan === "agency" ? (
                    <div className="sv-wb-row-between">
                      <Typography variant="label-sm" tone="muted" tabularNums>
                        Agency includes 3 seats. Extra seats are $29/mo each.
                      </Typography>
                      <SkeuoButton
                        variant="tab"
                        size="sm"
                        data-testid="buy-extra-seat-btn"
                        disabled={busyKey === "buy_extra_seat"}
                        onClick={() => void handleBuyExtraSeat()}
                      >
                        +1 extra seat ($29/mo)
                      </SkeuoButton>
                    </div>
                  ) : (
                    <div className="sv-wb-row-between">
                      <Typography variant="label-sm" tone="muted" tabularNums>
                        {PLANS[seats.plan].name} includes 1 seat. Agency unlocks 3 included seats
                        + add-on seat support.
                      </Typography>
                      <SkeuoButton to="/app/billing" variant="tab" size="sm">
                        Billing
                      </SkeuoButton>
                    </div>
                  )}
                </>
              ) : (
                <Banner
                  tone="info"
                  role="status"
                  testId="member-owner-controls-note"
                >
                  Account owner controls billing, seats, and workspace deletion.
                </Banner>
              )}
            </HardwareChassis>
          </div>
        ) : null}

        {loading ? (
          <LoadingChassis label="Loading client workspaces..." />
        ) : (
          <div className="sv-wb-workspaces-layout">
            {/* Left column: Workspace roster */}
            <div className="sv-stack-md" data-testid="workspaces-list-section">
              {overviews.map((item) => {
                const ws = item.workspace;
                const isActive = ws.id === session.activeWorkspace.id;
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
                    <div className="sv-wb-row-between">
                      <div className="sv-stack-xs" style={{ minWidth: 0 }}>
                        <div className="sv-cluster" style={{ gap: "8px" }}>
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
                      <div className="sv-cluster" style={{ gap: "6px" }}>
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
                      <div className="sv-wb-row-between">
                        <div className="sv-cluster" style={{ gap: "8px" }}>
                          <Typography variant="label-lg" tone="default">
                            <strong>YouTube Shorts:</strong>{" "}
                          </Typography>
                          {ytConn ? (
                            <SkeuoBadge variant="lime" size="sm">
                              <StatusLed size={7} tone="lime" />
                              <span>{ytConn.handle}</span>
                            </SkeuoBadge>
                          ) : (
                            <Typography variant="label-sm" tone="muted">
                              Disconnected
                            </Typography>
                          )}
                        </div>
                        {ytConn ? (
                          <SkeuoButton
                            variant="tab"
                            size="sm"
                            data-testid={`disconnect-yt-${ws.id}`}
                            disabled={busyKey === `disconn_${ws.id}_youtube`}
                            onClick={() => void handleDisconnectSocial(ws, "youtube")}
                          >
                            Disconnect YT
                          </SkeuoButton>
                        ) : (
                          <SkeuoButton
                            variant="tab"
                            size="sm"
                            data-testid={`connect-yt-${ws.id}`}
                            disabled={busyKey === `conn_${ws.id}_youtube`}
                            onClick={() => void handleConnectSocial(ws, "youtube")}
                          >
                            Connect YT
                          </SkeuoButton>
                        )}
                      </div>

                      <div className="sv-wb-row-between">
                        <div className="sv-cluster" style={{ gap: "8px" }}>
                          <Typography variant="label-lg" tone="default">
                            <strong>Instagram Reels:</strong>{" "}
                          </Typography>
                          {igConn ? (
                            <SkeuoBadge variant="lime" size="sm">
                              <StatusLed size={7} tone="lime" />
                              <span>{igConn.handle}</span>
                            </SkeuoBadge>
                          ) : (
                            <Typography variant="label-sm" tone="muted">
                              Disconnected
                            </Typography>
                          )}
                        </div>
                        {igConn ? (
                          <SkeuoButton
                            variant="tab"
                            size="sm"
                            data-testid={`disconnect-ig-${ws.id}`}
                            disabled={busyKey === `disconn_${ws.id}_instagram`}
                            onClick={() => void handleDisconnectSocial(ws, "instagram")}
                          >
                            Disconnect IG
                          </SkeuoButton>
                        ) : (
                          <SkeuoButton
                            variant="tab"
                            size="sm"
                            data-testid={`connect-ig-${ws.id}`}
                            disabled={busyKey === `conn_${ws.id}_instagram`}
                            onClick={() => void handleConnectSocial(ws, "instagram")}
                          >
                            Connect IG
                          </SkeuoButton>
                        )}
                      </div>
                    </RecessedWell>

                    <div className="sv-wb-row-between">
                      <Typography variant="label-sm" tone="muted" tabularNums>
                        {item.presets.length} preset{item.presets.length === 1 ? "" : "s"} ·{" "}
                        {item.counts.sources} source{item.counts.sources === 1 ? "" : "s"} ·{" "}
                        {item.counts.projects} project{item.counts.projects === 1 ? "" : "s"} ·{" "}
                        {item.counts.clips} clip{item.counts.clips === 1 ? "" : "s"}
                      </Typography>
                      <div className="sv-cluster" style={{ gap: "8px" }}>
                        {!isActive ? (
                          <SkeuoButton
                            variant="lime"
                            size="sm"
                            data-testid={`switch-ws-${ws.id}`}
                            disabled={busyKey === `switch_${ws.id}`}
                            onClick={() => void handleSwitchWorkspace(ws)}
                          >
                            Switch
                          </SkeuoButton>
                        ) : null}
                        <SkeuoButton
                          variant="tab"
                          size="sm"
                          data-testid={`edit-ws-${ws.id}`}
                          onClick={() => selectWorkspaceForEdit(ws)}
                        >
                          Edit
                        </SkeuoButton>
                        <SkeuoButton
                          variant="tab"
                          size="sm"
                          data-testid={`duplicate-ws-${ws.id}`}
                          disabled={busyKey === `dup_${ws.id}`}
                          onClick={() => void handleDuplicate(ws)}
                        >
                          {busyKey === `dup_${ws.id}` ? "Duplicating..." : "Duplicate"}
                        </SkeuoButton>
                        {isOwner && !ws.isDefault ? (
                          <SkeuoButton
                            variant="danger"
                            size="sm"
                            data-testid={`delete-ws-${ws.id}`}
                            disabled={busyKey === `del_${ws.id}`}
                            onClick={() => void handleDeleteWorkspace(ws)}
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

            {/* Right column: Workspace Brand Kit Editor + Named Presets */}
            <div className="sv-stack-lg">
              <HardwareChassis showScrews screwSize="sm" className="sv-card-pad">
                <form
                  className="sv-stack-md"
                  data-testid="workspace-editor-form"
                  onSubmit={handleSaveWorkspace}
                >
                  <div className="sv-wb-row-between">
                    <Typography as="h2" variant="title-lg" tone="default">
                      {createMode
                        ? "Create new client workspace"
                        : `Brand kit & defaults — ${selectedOverview?.workspace.name ?? ""}`}
                    </Typography>
                    {createMode ? (
                      <SkeuoBadge variant="lime" size="sm">
                        <StatusLed size={7} tone="lime" />
                        <span>New client setup</span>
                      </SkeuoBadge>
                    ) : null}
                  </div>

                  <div className="sv-grid-2">
                    <Field htmlFor="ws-name" label="Workspace name" required>
                      <Input
                        id="ws-name"
                        type="text"
                        placeholder="e.g. Alex Rivera Podcast"
                        value={form.name}
                        onChange={(event) => setForm({ ...form, name: event.target.value })}
                        required
                      />
                    </Field>
                    <Field htmlFor="ws-creator-name" label="Creator name">
                      <Input
                        id="ws-creator-name"
                        type="text"
                        placeholder="e.g. Alex Rivera"
                        value={form.creatorName}
                        onChange={(event) =>
                          setForm({ ...form, creatorName: event.target.value })
                        }
                      />
                    </Field>
                  </div>

                  <div className="sv-grid-2">
                    <Field htmlFor="ws-caption-style" label="Caption style">
                      <Select
                        id="ws-caption-style"
                        value={form.captionStyle}
                        onChange={(event) =>
                          setForm({ ...form, captionStyle: event.target.value })
                        }
                        options={CAPTION_STYLES.map((style) => ({
                          value: style.id,
                          label: style.label
                        }))}
                      />
                    </Field>
                    <Field htmlFor="ws-font-family" label="Font family">
                      <Select
                        id="ws-font-family"
                        value={form.fontFamily}
                        onChange={(event) =>
                          setForm({ ...form, fontFamily: event.target.value })
                        }
                        options={EDITOR_FONT_FAMILIES.map((font) => ({
                          value: font,
                          label: font
                        }))}
                      />
                    </Field>
                  </div>

                  <div className="sv-grid-2">
                    <Field htmlFor="ws-primary-color" label="Primary color">
                      <Input
                        id="ws-primary-color"
                        type="text"
                        value={form.primaryColor}
                        onChange={(event) =>
                          setForm({ ...form, primaryColor: event.target.value })
                        }
                      />
                    </Field>
                    <Field htmlFor="ws-accent-color" label="Accent color">
                      <Input
                        id="ws-accent-color"
                        type="text"
                        value={form.accentColor}
                        onChange={(event) =>
                          setForm({ ...form, accentColor: event.target.value })
                        }
                      />
                    </Field>
                  </div>

                  <div className="sv-grid-2">
                    <Field htmlFor="ws-logo-url" label="Logo / watermark URL">
                      <Input
                        id="ws-logo-url"
                        type="text"
                        placeholder="https://cdn.example.com/client-logo.png"
                        value={form.logoUrl}
                        onChange={(event) => setForm({ ...form, logoUrl: event.target.value })}
                      />
                    </Field>
                    <div style={{ alignSelf: "end" }}>
                      <Checkbox
                        label={`Workspace watermark (${form.watermarkEnabled ? "On" : "Off"})`}
                        checked={form.watermarkEnabled}
                        onChange={(event) =>
                          setForm({ ...form, watermarkEnabled: event.target.checked })
                        }
                      />
                    </div>
                  </div>

                  <div className="sv-grid-2">
                    <Field htmlFor="ws-clip-type" label="Default clip type">
                      <Select
                        id="ws-clip-type"
                        value={form.defaultClipType}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            defaultClipType: event.target.value as ClipType
                          })
                        }
                        options={CLIP_TYPES.map((ct) => ({
                          value: ct,
                          label: CLIP_TYPE_LABELS[ct]
                        }))}
                      />
                    </Field>
                    <Field htmlFor="ws-quality-mode" label="Default quality mode">
                      <Select
                        id="ws-quality-mode"
                        value={form.qualityMode}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            qualityMode: event.target.value as QualityMode
                          })
                        }
                        options={QUALITY_MODES.map((qm) => ({
                          value: qm,
                          label: QUALITY_MODE_LABELS[qm]
                        }))}
                      />
                    </Field>
                  </div>

                  <div className="sv-grid-2">
                    <Field htmlFor="ws-aspect-ratio" label="Framing / aspect ratio">
                      <Select
                        id="ws-aspect-ratio"
                        value={form.aspectRatio}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            aspectRatio: event.target.value as AspectRatio
                          })
                        }
                        options={ASPECT_RATIOS.map((ar) => ({
                          value: ar,
                          label: ar
                        }))}
                      />
                    </Field>
                    <Field htmlFor="ws-language" label="Language">
                      <Select
                        id="ws-language"
                        value={form.language}
                        onChange={(event) => setForm({ ...form, language: event.target.value })}
                        options={SUPPORTED_LANGUAGES.map((lang) => ({
                          value: lang.code,
                          label: lang.label
                        }))}
                      />
                    </Field>
                  </div>

                  <div className="sv-grid-3">
                    <Field htmlFor="ws-duration-mode" label="Duration mode">
                      <Select
                        id="ws-duration-mode"
                        value={form.durationMode}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            durationMode: event.target.value as DurationMode
                          })
                        }
                        options={DURATION_MODES.map((dm) => ({
                          value: dm,
                          label: dm === "auto" ? "Auto" : "Custom"
                        }))}
                      />
                    </Field>
                    <Field htmlFor="ws-duration-min" label="Min duration (sec)">
                      <Input
                        id="ws-duration-min"
                        type="number"
                        min={5}
                        max={180}
                        value={form.durationMinSec}
                        onChange={(event) =>
                          setForm({ ...form, durationMinSec: Number(event.target.value) || 5 })
                        }
                      />
                    </Field>
                    <Field htmlFor="ws-duration-max" label="Max duration (sec)">
                      <Input
                        id="ws-duration-max"
                        type="number"
                        min={5}
                        max={180}
                        value={form.durationMaxSec}
                        onChange={(event) =>
                          setForm({ ...form, durationMaxSec: Number(event.target.value) || 60 })
                        }
                      />
                    </Field>
                  </div>

                  <div className="sv-grid-2">
                    <Checkbox
                      label={`Auto Hook (${form.autoHook ? "On" : "Off"})`}
                      checked={form.autoHook}
                      onChange={(event) =>
                        setForm({ ...form, autoHook: event.target.checked })
                      }
                    />
                    <Checkbox
                      label={`Smart Reframing (${form.smartReframing ? "On" : "Off"})`}
                      checked={form.smartReframing}
                      onChange={(event) =>
                        setForm({ ...form, smartReframing: event.target.checked })
                      }
                    />
                    <Checkbox
                      label={`AI Music (${form.aiMusic ? "On" : "Off"})`}
                      checked={form.aiMusic}
                      onChange={(event) =>
                        setForm({ ...form, aiMusic: event.target.checked })
                      }
                    />
                    <Checkbox
                      label={`Background / Split-screen (${form.splitScreenEnabled ? "On" : "Off"})`}
                      checked={form.splitScreenEnabled}
                      onChange={(event) =>
                        setForm({ ...form, splitScreenEnabled: event.target.checked })
                      }
                    />
                  </div>

                  {form.splitScreenEnabled ? (
                    <div className="sv-grid-2">
                      <Field htmlFor="ws-split-preset" label="Split-screen preset">
                        <Select
                          id="ws-split-preset"
                          value={form.splitScreenPreset}
                          onChange={(event) =>
                            setForm({ ...form, splitScreenPreset: event.target.value })
                          }
                          options={SPLIT_SCREEN_PRESETS.map((p) => ({
                            value: p.id,
                            label: p.label
                          }))}
                        />
                      </Field>
                      <Field htmlFor="ws-split-ratio" label="Split ratio">
                        <Select
                          id="ws-split-ratio"
                          value={form.splitRatio}
                          onChange={(event) =>
                            setForm({ ...form, splitRatio: event.target.value })
                          }
                          options={SPLIT_RATIOS.map((r) => ({
                            value: r,
                            label: r
                          }))}
                        />
                      </Field>
                    </div>
                  ) : null}

                  <RecessedWell className="sv-well-pad sv-stack-sm">
                    <Typography variant="label-lg" tone="default">
                      Posting schedule preferences
                    </Typography>
                    <div className="sv-grid-2">
                      <Field htmlFor="ws-sched-tz" label="Timezone">
                        <Input
                          id="ws-sched-tz"
                          type="text"
                          value={form.scheduleTimezone}
                          onChange={(event) =>
                            setForm({ ...form, scheduleTimezone: event.target.value })
                          }
                        />
                      </Field>
                      <Field htmlFor="ws-sched-days" label="Preferred days">
                        <Input
                          id="ws-sched-days"
                          type="text"
                          placeholder="Mon, Wed, Fri"
                          value={form.scheduleDays}
                          onChange={(event) =>
                            setForm({ ...form, scheduleDays: event.target.value })
                          }
                        />
                      </Field>
                    </div>
                    <div className="sv-grid-2">
                      <Field htmlFor="ws-sched-times" label="Preferred times">
                        <Input
                          id="ws-sched-times"
                          type="text"
                          placeholder="11:30, 17:00"
                          value={form.scheduleTimes}
                          onChange={(event) =>
                            setForm({ ...form, scheduleTimes: event.target.value })
                          }
                        />
                      </Field>
                      <Field htmlFor="ws-sched-note" label="Cadence note">
                        <Input
                          id="ws-sched-note"
                          type="text"
                          placeholder="e.g. 3 Shorts + 2 Reels weekly"
                          value={form.scheduleCadenceNote}
                          onChange={(event) =>
                            setForm({ ...form, scheduleCadenceNote: event.target.value })
                          }
                        />
                      </Field>
                    </div>
                  </RecessedWell>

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

                  <div className="sv-wb-row-between">
                    {createMode && selectedOverview ? (
                      <SkeuoButton
                        variant="tab"
                        size="md"
                        onClick={() => selectWorkspaceForEdit(selectedOverview.workspace)}
                      >
                        Cancel
                      </SkeuoButton>
                    ) : (
                      <Typography variant="label-sm" tone="muted">
                        Changes prefill Configure automatically for this workspace.
                      </Typography>
                    )}
                    <SkeuoButton
                      type="submit"
                      variant="lime"
                      size="md"
                      data-testid={createMode ? "create-workspace-btn" : "save-workspace-btn"}
                      disabled={busyKey === "save_ws"}
                    >
                      {busyKey === "save_ws"
                        ? "Saving..."
                        : createMode
                          ? "Create workspace"
                          : "Save workspace defaults"}
                    </SkeuoButton>
                  </div>
                </form>
              </HardwareChassis>

              {/* Named Configure Presets for selected workspace */}
              {selectedOverview ? (
                <HardwareChassis
                  as="section"
                  showScrews
                  screwSize="sm"
                  className="sv-card-pad sv-stack-md"
                  data-testid="workspace-presets-panel"
                >
                  <div className="sv-wb-row-between">
                    <Typography as="h2" variant="title-lg" tone="default">
                      Named Configure presets — {selectedOverview.workspace.name}
                    </Typography>
                    <SkeuoBadge variant="neutral" size="sm" className="sv-tabular">
                      {selectedOverview.presets.length} preset
                      {selectedOverview.presets.length === 1 ? "" : "s"}
                    </SkeuoBadge>
                  </div>

                  <form className="sv-wb-inline-form" onSubmit={handleCreatePreset}>
                    <Field
                      htmlFor="new-preset-name"
                      label="Save current form settings as preset"
                      className="sv-wb-preset-field"
                    >
                      <Input
                        id="new-preset-name"
                        type="text"
                        placeholder="e.g. Punchy Shorts Hook"
                        value={presetName}
                        onChange={(event) => setPresetName(event.target.value)}
                        required
                      />
                    </Field>
                    <SkeuoButton
                      type="submit"
                      variant="lime"
                      size="md"
                      data-testid="create-preset-btn"
                      disabled={busyKey === "create_preset"}
                    >
                      Save preset
                    </SkeuoButton>
                  </form>

                  {selectedOverview.presets.length > 0 ? (
                    <div className="sv-stack-sm">
                      {selectedOverview.presets.map((preset) => (
                        <RecessedWell
                          key={preset.id}
                          className="sv-wb-list-item"
                          data-testid={`preset-item-${preset.id}`}
                        >
                          <div className="sv-stack-xs" style={{ minWidth: 0 }}>
                            <Typography variant="title-md" tone="default">
                              {preset.name}
                            </Typography>
                            <Typography variant="label-sm" tone="muted">
                              {CLIP_TYPE_LABELS[preset.config.clipType]} ·{" "}
                              {preset.config.aspectRatio} ·{" "}
                              {QUALITY_MODE_LABELS[preset.config.qualityMode]} ·{" "}
                              {preset.config.captionStyle}
                            </Typography>
                          </div>
                          <div className="sv-cluster" style={{ gap: "8px" }}>
                            <SkeuoButton
                              variant="lime"
                              size="sm"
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
                            </SkeuoButton>
                            <SkeuoButton
                              variant="danger"
                              size="sm"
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
                            </SkeuoButton>
                          </div>
                        </RecessedWell>
                      ))}
                    </div>
                  ) : (
                    <Typography as="p" variant="body-md" tone="muted">
                      No named presets yet. Save multiple presets per client to switch formats
                      in one click on Configure.
                    </Typography>
                  )}
                </HardwareChassis>
              ) : null}
            </div>
          </div>
        )}

        {isOwner ? (
          <HardwareChassis
            as="section"
            showScrews
            screwSize="sm"
            className="sv-card-pad sv-stack-sm"
            data-testid="account-deletion-section"
          >
            <div className="sv-wb-row-between">
              <div className="sv-stack-xs" style={{ minWidth: 0, flex: "1 1 280px" }}>
                <Typography as="h2" variant="title-lg" tone="default">
                  Delete Account
                </Typography>
                <Typography as="p" variant="body-md" tone="muted">
                  Permanently delete this Account, all Workspaces, sources, clips, billing
                  records, and all associated Member Identities.
                </Typography>
              </div>
              <SkeuoButton
                variant="danger"
                size="sm"
                data-testid="delete-account-btn"
                onClick={() => {
                  setDeleteAccountConfirm("");
                  setDeleteAccountOpen(true);
                }}
              >
                <Icon name="delete" size={14} />
                <span>Delete account</span>
              </SkeuoButton>
            </div>
          </HardwareChassis>
        ) : null}
      </div>

      <Modal
        open={deleteAccountOpen}
        onClose={() => setDeleteAccountOpen(false)}
        closeDisabled={busyKey === "delete_account"}
        size="sm"
        showScrews
        testId="delete-account-modal"
        titleId="delete-account-modal-title"
        eyebrow={
          <SkeuoBadge variant="danger" size="sm">
            <StatusLed size={7} tone="danger" />
            <span>Permanent action</span>
          </SkeuoBadge>
        }
        title="Delete your Virality Account?"
        subtitle={
          <>
            This permanently purges your Account, Workspaces, footage, clips, and Seats.
            Type <strong>DELETE</strong> to confirm.
          </>
        }
        footer={
          <>
            <SkeuoButton
              variant="tab"
              size="md"
              data-testid="cancel-delete-account-btn"
              disabled={busyKey === "delete_account"}
              onClick={() => setDeleteAccountOpen(false)}
            >
              Cancel
            </SkeuoButton>
            <SkeuoButton
              variant="danger"
              size="md"
              data-testid="confirm-delete-account-btn"
              disabled={
                busyKey === "delete_account" ||
                deleteAccountConfirm.trim().toUpperCase() !== "DELETE"
              }
              onClick={() => void handleDeleteAccount()}
            >
              <Icon name="delete" size={15} />
              <span>
                {busyKey === "delete_account" ? "Deleting..." : "Delete account permanently"}
              </span>
            </SkeuoButton>
          </>
        }
      >
        <Field htmlFor="delete-account-confirm-input" label="Confirmation">
          <Input
            id="delete-account-confirm-input"
            type="text"
            placeholder="DELETE"
            value={deleteAccountConfirm}
            onChange={(event) => setDeleteAccountConfirm(event.target.value)}
          />
        </Field>
      </Modal>
    </AppShell>
  );
}
