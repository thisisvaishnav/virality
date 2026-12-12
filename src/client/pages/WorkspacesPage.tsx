import { useCallback, useEffect, useState, type FormEvent } from "react";
import type {
  SocialPlatform,
  WorkspaceDto,
  WorkspaceLimitsDto,
  WorkspaceOverviewItemDto,
  WorkspaceSeatSummaryDto
} from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { PageHeader } from "../components/layout/index.js";
import {
  Banner,
  Icon,
  LoadingChassis,
  SkeuoButton
} from "../components/ui/index.js";
import {
  AccountDeletionSection,
  AccountSeatsCard,
  WorkspaceBrandKitForm,
  WorkspaceCapacityCard,
  WorkspacePresetsPanel,
  WorkspaceRosterList,
  buildPresetConfig,
  buildWorkspacePayload,
  emptyWorkspaceForm,
  formFromWorkspace,
  type WorkspaceFormState
} from "../components/workspaces/index.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { useProviderAvailability } from "../lib/provider-availability.js";
import { useLocation } from "../lib/router.js";
import { clearStoredPendingSource } from "../lib/pending-source.js";
import { navigate } from "../lib/router.js";
import "./workspaces-billing.css";

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiClientError ? err.message : fallback;
}

/**
 * Multi-client Workspaces management surface: brand kits, defaults, named Configure
 * presets, credential-safe duplication, plan workspace/seat enforcement, and trial prep.
 */
export function WorkspacesPage() {
  const { session, refreshSession, switchWorkspace, logout } = useAuth();
  const { search } = useLocation();
  const providers = useProviderAvailability();

  const [overviews, setOverviews] = useState<WorkspaceOverviewItemDto[]>([]);
  const [limits, setLimits] = useState<WorkspaceLimitsDto | null>(null);
  const [seats, setSeats] = useState<WorkspaceSeatSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  // Start in Create mode by default so trial Accounts can prepare a new workspace in one step
  const [createMode, setCreateMode] = useState(true);
  const [form, setForm] = useState<WorkspaceFormState>(emptyWorkspaceForm);
  const [busyKey, setBusyKey] = useState<string | null>(null);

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
        setError(getErrorMessage(err, "Could not load workspaces."));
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

  const hasSelectedWorkspace = Boolean(selectedOverview);
  useEffect(() => {
    if (hasSelectedWorkspace && new URLSearchParams(search).get("view") === "templates") {
      document.getElementById("workspace-templates")?.scrollIntoView({ block: "start" });
    }
  }, [hasSelectedWorkspace, search]);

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

    const payload = buildWorkspacePayload(form);

    try {
      if (createMode) {
        const res = await api.createWorkspace({ ...payload, activate: true });
        setCreateMode(false);
        setSelectedWorkspaceId(res.workspace.id);
        setForm(formFromWorkspace(res.workspace));
        await refreshSession();
        await loadWorkspaces(res.workspace.id);
        setNotice(
          `Created workspace "${res.workspace.name}" and switched active context.`
        );
      } else if (selectedOverview) {
        const res = await api.updateWorkspace(selectedOverview.workspace.id, payload);
        setForm(formFromWorkspace(res.workspace));
        await refreshSession();
        await loadWorkspaces(res.workspace.id);
        setNotice(`Saved brand kit & defaults for "${res.workspace.name}".`);
      }
    } catch (err: unknown) {
      setError(getErrorMessage(err, "Could not save workspace."));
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
      setError(getErrorMessage(err, "Could not duplicate workspace."));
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
      setError(getErrorMessage(err, "Could not delete workspace."));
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
      setError(getErrorMessage(err, "Could not switch workspace."));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreatePreset = async (name: string): Promise<boolean> => {
    if (!selectedOverview) {
      return false;
    }
    setError(null);
    setNotice(null);
    setBusyKey("create_preset");
    try {
      const res = await api.createWorkspacePreset(selectedOverview.workspace.id, {
        name,
        config: buildPresetConfig(form)
      });
      await loadWorkspaces(selectedOverview.workspace.id);
      setNotice(`Saved Configure preset "${res.preset.name}".`);
      return true;
    } catch (err: unknown) {
      setError(getErrorMessage(err, "Could not save preset."));
      return false;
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
      setNotice(
        `Applied preset "${res.preset.name}" to workspace "${res.workspace.name}".`
      );
    } catch (err: unknown) {
      setError(getErrorMessage(err, "Could not apply preset."));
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
      setError(getErrorMessage(err, "Could not delete preset."));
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
      setError(getErrorMessage(err, "Could not connect social account."));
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
      setError(getErrorMessage(err, "Could not disconnect social account."));
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddSeat = async (email: string, name?: string): Promise<boolean> => {
    setError(null);
    setNotice(null);
    setBusyKey("add_seat");
    try {
      const res = await api.addTeamSeat({ email, name });
      setSeats(res.summary);
      setNotice(
        `Added Member ${res.seat.email} (${res.summary.usedSeats}/${res.summary.totalSeats} seats).`
      );
      return true;
    } catch (err: unknown) {
      setError(getErrorMessage(err, "Could not add Seat."));
      return false;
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
      setNotice(`Removed Member (${res.summary.usedSeats}/${res.summary.totalSeats} seats).`);
    } catch (err: unknown) {
      setError(getErrorMessage(err, "Could not remove Seat."));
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
      setError(getErrorMessage(err, "Could not resend invite."));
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
      setError(getErrorMessage(err, "Could not purchase extra seat."));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteAccount = async (confirmationText: string) => {
    setError(null);
    setBusyKey("delete_account");
    try {
      await api.deleteAccount(confirmationText);
      clearStoredPendingSource();
      await logout();
      navigate("/", { replace: true });
    } catch (err: unknown) {
      setError(getErrorMessage(err, "Could not delete account."));
    } finally {
      setBusyKey(null);
    }
  };

  if (!session) {
    return null;
  }

  const isOwner = session.actor.isOwner;

  return (
    <AppShell dashboard settingsPage>
      <div className="sv-stack-lg sv-studio-settings">
        <PageHeader
          eyebrow="Workspace Management"
          title="Client Workspaces & Brand Kits"
          description="Manage client workspaces, brand kits, and saved clip presets."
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

        {loading ? (
          <LoadingChassis label="Loading client workspaces..." />
        ) : (
          <div className="sv-wb-workspaces-layout">
            <WorkspaceRosterList
              overviews={overviews}
              activeWorkspaceId={session.activeWorkspace.id}
              selectedWorkspaceId={selectedWorkspaceId}
              createMode={createMode}
              isOwner={isOwner}
              busyKey={busyKey}
              onSwitchWorkspace={(ws) => void handleSwitchWorkspace(ws)}
              onSelectWorkspace={selectWorkspaceForEdit}
              onDuplicateWorkspace={(ws) => void handleDuplicate(ws)}
              onDeleteWorkspace={(ws) => void handleDeleteWorkspace(ws)}
              canConnectSocial={providers?.socialPublishing === true}
              onConnectSocial={(ws, platform) =>
                void handleConnectSocial(ws, platform)
              }
              onDisconnectSocial={(ws, platform) =>
                void handleDisconnectSocial(ws, platform)
              }
            />

            <div className="sv-stack-lg">
              <WorkspaceBrandKitForm
                form={form}
                createMode={createMode}
                selectedWorkspace={selectedOverview?.workspace ?? null}
                saving={busyKey === "save_ws"}
                onChange={setForm}
                onSubmit={handleSaveWorkspace}
                onCancelCreate={selectWorkspaceForEdit}
              />

              {selectedOverview ? (
                <div id="workspace-templates" className="sv-workspace-templates-anchor">
                <WorkspacePresetsPanel
                  overview={selectedOverview}
                  busyKey={busyKey}
                  onCreatePreset={handleCreatePreset}
                  onApplyPreset={(wsId, presetId) =>
                    void handleApplyPreset(wsId, presetId)
                  }
                  onDeletePreset={(wsId, presetId) =>
                    void handleDeletePreset(wsId, presetId)
                  }
                />
                </div>
              ) : null}
            </div>
          </div>
        )}

        {limits ? (
          <div className="sv-grid-2 sv-wb-account-cards" data-testid="workspaces-capacity-panel">
            <WorkspaceCapacityCard limits={limits} isOwner={isOwner} />
            <AccountSeatsCard
              seats={seats}
              isOwner={isOwner}
              busyKey={busyKey}
              onAddSeat={handleAddSeat}
              onRemoveSeat={(seatId) => void handleRemoveSeat(seatId)}
              onResendInvite={(seatId) => void handleResendInvite(seatId)}
              canBuyExtraSeat={providers?.billing === true}
              onBuyExtraSeat={() => void handleBuyExtraSeat()}
            />
          </div>
        ) : null}

        {isOwner ? (
          <AccountDeletionSection
            deleting={busyKey === "delete_account"}
            onConfirmDelete={handleDeleteAccount}
          />
        ) : null}
      </div>
    </AppShell>
  );
}
