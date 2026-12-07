import { useCallback, useEffect, useState } from "react";
import { formatRetentionRemaining } from "../../shared/retention.js";
import {
  APPROVAL_STATUSES,
  type ApprovalStatus,
  type BoardClipDto,
  type BoardResponseDto,
  type PaywallFeature
} from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { AutoGenerateProposalBanner } from "../components/AutoGenerateProposalBanner.js";
import { ContextualPaywall } from "../components/ContextualPaywall.js";
import {
  DeleteConfirmationModal,
  type DeleteTarget
} from "../components/DeleteConfirmationModal.js";
import { PublishClipModal } from "../components/PublishClipModal.js";
import { PageHeader } from "../components/layout/index.js";
import {
  Banner,
  EmptyState,
  HardwareChassis,
  Icon,
  LoadingChassis,
  RecessedWell,
  Select,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "../components/ui/index.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import "./review-board.css";

const STATUS_LABELS: Record<ApprovalStatus, string> = {
  ready: "Ready",
  needs_review: "Needs Review",
  approved: "Approved",
  scheduled: "Scheduled",
  published: "Published"
};

function statusBadgeVariant(status: ApprovalStatus): "lime" | "info" | "neutral" {
  if (status === "published" || status === "approved") {
    return "lime";
  }
  if (status === "scheduled") {
    return "info";
  }
  return "neutral";
}

function statusLedTone(status: ApprovalStatus): "lime" | "info" | "muted" {
  if (status === "published" || status === "approved") {
    return "lime";
  }
  if (status === "scheduled") {
    return "info";
  }
  return "muted";
}

function countForStatus(board: BoardResponseDto, status: ApprovalStatus): number {
  switch (status) {
    case "ready":
      return board.counts.ready;
    case "needs_review":
      return board.counts.needsReview;
    case "approved":
      return board.counts.approved;
    case "scheduled":
      return board.counts.scheduled;
    case "published":
      return board.counts.published;
  }
}

export function ApprovalBoardPage() {
  const { session } = useAuth();
  const ws = session?.activeWorkspace;

  const [board, setBoard] = useState<BoardResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ApprovalStatus | "all">("all");

  const [publishingClipId, setPublishingClipId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [paywallState, setPaywallState] = useState<{
    feature: PaywallFeature;
    projectId?: string;
  } | null>(null);

  const loadBoard = useCallback(async () => {
    if (!ws) return;
    setLoading(true);
    setError(null);
    try {
      const data = await api.getBoard({ workspaceId: ws.id });
      setBoard(data);
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to load Approval Board."
      );
    } finally {
      setLoading(false);
    }
  }, [ws?.id]);

  useEffect(() => {
    void loadBoard();
  }, [loadBoard]);

  if (!session || !ws) {
    return null;
  }

  const isTrialUser = session.user.plan === "free_trial";

  const handleStatusChange = async (clip: BoardClipDto, nextStatus: ApprovalStatus) => {
    setError(null);
    setActionNotice(null);
    try {
      await api.updateClipApproval(clip.id, nextStatus);
      await loadBoard();
      setActionNotice(`Moved "${clip.title}" to ${STATUS_LABELS[nextStatus]}.`);
    } catch (err: unknown) {
      if (
        err instanceof ApiClientError &&
        (err.code === "TRIAL_EXPIRED" || err.code === "CLIP_RETENTION_EXPIRED")
      ) {
        if (err.code === "TRIAL_EXPIRED") {
          setPaywallState({ feature: "expired", projectId: clip.projectId });
        } else {
          setError(err.message);
        }
      } else {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Could not update clip status."
        );
      }
    }
  };

  const handleOpenPublish = (clip: BoardClipDto) => {
    if (clip.isExpired) {
      if (isTrialUser) {
        setPaywallState({ feature: "expired", projectId: clip.projectId });
      } else {
        setError(
          "This clip exceeded its 90-day retention window and can no longer be published."
        );
      }
      return;
    }
    if (isTrialUser) {
      setPaywallState({ feature: "post", projectId: clip.projectId });
      return;
    }
    setPublishingClipId(clip.id);
  };

  const ytConn = board?.socialConnections.find((c) => c.platform === "youtube");
  const igConn = board?.socialConnections.find((c) => c.platform === "instagram");
  const visibleStatuses =
    statusFilter === "all" ? APPROVAL_STATUSES : ([statusFilter] as const);

  return (
    <AppShell>
      <div className="sv-stack-lg sv-board-page">
        <PageHeader
          eyebrow="Publishing Pipeline"
          title="Operations Approval Board"
          description={
            <>
              Manage clips across Ready, Needs Review, Approved, Scheduled, and Published for{" "}
              <strong>{ws.name}</strong>.
            </>
          }
          actions={
            <>
              <SkeuoButton to="/app/workspaces" variant="tab" size="sm">
                <Icon name="workspaces" size={15} />
                <span>Manage destinations</span>
              </SkeuoButton>
              <SkeuoButton to="/app/configure" variant="lime" size="sm">
                <Icon name="add" size={15} />
                <span>Add video &amp; configure</span>
              </SkeuoButton>
            </>
          }
        />

        {/* Active Workspace Social Destination Labels */}
        <HardwareChassis
          as="section"
          showScrews
          screwSize="sm"
          className="sv-card-pad sv-board-destination-banner"
          data-testid="board-destinations-banner"
        >
          <div className="sv-stack-xs" style={{ minWidth: 0 }}>
            <Typography variant="label-md" tone="muted">
              Active Workspace Publishing Destinations
            </Typography>
            <div className="sv-cluster" style={{ gap: "8px" }}>
              <Typography as="strong" variant="title-md" tone="default">
                {ws.name}
              </Typography>
              {ws.creatorName ? (
                <SkeuoBadge variant="well" size="sm">
                  {ws.creatorName}
                </SkeuoBadge>
              ) : null}
            </div>
          </div>

          <div className="sv-cluster" style={{ gap: "10px" }}>
            <SkeuoBadge
              variant={ytConn ? "lime" : "neutral"}
              size="sm"
              data-testid="board-dest-youtube"
            >
              <StatusLed size={7} tone={ytConn ? "lime" : "muted"} />
              <span>
                YouTube Shorts:{" "}
                {ytConn
                  ? `${ytConn.accountLabel} (${ytConn.handle})`
                  : "Not connected (connects on Publish)"}
              </span>
            </SkeuoBadge>
            <SkeuoBadge
              variant={igConn ? "lime" : "neutral"}
              size="sm"
              data-testid="board-dest-instagram"
            >
              <StatusLed size={7} tone={igConn ? "lime" : "muted"} />
              <span>
                Instagram Reels:{" "}
                {igConn
                  ? `${igConn.accountLabel} (${igConn.handle})`
                  : "Not connected (connects on Publish)"}
              </span>
            </SkeuoBadge>
          </div>
        </HardwareChassis>

        {board ? (
          <AutoGenerateProposalBanner
            workspace={board.workspace}
            onUpdated={() => void loadBoard()}
          />
        ) : null}

        {error ? (
          <Banner tone="danger" role="alert">
            {error}
          </Banner>
        ) : null}

        {actionNotice ? (
          <Banner tone="lime">{actionNotice}</Banner>
        ) : null}

        {loading && !board ? (
          <LoadingChassis label="Loading Approval Board..." />
        ) : board ? (
          <>
            {/* Status Filter Bar */}
            <RecessedWell
              className="sv-board-filter-bar"
              data-testid="board-status-filters"
            >
              <SkeuoButton
                variant={statusFilter === "all" ? "tab-active" : "tab"}
                size="sm"
                data-testid="board-filter-all"
                onClick={() => setStatusFilter("all")}
              >
                All ({board.counts.totalClips})
              </SkeuoButton>
              {APPROVAL_STATUSES.map((status) => (
                <SkeuoButton
                  key={status}
                  variant={statusFilter === status ? "tab-active" : "tab"}
                  size="sm"
                  data-testid={`board-filter-${status}`}
                  onClick={() => setStatusFilter(status)}
                >
                  {STATUS_LABELS[status]} ({countForStatus(board, status)})
                </SkeuoButton>
              ))}
            </RecessedWell>

            {board.clips.length === 0 ? (
              <EmptyState
                icon="movie"
                testId="board-empty-state"
                title={`No clips in ${ws.name} yet`}
                description="Add a video, run moment discovery, and render clips to track approvals and publish to YouTube Shorts & Instagram Reels."
                action={
                  <SkeuoButton to="/app/configure" variant="lime" size="sm">
                    Add video &amp; configure
                  </SkeuoButton>
                }
              />
            ) : (
              <div className="sv-stack-md">
                {visibleStatuses.map((status) => {
                  const groupClips = board.clips.filter(
                    (clip) => clip.approvalStatus === status
                  );
                  return (
                    <HardwareChassis
                      as="section"
                      key={status}
                      className="sv-card-pad sv-stack-sm"
                      data-testid={`board-group-${status}`}
                    >
                      <div className="sv-row-between" style={{ gap: "12px" }}>
                        <div className="sv-cluster" style={{ gap: "8px" }}>
                          <StatusLed size={8} tone={statusLedTone(status)} />
                          <Typography as="h2" variant="title-md" tone="default">
                            {STATUS_LABELS[status]}
                          </Typography>
                        </div>
                        <SkeuoBadge variant="well" size="sm">
                          {groupClips.length}
                        </SkeuoBadge>
                      </div>

                      {groupClips.length === 0 ? (
                        <Typography
                          as="p"
                          variant="body-md"
                          tone="muted"
                          style={{ fontSize: "14px", lineHeight: "20px" }}
                        >
                          No clips in {STATUS_LABELS[status]}.
                        </Typography>
                      ) : (
                        <div className="sv-board-clips-grid">
                          {groupClips.map((clip) => (
                            <article
                              key={clip.id}
                              className="skeuo-well sv-well-pad sv-stack-sm sv-board-clip-card"
                              data-testid={`board-clip-${clip.id}`}
                            >
                              <div className="sv-stack-sm">
                                <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "8px" }}>
                                  <SkeuoBadge variant={statusBadgeVariant(status)} size="sm">
                                    <StatusLed size={7} tone={statusLedTone(status)} />
                                    <span>{STATUS_LABELS[clip.approvalStatus]}</span>
                                  </SkeuoBadge>
                                  <div className="sv-cluster" style={{ gap: "6px" }}>
                                    {clip.retentionExpiresAt || clip.isExpired ? (
                                      <SkeuoBadge
                                        variant={clip.isExpired ? "warning" : "neutral"}
                                        size="sm"
                                        data-testid={`board-clip-retention-${clip.id}`}
                                      >
                                        {clip.isExpired
                                          ? "Expired"
                                          : `Clips: ${formatRetentionRemaining({
                                              isExpired: clip.isExpired,
                                              remainingDays: clip.remainingDays,
                                              remainingHours: clip.remainingHours,
                                              isTrial: isTrialUser
                                            })}`}
                                      </SkeuoBadge>
                                    ) : null}
                                    <SkeuoBadge variant="chassis" size="sm">
                                      {clip.durationSec}s · {clip.resolution}
                                      {clip.watermarked ? " · Watermarked" : ""}
                                    </SkeuoBadge>
                                  </div>
                                </div>

                                <div className="sv-stack-xs">
                                  <Typography as="strong" variant="title-md" tone="default">
                                    {clip.title}
                                  </Typography>
                                  <Typography
                                    variant="body-md"
                                    tone="muted"
                                    style={{ fontSize: "13px", lineHeight: "18px" }}
                                  >
                                    Project: {clip.projectTitle}
                                  </Typography>
                                </div>

                                {clip.publishJobs.length > 0 ? (
                                  <div className="sv-stack-xs">
                                    {clip.publishJobs.map((pj) => (
                                      <HardwareChassis
                                        key={pj.id}
                                        className="sv-row-between"
                                        style={{
                                          padding: "6px 10px",
                                          borderRadius: "var(--sv-radius-sm)",
                                          flexWrap: "wrap",
                                          gap: "6px"
                                        }}
                                      >
                                        <Typography variant="label-sm" tone="default">
                                          {pj.platform === "youtube"
                                            ? "YouTube Shorts"
                                            : "Instagram Reels"}{" "}
                                          ({pj.destinationLabel})
                                        </Typography>
                                        <Typography variant="label-sm" tone="lime" tabularNums>
                                          {pj.status === "scheduled" && pj.scheduledFor
                                            ? `Scheduled · ${pj.scheduledFor.slice(0, 16).replace("T", " ")} UTC`
                                            : `Published · ${pj.externalPostId ?? ""}`}
                                        </Typography>
                                      </HardwareChassis>
                                    ))}
                                  </div>
                                ) : null}
                              </div>

                              <div
                                className="sv-row-between"
                                style={{ flexWrap: "wrap", gap: "10px", marginTop: "auto" }}
                              >
                                <label className="sv-board-status-label">
                                  <Typography variant="label-sm" tone="muted">
                                    Status
                                  </Typography>
                                  <Select
                                    aria-label={`Status for ${clip.title}`}
                                    className="sv-board-status-select"
                                    data-testid={`board-status-select-${clip.id}`}
                                    value={clip.approvalStatus}
                                    onChange={(event) =>
                                      void handleStatusChange(
                                        clip,
                                        event.target.value as ApprovalStatus
                                      )
                                    }
                                    options={APPROVAL_STATUSES.map((opt) => ({
                                      value: opt,
                                      label: STATUS_LABELS[opt]
                                    }))}
                                  />
                                </label>

                                <div className="sv-cluster" style={{ gap: "6px" }}>
                                  <SkeuoButton
                                    to={`/app/projects/${clip.projectId}`}
                                    variant="tab"
                                    size="sm"
                                  >
                                    Review
                                  </SkeuoButton>
                                  <SkeuoButton
                                    variant="lime"
                                    size="sm"
                                    data-testid={`board-publish-btn-${clip.id}`}
                                    disabled={clip.renderStatus !== "ready" || (clip.isExpired && !isTrialUser)}
                                    onClick={() => handleOpenPublish(clip)}
                                  >
                                    {clip.isExpired && !isTrialUser ? "Expired" : "Publish"}
                                  </SkeuoButton>
                                  <SkeuoButton
                                    variant="danger"
                                    size="sm"
                                    data-testid={`board-delete-clip-btn-${clip.id}`}
                                    onClick={() =>
                                      setDeleteTarget({
                                        kind: "clip",
                                        id: clip.id,
                                        title: clip.title
                                      })
                                    }
                                  >
                                    Delete
                                  </SkeuoButton>
                                </div>
                              </div>
                            </article>
                          ))}
                        </div>
                      )}
                    </HardwareChassis>
                  );
                })}
              </div>
            )}
          </>
        ) : null}
      </div>

      <PublishClipModal
        clipId={publishingClipId}
        onClose={() => setPublishingClipId(null)}
        onPublished={(result) => {
          setActionNotice(
            result.mode === "schedule"
              ? `Scheduled "${result.clip.title}" for publishing.`
              : `Published "${result.clip.title}" to ${result.publishJobs
                  .map((j) => j.destinationLabel)
                  .join(" & ")}.`
          );
          void loadBoard();
        }}
      />

      <ContextualPaywall
        feature={paywallState?.feature ?? null}
        projectId={paywallState?.projectId}
        onClose={() => setPaywallState(null)}
      />

      <DeleteConfirmationModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={({ target, preservedPublishedPostsCount }) => {
          setDeleteTarget(null);
          setActionNotice(
            preservedPublishedPostsCount > 0
              ? `Deleted clip "${target.title}" from Virality. ${preservedPublishedPostsCount} already-published social post(s) remain untouched.`
              : `Deleted clip "${target.title}" from Virality.`
          );
          void loadBoard();
        }}
      />
    </AppShell>
  );
}
