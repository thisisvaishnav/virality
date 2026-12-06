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
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link } from "../lib/router.js";

const STATUS_LABELS: Record<ApprovalStatus, string> = {
  ready: "Ready",
  needs_review: "Needs Review",
  approved: "Approved",
  scheduled: "Scheduled",
  published: "Published"
};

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
      <div className="stack-lg">
        <div className="row-between">
          <div className="stack-sm">
            <h1 style={{ margin: 0, fontSize: "1.875rem" }}>Operations Approval Board</h1>
            <p className="muted" style={{ margin: 0 }}>
              Manage clips across Ready, Needs Review, Approved, Scheduled, and Published for{" "}
              <strong>{ws.name}</strong>.
            </p>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <Link to="/app/workspaces" className="btn btn-sm">
              Manage destinations
            </Link>
            <Link to="/app/configure" className="btn btn-primary btn-sm">
              Add video &amp; configure
            </Link>
          </div>
        </div>

        {/* Active Workspace Social Destination Labels */}
        <section
          className="card destination-banner"
          data-testid="board-destinations-banner"
        >
          <div className="stack-sm" style={{ gap: "2px" }}>
            <span className="kv-label">Active Workspace Publishing Destinations</span>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <strong>{ws.name}</strong>
              {ws.creatorName ? <span className="badge">{ws.creatorName}</span> : null}
            </div>
          </div>

          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center" }}>
            <span
              className={`badge ${ytConn ? "badge-lime" : ""}`}
              data-testid="board-dest-youtube"
            >
              YouTube Shorts:{" "}
              {ytConn
                ? `${ytConn.accountLabel} (${ytConn.handle})`
                : "Not connected (connects on Publish)"}
            </span>
            <span
              className={`badge ${igConn ? "badge-lime" : ""}`}
              data-testid="board-dest-instagram"
            >
              Instagram Reels:{" "}
              {igConn
                ? `${igConn.accountLabel} (${igConn.handle})`
                : "Not connected (connects on Publish)"}
            </span>
          </div>
        </section>

        {board ? (
          <AutoGenerateProposalBanner
            workspace={board.workspace}
            onUpdated={() => void loadBoard()}
          />
        ) : null}

        {error ? (
          <p className="error-text" style={{ margin: 0 }}>
            {error}
          </p>
        ) : null}

        {actionNotice ? (
          <div className="card-subtle" style={{ borderColor: "rgba(197, 250, 82, 0.4)" }}>
            <span style={{ fontSize: "0.875rem", color: "var(--lime)" }}>{actionNotice}</span>
          </div>
        ) : null}

        {loading && !board ? (
          <p className="muted">Loading Approval Board...</p>
        ) : board ? (
          <>
            {/* Status Filter Bar */}
            <div className="board-filter-bar" data-testid="board-status-filters">
              <button
                type="button"
                className={`btn btn-sm ${statusFilter === "all" ? "btn-primary" : ""}`}
                data-testid="board-filter-all"
                onClick={() => setStatusFilter("all")}
              >
                All ({board.counts.totalClips})
              </button>
              {APPROVAL_STATUSES.map((status) => (
                <button
                  key={status}
                  type="button"
                  className={`btn btn-sm ${statusFilter === status ? "btn-primary" : ""}`}
                  data-testid={`board-filter-${status}`}
                  onClick={() => setStatusFilter(status)}
                >
                  {STATUS_LABELS[status]} ({countForStatus(board, status)})
                </button>
              ))}
            </div>

            {board.clips.length === 0 ? (
              <section className="card stack-sm" data-testid="board-empty-state">
                <h2 style={{ margin: 0, fontSize: "1.125rem" }}>
                  No clips in {ws.name} yet
                </h2>
                <p className="muted" style={{ margin: 0 }}>
                  Add a video, run moment discovery, and render clips to track approvals and
                  publish to YouTube Shorts &amp; Instagram Reels.
                </p>
                <Link
                  to="/app/configure"
                  className="btn btn-primary btn-sm"
                  style={{ alignSelf: "flex-start" }}
                >
                  Add video &amp; configure
                </Link>
              </section>
            ) : (
              <div className="board-groups-stack">
                {visibleStatuses.map((status) => {
                  const groupClips = board.clips.filter(
                    (clip) => clip.approvalStatus === status
                  );
                  return (
                    <section
                      key={status}
                      className="card stack-sm"
                      data-testid={`board-group-${status}`}
                    >
                      <div className="row-between">
                        <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>
                          {STATUS_LABELS[status]}
                        </h2>
                        <span className="badge">{groupClips.length}</span>
                      </div>

                      {groupClips.length === 0 ? (
                        <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                          No clips in {STATUS_LABELS[status]}.
                        </p>
                      ) : (
                        <div className="board-clips-grid">
                          {groupClips.map((clip) => (
                            <article
                              key={clip.id}
                              className="card-subtle stack-sm"
                              data-testid={`board-clip-${clip.id}`}
                            >
                              <div className="row-between">
                                <span
                                  className={`badge ${
                                    status === "published" || status === "approved"
                                      ? "badge-lime"
                                      : ""
                                  }`}
                                >
                                  {STATUS_LABELS[clip.approvalStatus]}
                                </span>
                                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                                  {(clip.retentionExpiresAt || clip.isExpired) ? (
                                    <span
                                      className={`badge ${clip.isExpired ? "badge-warn" : ""}`}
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
                                    </span>
                                  ) : null}
                                  <span className="badge">
                                    {clip.durationSec}s · {clip.resolution}
                                    {clip.watermarked ? " · Watermarked" : ""}
                                  </span>
                                </div>
                              </div>

                              <div className="stack-sm" style={{ gap: "2px" }}>
                                <strong>{clip.title}</strong>
                                <span className="muted" style={{ fontSize: "0.8125rem" }}>
                                  Project: {clip.projectTitle}
                                </span>
                              </div>

                              {clip.publishJobs.length > 0 ? (
                                <div className="stack-sm" style={{ gap: "4px" }}>
                                  {clip.publishJobs.map((pj) => (
                                    <div
                                      key={pj.id}
                                      className="badge"
                                      style={{ justifyContent: "space-between" }}
                                    >
                                      <span>
                                        {pj.platform === "youtube"
                                          ? "YouTube Shorts"
                                          : "Instagram Reels"}{" "}
                                        ({pj.destinationLabel})
                                      </span>
                                      <span>
                                        {pj.status === "scheduled" && pj.scheduledFor
                                          ? `Scheduled · ${pj.scheduledFor.slice(0, 16).replace("T", " ")} UTC`
                                          : `Published · ${pj.externalPostId ?? ""}`}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              ) : null}

                              <div className="row-between" style={{ marginTop: "auto" }}>
                                <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "0.8125rem" }}>
                                  <span className="muted">Status</span>
                                  <select
                                    aria-label={`Status for ${clip.title}`}
                                    className="input"
                                    style={{ padding: "4px 8px", width: "auto" }}
                                    data-testid={`board-status-select-${clip.id}`}
                                    value={clip.approvalStatus}
                                    onChange={(event) =>
                                      void handleStatusChange(
                                        clip,
                                        event.target.value as ApprovalStatus
                                      )
                                    }
                                  >
                                    {APPROVAL_STATUSES.map((opt) => (
                                      <option key={opt} value={opt}>
                                        {STATUS_LABELS[opt]}
                                      </option>
                                    ))}
                                  </select>
                                </label>

                                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                                  <Link
                                    to={`/app/projects/${clip.projectId}`}
                                    className="btn btn-sm"
                                  >
                                    Review
                                  </Link>
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-sm"
                                    data-testid={`board-publish-btn-${clip.id}`}
                                    disabled={clip.renderStatus !== "ready" || (clip.isExpired && !isTrialUser)}
                                    onClick={() => handleOpenPublish(clip)}
                                  >
                                    {clip.isExpired && !isTrialUser ? "Expired" : "Publish"}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm"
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
                                  </button>
                                </div>
                              </div>
                            </article>
                          ))}
                        </div>
                      )}
                    </section>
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
