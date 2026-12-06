import { useEffect, useState, type FormEvent } from "react";
import { formatRetentionRemaining } from "../../shared/retention.js";
import {
  CLIP_TYPE_LABELS,
  QUALITY_MODE_LABELS,
  type CandidateMomentDto,
  type ClipDto,
  type PaywallFeature,
  type ProjectClipsResultDto,
  type ProjectMomentsResultDto
} from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { ClipEditorPanel } from "../components/ClipEditorPanel.js";
import { ContextualPaywall } from "../components/ContextualPaywall.js";
import {
  DeleteConfirmationModal,
  type DeleteTarget
} from "../components/DeleteConfirmationModal.js";
import { PublishClipModal } from "../components/PublishClipModal.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { Link, navigate } from "../lib/router.js";

function formatSeconds(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatStrengthLabel(label: CandidateMomentDto["strengthLabel"]): string {
  if (label === "strong") return "Strong";
  if (label === "medium") return "Medium";
  return "Weak";
}

function ScoreBreakdownDrawer({
  moment,
  scoringNote
}: {
  moment: CandidateMomentDto;
  scoringNote: string;
}) {
  const factors: Array<{ label: string; value: number }> = [
    { label: "Hook", value: moment.subScores.hook },
    { label: "Retention", value: moment.subScores.retention },
    { label: "Emotion", value: moment.subScores.emotion },
    { label: "Clarity", value: moment.subScores.clarity },
    { label: "Trend Relevance", value: moment.subScores.trendRelevance }
  ];

  return (
    <div className="score-breakdown-drawer" data-testid={`score-breakdown-${moment.id}`}>
      <p className="muted" style={{ margin: "0 0 10px", fontSize: "0.8125rem" }}>
        {scoringNote}
      </p>
      <div className="score-bars-list">
        {factors.map((factor) => (
          <div key={factor.label} className="score-bar-row">
            <span className="score-bar-label">{factor.label}</span>
            <div className="score-bar-track" aria-hidden="true">
              <div
                className="score-bar-fill"
                style={{ width: `${Math.max(0, Math.min(100, factor.value))}%` }}
              />
            </div>
            <span className="score-bar-value">{factor.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ProjectReviewPage({ projectId }: { projectId: string }) {
  const { session, refreshSession } = useAuth();
  const [data, setData] = useState<ProjectMomentsResultDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [paywallFeature, setPaywallFeature] = useState<PaywallFeature | null>(null);

  const [activeMomentId, setActiveMomentId] = useState<string | null>(null);
  const [expandedScores, setExpandedScores] = useState<Record<string, boolean>>({});
  const [showWeaker, setShowWeaker] = useState(false);

  const [editStartSec, setEditStartSec] = useState<number>(0);
  const [editEndSec, setEditEndSec] = useState<number>(0);
  const [savingBoundaries, setSavingBoundaries] = useState(false);

  const [topNInput, setTopNInput] = useState<number>(3);
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const [previewSec, setPreviewSec] = useState<number>(0);

  const [clipsData, setClipsData] = useState<ProjectClipsResultDto | null>(null);
  const [startingRender, setStartingRender] = useState(false);
  const [editingClipId, setEditingClipId] = useState<string | null>(null);
  const [publishingClipId, setPublishingClipId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);

  const loadMoments = async () => {
    setLoading(true);
    setError(null);
    try {
      const [result, clipsResult] = await Promise.all([
        api.getProjectMoments(projectId),
        api.getProjectClips(projectId)
      ]);
      void refreshSession();
      setData(result);
      setClipsData(clipsResult);
      const firstMoment = result.moments[0] ?? result.weakerMoments[0] ?? null;
      setActiveMomentId(firstMoment?.id ?? null);
      if (result.moments.length > 0) {
        setTopNInput((prev) =>
          Math.max(1, Math.min(result.moments.length, prev || 3))
        );
      }
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to load moment analysis."
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadMoments();
  }, [projectId]);

  const hasPendingRenders = Boolean(
    clipsData && (clipsData.summary.queued > 0 || clipsData.summary.rendering > 0)
  );

  useEffect(() => {
    if (!hasPendingRenders) {
      return;
    }
    const timer = window.setInterval(() => {
      void api
        .getProjectClips(projectId)
        .then((res) => setClipsData(res))
        .catch(() => {
          // Ignore transient polling errors
        });
    }, 200);
    return () => window.clearInterval(timer);
  }, [hasPendingRenders, projectId]);

  const allDisplayMoments = [
    ...(data?.moments ?? []),
    ...(showWeaker ? (data?.weakerMoments ?? []) : [])
  ];
  const activeMoment =
    allDisplayMoments.find((m) => m.id === activeMomentId) ??
    data?.moments[0] ??
    (showWeaker ? data?.weakerMoments[0] : undefined) ??
    null;

  useEffect(() => {
    if (!activeMoment) {
      return;
    }
    setEditStartSec(activeMoment.startSec);
    setEditEndSec(activeMoment.endSec);
    setIsPlayingPreview(false);
    setPreviewSec(activeMoment.startSec);
  }, [activeMoment?.id, activeMoment?.startSec, activeMoment?.endSec]);

  useEffect(() => {
    if (!isPlayingPreview || !activeMoment) {
      return;
    }
    const timer = window.setInterval(() => {
      setPreviewSec((prev) => {
        if (prev + 1 >= activeMoment.endSec) {
          setIsPlayingPreview(false);
          return activeMoment.startSec;
        }
        return prev + 1;
      });
    }, 500);
    return () => window.clearInterval(timer);
  }, [isPlayingPreview, activeMoment]);

  const replaceMoment = (updated: CandidateMomentDto) => {
    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        moments: prev.moments.map((m) => (m.id === updated.id ? updated : m)),
        weakerMoments: prev.weakerMoments.map((m) =>
          m.id === updated.id ? updated : m
        )
      };
    });
  };

  const isTrialUser = session?.user.plan === "free_trial";
  const isExpired = Boolean(data?.project.isExpired || data?.project.status === "expired");

  const handleToggleSelect = async (moment: CandidateMomentDto) => {
    if (isExpired) {
      setPaywallFeature("expired");
      return;
    }
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await api.updateMoment(projectId, moment.id, {
        selected: !moment.selected
      });
      replaceMoment(res.moment);
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.code === "TRIAL_EXPIRED") {
        setPaywallFeature("expired");
      } else {
        setActionError(
          err instanceof ApiClientError ? err.message : "Could not update selection."
        );
      }
    }
  };

  const handleAcceptSuggestedFix = async (moment: CandidateMomentDto) => {
    if (isExpired) {
      setPaywallFeature("expired");
      return;
    }
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await api.updateMoment(projectId, moment.id, {
        applySuggestedFix: true
      });
      replaceMoment(res.moment);
      setActionNotice(
        `Applied suggested trim for "${res.moment.summary}" (${formatSeconds(
          res.moment.startSec
        )} – ${formatSeconds(res.moment.endSec)}).`
      );
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.code === "TRIAL_EXPIRED") {
        setPaywallFeature("expired");
      } else {
        setActionError(
          err instanceof ApiClientError ? err.message : "Could not apply suggested trim."
        );
      }
    }
  };

  const handleSaveBoundaries = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeMoment) return;
    if (isExpired) {
      setPaywallFeature("expired");
      return;
    }
    setSavingBoundaries(true);
    setActionError(null);
    setActionNotice(null);

    try {
      const res = await api.updateMoment(projectId, activeMoment.id, {
        startSec: editStartSec,
        endSec: editEndSec
      });
      replaceMoment(res.moment);
      setActionNotice(
        `Updated boundaries for "${res.moment.summary}" to ${formatSeconds(
          res.moment.startSec
        )} – ${formatSeconds(res.moment.endSec)}.`
      );
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.code === "TRIAL_EXPIRED") {
        setPaywallFeature("expired");
      } else {
        setActionError(
          err instanceof ApiClientError ? err.message : "Invalid clip boundaries."
        );
      }
    } finally {
      setSavingBoundaries(false);
    }
  };

  const handleBulkSelect = async (action: "select" | "reject", ids: string[]) => {
    if (ids.length === 0) return;
    if (isExpired) {
      setPaywallFeature("expired");
      return;
    }
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await api.bulkUpdateMoments(projectId, { action, momentIds: ids });
      setData((prev) =>
        prev ? { ...prev, moments: res.moments, weakerMoments: res.weakerMoments } : prev
      );
      setActionNotice(
        action === "select"
          ? `Selected ${res.selectedCount} moments.`
          : `Updated selection (${res.selectedCount} selected).`
      );
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.code === "TRIAL_EXPIRED") {
        setPaywallFeature("expired");
      } else {
        setActionError(
          err instanceof ApiClientError ? err.message : "Bulk update failed."
        );
      }
    }
  };

  const handleGenerateTopN = async () => {
    if (!data || data.moments.length === 0) return;
    if (isExpired) {
      setPaywallFeature("expired");
      return;
    }
    const maxCap = Math.min(data.qualityFraming.maxClipsCeiling, data.moments.length);
    const clampedN = Math.max(1, Math.min(maxCap, topNInput));
    setActionError(null);
    setActionNotice(null);
    setStartingRender(true);
    try {
      const res = await api.bulkUpdateMoments(projectId, {
        action: "generate_top_n",
        topN: clampedN
      });
      setData((prev) =>
        prev ? { ...prev, moments: res.moments, weakerMoments: res.weakerMoments } : prev
      );
      const renderRes = await api.renderProjectClips(projectId, { topN: clampedN });
      setClipsData(renderRes);
      setActionNotice(
        `Rendering top ${res.selectedCount} ranked clip${
          res.selectedCount === 1 ? "" : "s"
        } progressively.`
      );
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.code === "TRIAL_EXPIRED") {
        setPaywallFeature("expired");
      } else {
        setActionError(
          err instanceof ApiClientError ? err.message : "Generate top N failed."
        );
      }
    } finally {
      setStartingRender(false);
    }
  };

  const handleRenderSelected = async () => {
    if (!data) return;
    if (isExpired) {
      setPaywallFeature("expired");
      return;
    }
    const chosenIds = [
      ...data.moments.filter((m) => m.selected),
      ...data.weakerMoments.filter((m) => m.selected)
    ].map((m) => m.id);
    if (chosenIds.length === 0) return;

    setActionError(null);
    setActionNotice(null);
    setStartingRender(true);
    try {
      const renderRes = await api.renderProjectClips(projectId, {
        momentIds: chosenIds
      });
      setClipsData(renderRes);
      setActionNotice(
        `Started progressive rendering for ${chosenIds.length} selected clip${
          chosenIds.length === 1 ? "" : "s"
        }.`
      );
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.code === "TRIAL_EXPIRED") {
        setPaywallFeature("expired");
      } else {
        setActionError(
          err instanceof ApiClientError ? err.message : "Could not start rendering."
        );
      }
    } finally {
      setStartingRender(false);
    }
  };

  const handleRetryClip = async (clipId: string) => {
    if (isExpired) {
      setPaywallFeature("expired");
      return;
    }
    setActionError(null);
    try {
      await api.retryClip(clipId);
      const refreshed = await api.getProjectClips(projectId);
      setClipsData(refreshed);
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.code === "TRIAL_EXPIRED") {
        setPaywallFeature("expired");
      } else {
        setActionError(
          err instanceof ApiClientError ? err.message : "Could not retry clip render."
        );
      }
    }
  };

  const handleClipUpdated = (updated: ClipDto) => {
    setClipsData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        clips: prev.clips.map((c) => (c.id === updated.id ? updated : c))
      };
    });
  };

  if (loading) {
    return (
      <AppShell>
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            Loading discovered moments...
          </p>
        </div>
      </AppShell>
    );
  }

  if (error || !data) {
    return (
      <AppShell>
        <div className="card stack-md">
          <div className="error-banner" role="alert">
            {error ?? "Project not found."}
          </div>
          <Link to="/app/configure" className="btn btn-primary" style={{ alignSelf: "flex-start" }}>
            Back to Configure
          </Link>
        </div>
      </AppShell>
    );
  }

  const { project, source, config, moments, weakerMoments, qualityFraming, transcriptCues } =
    data;
  const totalDuration = Math.max(1, source.durationSec || config.timeframeEndSec || 1);
  const selectedMoments = moments.filter((m) => m.selected);
  const selectedWeaker = weakerMoments.filter((m) => m.selected);
  const totalSelectedCount = selectedMoments.length + selectedWeaker.length;

  const renderMomentCard = (moment: CandidateMomentDto) => {
    const isActive = activeMoment?.id === moment.id;
    const isBreakdownOpen = Boolean(expandedScores[moment.id]);
    const hasSuggestedTrim =
      moment.fixConfidence === "low" &&
      moment.suggestedStartSec !== null &&
      moment.suggestedEndSec !== null;

    return (
      <article
        key={moment.id}
        className={`card moment-card ${isActive ? "moment-card-active" : ""}`}
        data-testid={`moment-card-${moment.rankOrder}`}
      >
        <div className="moment-card-top">
          <div className="moment-card-left">
            <label className="moment-checkbox-label">
              <input
                type="checkbox"
                checked={moment.selected}
                aria-label={`Select moment #${moment.rankOrder}: ${moment.summary}`}
                onChange={() => void handleToggleSelect(moment)}
              />
              <span className="badge">#{moment.rankOrder}</span>
            </label>
            <button
              type="button"
              className="moment-title-btn"
              onClick={() => setActiveMomentId(moment.id)}
            >
              <strong>{moment.summary}</strong>
            </button>
          </div>

          <div className="moment-score-cluster">
            <span
              className={`strength-badge strength-${moment.strengthLabel}`}
              data-testid={`strength-badge-${moment.rankOrder}`}
            >
              {formatStrengthLabel(moment.strengthLabel)}
            </span>
            <span
              className="score-pill"
              data-testid={`viral-potential-${moment.rankOrder}`}
              title="Viral Potential score"
            >
              Viral Potential {moment.overallScore}
            </span>
          </div>
        </div>

        <div className="moment-meta-row">
          <span className="ranked-meta">
            {formatSeconds(moment.startSec)} – {formatSeconds(moment.endSec)} ·{" "}
            {moment.predictedLengthSec}s predicted
          </span>
          {moment.autoFixed && moment.fixConfidence === "high" ? (
            <span className="badge badge-lime" data-testid={`auto-fixed-badge-${moment.rankOrder}`}>
              Auto-trimmed
            </span>
          ) : null}
          {hasSuggestedTrim ? (
            <span className="badge badge-amber" data-testid={`suggested-trim-badge-${moment.rankOrder}`}>
              Suggested trim
            </span>
          ) : null}
          {moment.weakTraitWarning ? (
            <span className="badge badge-warn" data-testid={`weak-trait-warning-${moment.rankOrder}`}>
              {moment.weakTraitWarning}
            </span>
          ) : null}
        </div>

        <p style={{ margin: 0, fontSize: "0.9375rem" }}>{moment.oneLineReason}</p>

        {moment.fixNote ? (
          <p className="muted" style={{ margin: 0, fontSize: "0.8125rem" }}>
            {moment.fixNote}
          </p>
        ) : null}

        <div className="moment-card-actions">
          <button
            type="button"
            className="btn btn-sm"
            aria-expanded={isBreakdownOpen}
            onClick={() =>
              setExpandedScores((prev) => ({
                ...prev,
                [moment.id]: !prev[moment.id]
              }))
            }
          >
            Why this clip works
          </button>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setActiveMomentId(moment.id)}
          >
            Preview &amp; trim
          </button>

          {hasSuggestedTrim ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid={`accept-suggested-trim-${moment.rankOrder}`}
              onClick={() => void handleAcceptSuggestedFix(moment)}
            >
              Accept suggested trim ({formatSeconds(moment.suggestedStartSec!)}–
              {formatSeconds(moment.suggestedEndSec!)})
            </button>
          ) : null}
        </div>

        {isBreakdownOpen ? (
          <ScoreBreakdownDrawer
            moment={moment}
            scoringNote={qualityFraming.scoringNote}
          />
        ) : null}
      </article>
    );
  };

  return (
    <AppShell>
      <div className="stack-lg">
        {/* Header & Quality Ceiling Framing */}
        <div className="row-between">
          <div className="stack-sm">
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <span className="badge badge-lime">{qualityFraming.headline}</span>
              <span className="badge">{CLIP_TYPE_LABELS[config.clipType]}</span>
              <span className="badge">{QUALITY_MODE_LABELS[config.qualityMode]}</span>
              {!project.isTrial ? (
                <>
                  <span
                    className={`badge ${
                      source.status === "deleted" ||
                      source.status === "expired" ||
                      project.isSourceExpired
                        ? "badge-warn"
                        : ""
                    }`}
                    data-testid="project-source-retention"
                  >
                    Source:{" "}
                    {source.status === "deleted"
                      ? "Deleted"
                      : source.status === "expired" || project.isSourceExpired
                      ? "Expired"
                      : formatRetentionRemaining({
                          isExpired: false,
                          remainingDays: project.sourceRemainingDays,
                          remainingHours: project.sourceRemainingHours
                        }) ?? "30d left"}
                  </span>
                  {project.clipRetentionExpiresAt || (clipsData && clipsData.clips.length > 0) ? (
                    <span
                      className={`badge ${project.isClipExpired ? "badge-warn" : ""}`}
                      data-testid="project-clip-retention"
                    >
                      Clips:{" "}
                      {project.isClipExpired
                        ? "Expired"
                        : formatRetentionRemaining({
                            isExpired: false,
                            remainingDays: project.clipRemainingDays,
                            remainingHours: project.clipRemainingHours
                          }) ?? "90d left"}
                    </span>
                  ) : null}
                </>
              ) : (
                <span
                  className={`badge ${isExpired ? "badge-warn" : ""}`}
                  data-testid="project-trial-retention"
                >
                  Trial:{" "}
                  {isExpired
                    ? "Expired (24h)"
                    : formatRetentionRemaining({
                        isExpired: false,
                        remainingDays: project.sourceRemainingDays,
                        remainingHours: project.sourceRemainingHours,
                        isTrial: true
                      }) ?? "24h left"}
                </span>
              )}
              {isExpired && isTrialUser ? (
                <span className="badge badge-warn" data-testid="project-expired-status">
                  Expired (24h trial ended)
                </span>
              ) : null}
            </div>
            <h1 style={{ margin: 0, fontSize: "1.75rem" }}>
              Moment Review — {project.title}
            </h1>
            <p className="muted" style={{ margin: 0 }}>
              {moments.length > 0
                ? isTrialUser
                  ? `Showing ${moments.length} diverse trial moment${
                      moments.length === 1 ? "" : "s"
                    } (up to 3 clips, never padded · 720p watermarked · 24h retention).`
                  : `Showing ${moments.length} quality moment${
                      moments.length === 1 ? "" : "s"
                    } (up to 20 quality clips, never padded · 30d source / 90d clip retention).`
                : "Zero moments met the active quality bar for this run."}
            </p>
          </div>

          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
            {source.status !== "expired" && source.status !== "deleted" ? (
              <Link to={`/app/configure?projectId=${project.id}`} className="btn">
                Adjust settings in Configure
              </Link>
            ) : null}
            {source.status !== "deleted" ? (
              <button
                type="button"
                className="btn"
                data-testid="delete-source-btn"
                onClick={() =>
                  setDeleteTarget({
                    kind: "source",
                    id: source.id,
                    title: source.title
                  })
                }
              >
                Delete source
              </button>
            ) : null}
            <button
              type="button"
              className="btn"
              data-testid="delete-project-btn"
              onClick={() =>
                setDeleteTarget({
                  kind: "project",
                  id: project.id,
                  title: project.title
                })
              }
            >
              Delete project
            </button>
          </div>
        </div>

        {isExpired && isTrialUser ? (
          <div className="error-banner stack-sm" data-testid="expired-project-banner" role="status">
            <div className="row-between">
              <strong>Trial expired after 24 hours — project actions are locked</strong>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <Link to="/app/workspaces" className="btn btn-sm">
                  Prepare workspaces
                </Link>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  data-testid="expired-banner-upgrade-btn"
                  onClick={() => setPaywallFeature("expired")}
                >
                  Upgrade to restore
                </button>
              </div>
            </div>
            <span>
              Your discovered moments and clip summaries remain visible. Editing, rendering,
              downloading, and publishing require an active Pro or Agency plan.
            </span>
          </div>
        ) : null}

        {!isTrialUser && (source.status === "expired" || project.isSourceExpired) ? (
          <div className="error-banner stack-sm" data-testid="source-expired-banner" role="status">
            <strong>Source retention (30 days) has ended</strong>
            <span>
              New analysis and reruns on this source are blocked, while unexpired clips remain
              accessible for download and publishing up to 90 days.
            </span>
          </div>
        ) : null}

        {source.status === "deleted" ? (
          <div className="error-banner stack-sm" data-testid="source-deleted-banner" role="status">
            <strong>Source asset deleted</strong>
            <span>
              The source video and cached transcripts were removed from Virality. New analysis
              and reruns are disabled; any existing clips remain accessible until their
              retention ends.
            </span>
          </div>
        ) : null}

        {/* Visual Timeline of Marked Moments */}
        <section className="card stack-sm" data-testid="moment-visual-timeline">
          <div className="row-between">
            <h2 style={{ margin: 0, fontSize: "1rem" }}>Source timeline</h2>
            <span className="ranked-meta">
              {formatSeconds(0)} — {formatSeconds(totalDuration)}
            </span>
          </div>
          <div className="review-timeline-track">
            {moments.map((moment) => {
              const leftPct = (moment.startSec / totalDuration) * 100;
              const widthPct = Math.max(
                2,
                ((moment.endSec - moment.startSec) / totalDuration) * 100
              );
              const isActive = activeMoment?.id === moment.id;
              return (
                <button
                  key={moment.id}
                  type="button"
                  className={`review-timeline-marker ${
                    isActive ? "is-active" : moment.selected ? "is-selected" : "is-muted"
                  }`}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  title={`#${moment.rankOrder} ${moment.summary} (${formatSeconds(
                    moment.startSec
                  )}–${formatSeconds(moment.endSec)})`}
                  aria-label={`Jump to moment #${moment.rankOrder}: ${moment.summary}`}
                  onClick={() => setActiveMomentId(moment.id)}
                />
              );
            })}
          </div>
          <div className="row-between ranked-meta">
            <span>0:00</span>
            <span>{formatSeconds(Math.floor(totalDuration / 2))}</span>
            <span>{formatSeconds(totalDuration)}</span>
          </div>
        </section>

        {actionError ? (
          <div className="error-banner" role="alert">
            {actionError}
          </div>
        ) : null}

        {actionNotice ? (
          <div className="pending-source-banner" data-testid="render-handoff-banner">
            <strong>{actionNotice}</strong>
          </div>
        ) : null}

        {/* Bulk Actions & Generate Top N */}
        {moments.length > 0 ? (
          <section className="card row-between" data-testid="moment-bulk-toolbar">
            <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
              <strong data-testid="selected-moments-count">
                {totalSelectedCount} of {moments.length} selected
              </strong>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  void handleBulkSelect(
                    "select",
                    moments.map((m) => m.id)
                  )
                }
              >
                Select all
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  void handleBulkSelect(
                    "reject",
                    selectedMoments.map((m) => m.id)
                  )
                }
                disabled={selectedMoments.length === 0}
              >
                Reject selected
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="render-selected-btn"
                onClick={() => void handleRenderSelected()}
                disabled={totalSelectedCount === 0 || startingRender}
              >
                Render selected ({totalSelectedCount})
              </button>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
              <label htmlFor="generate-top-n-input" className="muted" style={{ fontSize: "0.875rem" }}>
                Top N:
              </label>
              <input
                id="generate-top-n-input"
                type="number"
                min={1}
                max={Math.min(qualityFraming.maxClipsCeiling, moments.length)}
                className="input"
                style={{ width: "76px", padding: "6px 10px" }}
                value={topNInput}
                onChange={(event) =>
                  setTopNInput(
                    Math.max(
                      1,
                      Math.min(qualityFraming.maxClipsCeiling, Number(event.target.value) || 1)
                    )
                  )
                }
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="generate-top-n-btn"
                disabled={startingRender}
                onClick={() => void handleGenerateTopN()}
              >
                Generate top {Math.min(topNInput, moments.length)}
              </button>
            </div>
          </section>
        ) : null}

        {/* Progressive Render Grid & Lightweight Post-Render Editor */}
        {clipsData && clipsData.clips.length > 0 ? (
          <section className="card stack-md" data-testid="rendered-clips-section">
            <div className="row-between">
              <div className="stack-sm">
                <h2 style={{ margin: 0, fontSize: "1.25rem" }}>Rendered clips</h2>
                <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                  Completed clips appear immediately while remaining clips render.
                </p>
              </div>
              <div
                style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}
                data-testid="render-progress-summary"
              >
                <span className="badge badge-lime">
                  {clipsData.summary.ready} of {clipsData.summary.total} ready
                </span>
                {clipsData.summary.rendering + clipsData.summary.queued > 0 ? (
                  <span className="badge">
                    {clipsData.summary.rendering + clipsData.summary.queued} rendering
                  </span>
                ) : null}
                {clipsData.summary.failed > 0 ? (
                  <span className="badge badge-warn">
                    {clipsData.summary.failed} failed
                  </span>
                ) : null}
                <Link to="/app/board" className="btn btn-sm" data-testid="review-board-link">
                  Approval Board
                </Link>
              </div>
            </div>

            <div className="rendered-clips-grid">
              {clipsData.clips.map((clip) => {
                const progressPct =
                  clip.renderStatus === "ready"
                    ? 100
                    : clip.renderStatus === "rendering"
                    ? 55
                    : clip.renderStatus === "queued"
                    ? 15
                    : 100;
                return (
                  <article
                    key={clip.id}
                    className="card-subtle stack-sm rendered-clip-card"
                    data-testid={`clip-card-${clip.id}`}
                    data-clip-status={clip.renderStatus}
                  >
                    <div className="row-between">
                      <span
                        className={`badge ${
                          clip.renderStatus === "ready"
                            ? "badge-lime"
                            : clip.renderStatus === "failed"
                            ? "badge-warn"
                            : ""
                        }`}
                        data-testid={`clip-status-${clip.id}`}
                      >
                        {clip.renderStatus === "ready"
                          ? "Ready"
                          : clip.renderStatus === "rendering"
                          ? "Rendering..."
                          : clip.renderStatus === "queued"
                          ? "Queued"
                          : "Failed"}
                      </span>
                      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                        {(clip.retentionExpiresAt || clip.isExpired) ? (
                          <span
                            className={`badge ${clip.isExpired ? "badge-warn" : ""}`}
                            data-testid={`clip-retention-${clip.id}`}
                          >
                            {clip.isExpired
                              ? "Expired"
                              : `Retention: ${formatRetentionRemaining({
                                  isExpired: clip.isExpired,
                                  remainingDays: clip.remainingDays,
                                  remainingHours: clip.remainingHours,
                                  isTrial: isTrialUser
                                })}`}
                          </span>
                        ) : null}
                        <span className="badge">
                          {clip.resolution} · {clip.watermarked ? "Watermarked" : "Clean"}
                        </span>
                      </div>
                    </div>

                    <strong style={{ fontSize: "1rem" }}>{clip.title}</strong>
                    <span className="ranked-meta">
                      {formatSeconds(clip.startSec)} – {formatSeconds(clip.endSec)} (
                      {clip.durationSec}s) · Crop {clip.cropOffsetX > 0 ? `+${clip.cropOffsetX}%` : `${clip.cropOffsetX}%`}
                    </span>

                    <div className="clip-progress-track" aria-hidden="true">
                      <div
                        className={`clip-progress-fill ${
                          clip.renderStatus === "failed" ? "is-failed" : ""
                        }`}
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>

                    {clip.renderStatus === "ready" ? (
                      <div className="moment-card-actions">
                        {clip.isExpired && !isTrialUser ? (
                          <span className="badge badge-warn">
                            Clip expired (90-day retention ended)
                          </span>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="btn btn-sm"
                              data-testid={`edit-clip-btn-${clip.id}`}
                              onClick={() =>
                                isExpired ? setPaywallFeature("expired") : setEditingClipId(clip.id)
                              }
                            >
                              Edit clip
                            </button>
                            {clip.mediaUrl ? (
                              isExpired ? (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  data-testid={`download-clip-locked-${clip.id}`}
                                  onClick={() => setPaywallFeature("expired")}
                                >
                                  Download locked
                                </button>
                              ) : (
                                <a
                                  href={clip.mediaUrl}
                                  download={`virality-clip-${clip.id.slice(0, 8)}-${clip.resolution}.mp4`}
                                  className="btn btn-primary btn-sm"
                                  data-testid={`download-clip-btn-${clip.id}`}
                                  onClick={(event) => {
                                    event.preventDefault();
                                    void api.downloadClipMedia(
                                      clip.mediaUrl!,
                                      `virality-clip-${clip.id.slice(0, 8)}-${clip.resolution}.mp4`
                                    );
                                  }}
                                >
                                  Download clip
                                </a>
                              )
                            ) : null}
                            <button
                              type="button"
                              className="btn btn-sm"
                              data-testid={`post-clip-btn-${clip.id}`}
                              onClick={() =>
                                isExpired
                                  ? setPaywallFeature("expired")
                                  : isTrialUser
                                  ? setPaywallFeature("post")
                                  : setPublishingClipId(clip.id)
                              }
                            >
                              Publish
                            </button>
                            {isTrialUser ? (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  data-testid={`export-1080p-btn-${clip.id}`}
                                  onClick={() =>
                                    setPaywallFeature(isExpired ? "expired" : "resolution_1080p")
                                  }
                                >
                                  1080p
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  data-testid={`clean-export-btn-${clip.id}`}
                                  onClick={() =>
                                    setPaywallFeature(isExpired ? "expired" : "clean_export")
                                  }
                                >
                                  Clean export
                                </button>
                              </>
                            ) : null}
                          </>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          data-testid={`delete-clip-btn-${clip.id}`}
                          onClick={() =>
                            setDeleteTarget({
                              kind: "clip",
                              id: clip.id,
                              title: clip.title
                            })
                          }
                        >
                          Delete clip
                        </button>
                      </div>
                    ) : null}

                    {clip.renderStatus === "failed" ? (
                      <div className="stack-sm">
                        <p className="muted" style={{ margin: 0, fontSize: "0.8125rem", color: "#ffb3b3" }}>
                          {clip.renderError ?? "Render failed."}
                          {clip.autoRetryCount > 0 ? " (Automatic retry failed)" : ""}
                        </p>
                        <button
                          type="button"
                          className="btn btn-sm"
                          data-testid={`retry-clip-btn-${clip.id}`}
                          onClick={() => void handleRetryClip(clip.id)}
                        >
                          Retry render
                        </button>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>

            {editingClipId ? (
              (() => {
                const activeClip = clipsData.clips.find((c) => c.id === editingClipId);
                return activeClip && activeClip.renderStatus === "ready" ? (
                  <ClipEditorPanel
                    clip={activeClip}
                    aspectRatio={config.aspectRatio}
                    sourceDurationSec={totalDuration}
                    isTrialUser={isTrialUser}
                    isExpired={isExpired}
                    onRequestPaywall={setPaywallFeature}
                    onUpdated={handleClipUpdated}
                    onClose={() => setEditingClipId(null)}
                  />
                ) : null;
              })()
            ) : null}
          </section>
        ) : null}

        {/* Zero-Result Explanation + View Weaker Candidates */}
        {moments.length === 0 ? (
          <section className="card stack-md" data-testid="zero-result-panel">
            <div className="stack-sm">
              <h2 style={{ margin: 0, fontSize: "1.25rem" }}>
                No clips met the quality bar
              </h2>
              <p className="muted" style={{ margin: 0 }}>
                {qualityFraming.zeroResultExplanation}
              </p>
            </div>

            {weakerMoments.length > 0 ? (
              <div className="row-between">
                <button
                  type="button"
                  className="btn"
                  data-testid="toggle-weaker-candidates"
                  aria-expanded={showWeaker}
                  onClick={() => {
                    const next = !showWeaker;
                    setShowWeaker(next);
                    if (next && weakerMoments[0]) {
                      setActiveMomentId(weakerMoments[0].id);
                    }
                  }}
                >
                  {showWeaker
                    ? "Hide weaker candidates"
                    : `View weaker candidates (${weakerMoments.length})`}
                </button>
                <span className="muted" style={{ fontSize: "0.8125rem" }}>
                  Weaker candidates start unselected by default.
                </span>
              </div>
            ) : null}

            {showWeaker && weakerMoments.length > 0 ? (
              <div className="stack-md" data-testid="weaker-candidates-list">
                {weakerMoments.map(renderMomentCard)}
              </div>
            ) : null}
          </section>
        ) : null}

        {/* Main Split Layout: Ranked List + Preview/Transcript/Boundary Editor */}
        {(moments.length > 0 || (showWeaker && weakerMoments.length > 0)) && (
          <div className="review-layout">
            <div className="stack-md" data-testid="moment-ranked-list">
              {moments.map(renderMomentCard)}
            </div>

            {activeMoment ? (
              <aside className="card stack-md review-detail-sticky" data-testid="moment-detail-panel">
                <div className="row-between">
                  <span className="badge badge-lime">
                    Active #{activeMoment.rankOrder}
                  </span>
                  <span className="ranked-meta">
                    {formatSeconds(activeMoment.startSec)} –{" "}
                    {formatSeconds(activeMoment.endSec)} ({activeMoment.predictedLengthSec}s)
                  </span>
                </div>

                <h2 style={{ margin: 0, fontSize: "1.125rem" }}>
                  {activeMoment.summary}
                </h2>

                {/* Clip Preview Surface */}
                <div className="moment-preview-frame" data-testid="moment-preview-box">
                  <div className="row-between" style={{ width: "100%" }}>
                    <span className="badge">{config.aspectRatio}</span>
                    <span className="ranked-meta">
                      Playhead: {formatSeconds(previewSec)} /{" "}
                      {formatSeconds(activeMoment.endSec)}
                    </span>
                  </div>
                  <p className="moment-preview-caption">
                    {activeMoment.transcriptExcerpt}
                  </p>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setIsPlayingPreview((prev) => !prev)}
                  >
                    {isPlayingPreview ? "Pause preview" : "Preview moment"}
                  </button>
                </div>

                {/* Transcript around the moment */}
                <div className="stack-sm">
                  <h3 style={{ margin: 0, fontSize: "0.9375rem" }}>
                    Transcript around moment
                  </h3>
                  <div className="card-subtle stack-sm" data-testid="moment-transcript-excerpt">
                    {transcriptCues.length > 0 ? (
                      transcriptCues.map((cue, idx) => {
                        const overlaps =
                          cue.endSec >= activeMoment.startSec &&
                          cue.startSec <= activeMoment.endSec;
                        return (
                          <div
                            key={`${cue.startSec}-${idx}`}
                            className={`transcript-cue ${overlaps ? "is-highlighted" : ""}`}
                          >
                            <span className="ranked-meta">
                              {formatSeconds(cue.startSec)}
                            </span>
                            <span style={{ fontSize: "0.875rem" }}>{cue.text}</span>
                          </div>
                        );
                      })
                    ) : (
                      <p style={{ margin: 0, fontSize: "0.875rem" }}>
                        {activeMoment.transcriptExcerpt}
                      </p>
                    )}
                  </div>
                </div>

                {/* Editable In/Out Boundaries */}
                <form className="stack-sm" onSubmit={handleSaveBoundaries}>
                  <h3 style={{ margin: 0, fontSize: "0.9375rem" }}>
                    Adjust in/out boundaries
                  </h3>
                  <div className="timeframe-row">
                    <div className="field" style={{ flex: 1 }}>
                      <label htmlFor="moment-edit-start">In boundary (sec)</label>
                      <input
                        id="moment-edit-start"
                        type="number"
                        min={0}
                        max={Math.max(0, editEndSec - 1)}
                        className="input"
                        value={editStartSec}
                        onChange={(event) =>
                          setEditStartSec(Math.max(0, Number(event.target.value) || 0))
                        }
                      />
                    </div>
                    <div className="field" style={{ flex: 1 }}>
                      <label htmlFor="moment-edit-end">Out boundary (sec)</label>
                      <input
                        id="moment-edit-end"
                        type="number"
                        min={1}
                        max={totalDuration}
                        className="input"
                        value={editEndSec}
                        onChange={(event) =>
                          setEditEndSec(Math.max(1, Number(event.target.value) || 1))
                        }
                      />
                    </div>
                  </div>
                  <div className="row-between">
                    <span className="muted" style={{ fontSize: "0.8125rem" }}>
                      New length: {Math.max(0, Math.round(editEndSec - editStartSec))}s
                    </span>
                    <button
                      type="submit"
                      className="btn btn-primary btn-sm"
                      disabled={savingBoundaries}
                    >
                      {savingBoundaries ? "Saving..." : "Save boundaries"}
                    </button>
                  </div>
                </form>
              </aside>
            ) : null}
          </div>
        )}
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
          setClipsData((prev) =>
            prev
              ? {
                  ...prev,
                  clips: prev.clips.map((c) =>
                    c.id === result.clip.id ? result.clip : c
                  )
                }
              : prev
          );
        }}
      />

      <ContextualPaywall
        feature={paywallFeature}
        projectId={projectId}
        onClose={() => setPaywallFeature(null)}
      />

      <DeleteConfirmationModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={({ target, preservedPublishedPostsCount }) => {
          setDeleteTarget(null);
          if (target.kind === "project") {
            navigate("/app");
            return;
          }
          if (target.kind === "clip") {
            setEditingClipId((prev) => (prev === target.id ? null : prev));
            setActionNotice(
              preservedPublishedPostsCount > 0
                ? `Deleted clip "${target.title}". ${preservedPublishedPostsCount} already-published social post(s) remain untouched.`
                : `Deleted clip "${target.title}".`
            );
          } else {
            setActionNotice(
              preservedPublishedPostsCount > 0
                ? `Deleted source "${target.title}" and its cached transcripts. ${preservedPublishedPostsCount} already-published social post(s) remain untouched.`
                : `Deleted source "${target.title}" and its cached transcripts.`
            );
          }
          void loadMoments();
        }}
      />
    </AppShell>
  );
}
