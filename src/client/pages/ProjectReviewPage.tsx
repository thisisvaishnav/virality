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
import { PageHeader } from "../components/layout/index.js";
import {
  Banner,
  Field,
  HardwareChassis,
  Icon,
  Input,
  LoadingChassis,
  ProgressBar,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "../components/ui/index.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { navigate } from "../lib/router.js";
import "./review-board.css";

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

function strengthBadgeVariant(
  label: CandidateMomentDto["strengthLabel"]
): "lime" | "warning" | "danger" {
  if (label === "strong") return "lime";
  if (label === "medium") return "warning";
  return "danger";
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
    <RecessedWell
      className="sv-well-pad sv-stack-sm sv-review-score-drawer"
      data-testid={`score-breakdown-${moment.id}`}
    >
      <Typography
        as="p"
        variant="body-md"
        tone="muted"
        style={{ fontSize: "13px", lineHeight: "18px" }}
      >
        {scoringNote}
      </Typography>
      <div className="sv-review-score-bars">
        {factors.map((factor) => (
          <div key={factor.label} className="sv-review-score-row">
            <Typography variant="body-md" tone="muted" style={{ fontSize: "13px" }}>
              {factor.label}
            </Typography>
            <ProgressBar
              value={factor.value}
              max={100}
              size="sm"
              tone="lime"
              ariaLabel={`${factor.label} score`}
            />
            <Typography
              variant="label-md"
              tone="default"
              tabularNums
              style={{ textAlign: "right" }}
            >
              {factor.value}
            </Typography>
          </div>
        ))}
      </div>
    </RecessedWell>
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
        <LoadingChassis label="Loading discovered moments..." />
      </AppShell>
    );
  }

  if (error || !data) {
    return (
      <AppShell>
        <HardwareChassis className="sv-card-pad sv-stack-md">
          <Banner tone="danger" role="alert">
            {error ?? "Project not found."}
          </Banner>
          <div>
            <SkeuoButton to="/app/configure" variant="lime" size="md">
              Back to Configure
            </SkeuoButton>
          </div>
        </HardwareChassis>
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
      <HardwareChassis
        as="article"
        key={moment.id}
        className={`sv-review-moment-card ${
          isActive ? "sv-review-moment-card-active" : ""
        }`}
        data-testid={`moment-card-${moment.rankOrder}`}
      >
        <div className="sv-review-moment-top">
          <div className="sv-review-moment-left">
            <label className="sv-review-checkbox-label">
              <input
                type="checkbox"
                className="sv-checkbox-input"
                checked={moment.selected}
                aria-label={`Select moment #${moment.rankOrder}: ${moment.summary}`}
                onChange={() => void handleToggleSelect(moment)}
              />
              <SkeuoBadge variant="well" size="sm">
                #{moment.rankOrder}
              </SkeuoBadge>
            </label>
            <button
              type="button"
              className="sv-review-title-btn"
              onClick={() => setActiveMomentId(moment.id)}
            >
              <strong>{moment.summary}</strong>
            </button>
          </div>

          <div className="sv-cluster" style={{ gap: "8px" }}>
            <SkeuoBadge
              variant={strengthBadgeVariant(moment.strengthLabel)}
              size="sm"
              data-testid={`strength-badge-${moment.rankOrder}`}
            >
              {formatStrengthLabel(moment.strengthLabel)}
            </SkeuoBadge>
            <SkeuoBadge
              variant="well"
              size="sm"
              data-testid={`viral-potential-${moment.rankOrder}`}
              title="Viral Potential score"
            >
              Viral Potential {moment.overallScore}
            </SkeuoBadge>
          </div>
        </div>

        <div className="sv-cluster" style={{ gap: "8px" }}>
          <Typography variant="label-sm" tone="muted" tabularNums>
            {formatSeconds(moment.startSec)} – {formatSeconds(moment.endSec)} ·{" "}
            {moment.predictedLengthSec}s predicted
          </Typography>
          {moment.autoFixed && moment.fixConfidence === "high" ? (
            <SkeuoBadge
              variant="lime"
              size="sm"
              data-testid={`auto-fixed-badge-${moment.rankOrder}`}
            >
              Auto-trimmed
            </SkeuoBadge>
          ) : null}
          {hasSuggestedTrim ? (
            <SkeuoBadge
              variant="warning"
              size="sm"
              data-testid={`suggested-trim-badge-${moment.rankOrder}`}
            >
              Suggested trim
            </SkeuoBadge>
          ) : null}
          {moment.weakTraitWarning ? (
            <SkeuoBadge
              variant="danger"
              size="sm"
              data-testid={`weak-trait-warning-${moment.rankOrder}`}
            >
              {moment.weakTraitWarning}
            </SkeuoBadge>
          ) : null}
        </div>

        <Typography as="p" variant="body-md" tone="default">
          {moment.oneLineReason}
        </Typography>

        {moment.fixNote ? (
          <Typography
            as="p"
            variant="body-md"
            tone="muted"
            style={{ fontSize: "13px", lineHeight: "18px" }}
          >
            {moment.fixNote}
          </Typography>
        ) : null}

        <div className="sv-cluster" style={{ gap: "8px" }}>
          <SkeuoButton
            variant={isBreakdownOpen ? "tab-active" : "tab"}
            size="sm"
            aria-expanded={isBreakdownOpen}
            onClick={() =>
              setExpandedScores((prev) => ({
                ...prev,
                [moment.id]: !prev[moment.id]
              }))
            }
          >
            Why this clip works
          </SkeuoButton>

          <SkeuoButton
            variant={isActive ? "tab-active" : "tab"}
            size="sm"
            onClick={() => setActiveMomentId(moment.id)}
          >
            Preview &amp; trim
          </SkeuoButton>

          {hasSuggestedTrim ? (
            <SkeuoButton
              variant="lime"
              size="sm"
              data-testid={`accept-suggested-trim-${moment.rankOrder}`}
              onClick={() => void handleAcceptSuggestedFix(moment)}
            >
              Accept suggested trim ({formatSeconds(moment.suggestedStartSec!)}–
              {formatSeconds(moment.suggestedEndSec!)})
            </SkeuoButton>
          ) : null}
        </div>

        {isBreakdownOpen ? (
          <ScoreBreakdownDrawer
            moment={moment}
            scoringNote={qualityFraming.scoringNote}
          />
        ) : null}
      </HardwareChassis>
    );
  };

  return (
    <AppShell>
      <div className="sv-stack-lg sv-review-page">
        {/* Header & Quality Ceiling Framing */}
        <div className="sv-stack-sm">
          <div className="sv-cluster" style={{ gap: "8px" }}>
            <SkeuoBadge variant="lime" size="sm">
              <StatusLed size={7} tone="lime" />
              <span>{qualityFraming.headline}</span>
            </SkeuoBadge>
            <SkeuoBadge variant="well" size="sm">
              {CLIP_TYPE_LABELS[config.clipType]}
            </SkeuoBadge>
            <SkeuoBadge variant="neutral" size="sm">
              {QUALITY_MODE_LABELS[config.qualityMode]}
            </SkeuoBadge>
            {!project.isTrial ? (
              <>
                <SkeuoBadge
                  variant={
                    source.status === "deleted" ||
                    source.status === "expired" ||
                    project.isSourceExpired
                      ? "warning"
                      : "neutral"
                  }
                  size="sm"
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
                </SkeuoBadge>
                {project.clipRetentionExpiresAt || (clipsData && clipsData.clips.length > 0) ? (
                  <SkeuoBadge
                    variant={project.isClipExpired ? "warning" : "neutral"}
                    size="sm"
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
                  </SkeuoBadge>
                ) : null}
              </>
            ) : (
              <SkeuoBadge
                variant={isExpired ? "warning" : "neutral"}
                size="sm"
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
              </SkeuoBadge>
            )}
            {isExpired && isTrialUser ? (
              <SkeuoBadge
                variant="danger"
                size="sm"
                data-testid="project-expired-status"
              >
                Expired (24h trial ended)
              </SkeuoBadge>
            ) : null}
          </div>

          <PageHeader
            title={`Moment Review — ${project.title}`}
            description={
              moments.length > 0
                ? isTrialUser
                  ? `Showing ${moments.length} diverse trial moment${
                      moments.length === 1 ? "" : "s"
                    } (up to 3 clips, never padded · 720p watermarked · 24h retention).`
                  : `Showing ${moments.length} quality moment${
                      moments.length === 1 ? "" : "s"
                    } (up to 20 quality clips, never padded · 30d source / 90d clip retention).`
                : "Zero moments met the active quality bar for this run."
            }
            actions={
              <>
                {source.status !== "expired" && source.status !== "deleted" ? (
                  <SkeuoButton
                    to={`/app/configure?projectId=${project.id}`}
                    variant="tab"
                    size="sm"
                  >
                    <Icon name="tune" size={15} />
                    <span>Adjust settings in Configure</span>
                  </SkeuoButton>
                ) : null}
                {source.status !== "deleted" ? (
                  <SkeuoButton
                    variant="tab"
                    size="sm"
                    data-testid="delete-source-btn"
                    onClick={() =>
                      setDeleteTarget({
                        kind: "source",
                        id: source.id,
                        title: source.title
                      })
                    }
                  >
                    <Icon name="delete" size={15} />
                    <span>Delete source</span>
                  </SkeuoButton>
                ) : null}
                <SkeuoButton
                  variant="danger"
                  size="sm"
                  data-testid="delete-project-btn"
                  onClick={() =>
                    setDeleteTarget({
                      kind: "project",
                      id: project.id,
                      title: project.title
                    })
                  }
                >
                  <Icon name="delete" size={15} />
                  <span>Delete project</span>
                </SkeuoButton>
              </>
            }
          />
        </div>

        {isExpired && isTrialUser ? (
          <Banner
            tone="danger"
            role="status"
            testId="expired-project-banner"
            title="Trial expired after 24 hours — project actions are locked"
            actions={
              <>
                <SkeuoButton to="/app/workspaces" variant="tab" size="sm">
                  Prepare workspaces
                </SkeuoButton>
                <SkeuoButton
                  variant="lime"
                  size="sm"
                  data-testid="expired-banner-upgrade-btn"
                  onClick={() => setPaywallFeature("expired")}
                >
                  Upgrade to restore
                </SkeuoButton>
              </>
            }
          >
            Your discovered moments and clip summaries remain visible. Editing, rendering,
            downloading, and publishing require an active Pro or Agency plan.
          </Banner>
        ) : null}

        {!isTrialUser && (source.status === "expired" || project.isSourceExpired) ? (
          <Banner
            tone="warning"
            role="status"
            testId="source-expired-banner"
            title="Source retention (30 days) has ended"
          >
            New analysis and reruns on this source are blocked, while unexpired clips remain
            accessible for download and publishing up to 90 days.
          </Banner>
        ) : null}

        {source.status === "deleted" ? (
          <Banner
            tone="warning"
            role="status"
            testId="source-deleted-banner"
            title="Source asset deleted"
          >
            The source video and cached transcripts were removed from Virality. New analysis
            and reruns are disabled; any existing clips remain accessible until their
            retention ends.
          </Banner>
        ) : null}

        {/* Visual Timeline of Marked Moments */}
        <HardwareChassis
          as="section"
          className="sv-card-pad sv-stack-sm"
          data-testid="moment-visual-timeline"
        >
          <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "8px" }}>
            <div className="sv-cluster" style={{ gap: "8px" }}>
              <StatusLed size={8} tone="lime" />
              <Typography as="h2" variant="title-md" tone="default">
                Source timeline
              </Typography>
            </div>
            <Typography variant="label-sm" tone="muted" tabularNums>
              {formatSeconds(0)} — {formatSeconds(totalDuration)}
            </Typography>
          </div>
          <RecessedWell className="sv-review-timeline-track">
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
                  className={`sv-review-timeline-marker ${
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
          </RecessedWell>
          <div className="sv-row-between">
            <Typography variant="label-sm" tone="muted" tabularNums>
              0:00
            </Typography>
            <Typography variant="label-sm" tone="muted" tabularNums>
              {formatSeconds(Math.floor(totalDuration / 2))}
            </Typography>
            <Typography variant="label-sm" tone="muted" tabularNums>
              {formatSeconds(totalDuration)}
            </Typography>
          </div>
        </HardwareChassis>

        {actionError ? (
          <Banner tone="danger" role="alert">
            {actionError}
          </Banner>
        ) : null}

        {actionNotice ? (
          <Banner tone="lime" testId="render-handoff-banner">
            {actionNotice}
          </Banner>
        ) : null}

        {/* Bulk Actions & Generate Top N */}
        {moments.length > 0 ? (
          <HardwareChassis
            as="section"
            className="sv-card-pad sv-review-bulk-toolbar"
            data-testid="moment-bulk-toolbar"
          >
            <div className="sv-cluster" style={{ gap: "10px" }}>
              <strong data-testid="selected-moments-count">
                <Typography variant="title-md" tone="default">
                  {totalSelectedCount} of {moments.length} selected
                </Typography>
              </strong>
              <SkeuoButton
                variant="tab"
                size="sm"
                onClick={() =>
                  void handleBulkSelect(
                    "select",
                    moments.map((m) => m.id)
                  )
                }
              >
                Select all
              </SkeuoButton>
              <SkeuoButton
                variant="tab"
                size="sm"
                onClick={() =>
                  void handleBulkSelect(
                    "reject",
                    selectedMoments.map((m) => m.id)
                  )
                }
                disabled={selectedMoments.length === 0}
              >
                Reject selected
              </SkeuoButton>
              <SkeuoButton
                variant="lime"
                size="sm"
                data-testid="render-selected-btn"
                onClick={() => void handleRenderSelected()}
                disabled={totalSelectedCount === 0 || startingRender}
              >
                Render selected ({totalSelectedCount})
              </SkeuoButton>
            </div>

            <div className="sv-cluster" style={{ gap: "10px" }}>
              <label htmlFor="generate-top-n-input" className="sv-field-label">
                Top N:
              </label>
              <Input
                id="generate-top-n-input"
                type="number"
                min={1}
                max={Math.min(qualityFraming.maxClipsCeiling, moments.length)}
                className="sv-review-topn-input"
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
              <SkeuoButton
                variant="lime"
                size="sm"
                data-testid="generate-top-n-btn"
                disabled={startingRender}
                onClick={() => void handleGenerateTopN()}
              >
                Generate top {Math.min(topNInput, moments.length)}
              </SkeuoButton>
            </div>
          </HardwareChassis>
        ) : null}

        {/* Progressive Render Grid & Lightweight Post-Render Editor */}
        {clipsData && clipsData.clips.length > 0 ? (
          <HardwareChassis
            as="section"
            showScrews
            screwSize="sm"
            className="sv-card-pad sv-stack-md"
            data-testid="rendered-clips-section"
          >
            <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "12px" }}>
              <div className="sv-stack-xs" style={{ minWidth: 0 }}>
                <Typography as="h2" variant="title-lg" tone="default">
                  Rendered clips
                </Typography>
                <Typography
                  as="p"
                  variant="body-md"
                  tone="muted"
                  style={{ fontSize: "14px", lineHeight: "20px" }}
                >
                  Completed clips appear immediately while remaining clips render.
                </Typography>
              </div>
              <div
                className="sv-cluster"
                style={{ gap: "8px" }}
                data-testid="render-progress-summary"
              >
                <SkeuoBadge variant="lime" size="sm">
                  <StatusLed size={7} tone="lime" />
                  <span>
                    {clipsData.summary.ready} of {clipsData.summary.total} ready
                  </span>
                </SkeuoBadge>
                {clipsData.summary.rendering + clipsData.summary.queued > 0 ? (
                  <SkeuoBadge variant="info" size="sm">
                    <StatusLed size={7} tone="info" pulse />
                    <span>
                      {clipsData.summary.rendering + clipsData.summary.queued} rendering
                    </span>
                  </SkeuoBadge>
                ) : null}
                {clipsData.summary.failed > 0 ? (
                  <SkeuoBadge variant="danger" size="sm">
                    <StatusLed size={7} tone="danger" />
                    <span>{clipsData.summary.failed} failed</span>
                  </SkeuoBadge>
                ) : null}
                <SkeuoButton
                  to="/app/board"
                  variant="tab"
                  size="sm"
                  data-testid="review-board-link"
                >
                  Approval Board
                </SkeuoButton>
              </div>
            </div>

            <div className="sv-review-clips-grid">
              {clipsData.clips.map((clip) => {
                const progressPct =
                  clip.renderStatus === "ready"
                    ? 100
                    : clip.renderStatus === "rendering"
                    ? 55
                    : clip.renderStatus === "queued"
                    ? 15
                    : 100;
                const statusBadgeVariant =
                  clip.renderStatus === "ready"
                    ? "lime"
                    : clip.renderStatus === "failed"
                    ? "danger"
                    : clip.renderStatus === "rendering"
                    ? "info"
                    : "neutral";
                const statusLedTone =
                  clip.renderStatus === "ready"
                    ? "lime"
                    : clip.renderStatus === "failed"
                    ? "danger"
                    : clip.renderStatus === "rendering"
                    ? "info"
                    : "muted";
                return (
                  <article
                    key={clip.id}
                    className="skeuo-well sv-well-pad sv-stack-sm sv-review-clip-card"
                    data-testid={`clip-card-${clip.id}`}
                    data-clip-status={clip.renderStatus}
                  >
                    <div className="sv-stack-sm">
                      <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "8px" }}>
                        <SkeuoBadge
                          variant={statusBadgeVariant}
                          size="sm"
                          data-testid={`clip-status-${clip.id}`}
                        >
                          <StatusLed
                            size={7}
                            tone={statusLedTone}
                            pulse={
                              clip.renderStatus === "rendering" ||
                              clip.renderStatus === "queued"
                            }
                          />
                          <span>
                            {clip.renderStatus === "ready"
                              ? "Ready"
                              : clip.renderStatus === "rendering"
                              ? "Rendering..."
                              : clip.renderStatus === "queued"
                              ? "Queued"
                              : "Failed"}
                          </span>
                        </SkeuoBadge>
                        <div className="sv-cluster" style={{ gap: "6px" }}>
                          {clip.retentionExpiresAt || clip.isExpired ? (
                            <SkeuoBadge
                              variant={clip.isExpired ? "warning" : "neutral"}
                              size="sm"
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
                            </SkeuoBadge>
                          ) : null}
                          <SkeuoBadge variant="chassis" size="sm">
                            {clip.resolution} · {clip.watermarked ? "Watermarked" : "Clean"}
                          </SkeuoBadge>
                        </div>
                      </div>

                      <Typography as="strong" variant="title-md" tone="default">
                        {clip.title}
                      </Typography>
                      <Typography variant="label-sm" tone="muted" tabularNums>
                        {formatSeconds(clip.startSec)} – {formatSeconds(clip.endSec)} (
                        {clip.durationSec}s) · Crop{" "}
                        {clip.cropOffsetX > 0 ? `+${clip.cropOffsetX}%` : `${clip.cropOffsetX}%`}
                      </Typography>

                      <ProgressBar
                        value={progressPct}
                        max={100}
                        size="sm"
                        tone={clip.renderStatus === "failed" ? "danger" : "lime"}
                        ariaLabel={`Render progress for ${clip.title}`}
                      />
                    </div>

                    {clip.renderStatus === "ready" ? (
                      <div className="sv-cluster" style={{ gap: "8px" }}>
                        {clip.isExpired && !isTrialUser ? (
                          <SkeuoBadge variant="warning" size="sm">
                            Clip expired (90-day retention ended)
                          </SkeuoBadge>
                        ) : (
                          <>
                            <SkeuoButton
                              variant="tab"
                              size="sm"
                              data-testid={`edit-clip-btn-${clip.id}`}
                              onClick={() =>
                                isExpired ? setPaywallFeature("expired") : setEditingClipId(clip.id)
                              }
                            >
                              <Icon name="edit" size={14} />
                              <span>Edit clip</span>
                            </SkeuoButton>
                            {clip.mediaUrl ? (
                              isExpired ? (
                                <SkeuoButton
                                  variant="tab"
                                  size="sm"
                                  data-testid={`download-clip-locked-${clip.id}`}
                                  onClick={() => setPaywallFeature("expired")}
                                >
                                  <Icon name="lock" size={14} />
                                  <span>Download locked</span>
                                </SkeuoButton>
                              ) : (
                                <SkeuoButton
                                  href={clip.mediaUrl}
                                  download={`virality-clip-${clip.id.slice(0, 8)}-${clip.resolution}.mp4`}
                                  variant="lime"
                                  size="sm"
                                  data-testid={`download-clip-btn-${clip.id}`}
                                  onClick={(event) => {
                                    event.preventDefault();
                                    void api.downloadClipMedia(
                                      clip.mediaUrl!,
                                      `virality-clip-${clip.id.slice(0, 8)}-${clip.resolution}.mp4`
                                    );
                                  }}
                                >
                                  <Icon name="download" size={14} />
                                  <span>Download clip</span>
                                </SkeuoButton>
                              )
                            ) : null}
                            <SkeuoButton
                              variant="tab"
                              size="sm"
                              data-testid={`post-clip-btn-${clip.id}`}
                              onClick={() =>
                                isExpired
                                  ? setPaywallFeature("expired")
                                  : isTrialUser
                                  ? setPaywallFeature("post")
                                  : setPublishingClipId(clip.id)
                              }
                            >
                              <Icon name="send" size={14} />
                              <span>Publish</span>
                            </SkeuoButton>
                            {isTrialUser ? (
                              <>
                                <SkeuoButton
                                  variant="tab"
                                  size="sm"
                                  data-testid={`export-1080p-btn-${clip.id}`}
                                  onClick={() =>
                                    setPaywallFeature(isExpired ? "expired" : "resolution_1080p")
                                  }
                                >
                                  1080p
                                </SkeuoButton>
                                <SkeuoButton
                                  variant="tab"
                                  size="sm"
                                  data-testid={`clean-export-btn-${clip.id}`}
                                  onClick={() =>
                                    setPaywallFeature(isExpired ? "expired" : "clean_export")
                                  }
                                >
                                  Clean export
                                </SkeuoButton>
                              </>
                            ) : null}
                          </>
                        )}
                        <SkeuoButton
                          variant="danger"
                          size="sm"
                          data-testid={`delete-clip-btn-${clip.id}`}
                          onClick={() =>
                            setDeleteTarget({
                              kind: "clip",
                              id: clip.id,
                              title: clip.title
                            })
                          }
                        >
                          <Icon name="delete" size={14} />
                          <span>Delete clip</span>
                        </SkeuoButton>
                      </div>
                    ) : null}

                    {clip.renderStatus === "failed" ? (
                      <div className="sv-stack-sm">
                        <Banner tone="danger" role="status">
                          {clip.renderError ?? "Render failed."}
                          {clip.autoRetryCount > 0 ? " (Automatic retry failed)" : ""}
                        </Banner>
                        <SkeuoButton
                          variant="tab"
                          size="sm"
                          data-testid={`retry-clip-btn-${clip.id}`}
                          onClick={() => void handleRetryClip(clip.id)}
                        >
                          <Icon name="refresh" size={14} />
                          <span>Retry render</span>
                        </SkeuoButton>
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
          </HardwareChassis>
        ) : null}

        {/* Zero-Result Explanation + View Weaker Candidates */}
        {moments.length === 0 ? (
          <HardwareChassis
            as="section"
            className="sv-card-pad sv-stack-md"
            data-testid="zero-result-panel"
          >
            <div className="sv-stack-xs">
              <Typography as="h2" variant="title-lg" tone="default">
                No clips met the quality bar
              </Typography>
              <Typography as="p" variant="body-md" tone="muted">
                {qualityFraming.zeroResultExplanation}
              </Typography>
            </div>

            {weakerMoments.length > 0 ? (
              <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "12px" }}>
                <SkeuoButton
                  variant="tab"
                  size="md"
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
                </SkeuoButton>
                <Typography
                  variant="body-md"
                  tone="muted"
                  style={{ fontSize: "13px", lineHeight: "18px" }}
                >
                  Weaker candidates start unselected by default.
                </Typography>
              </div>
            ) : null}

            {showWeaker && weakerMoments.length > 0 ? (
              <div className="sv-stack-md" data-testid="weaker-candidates-list">
                {weakerMoments.map(renderMomentCard)}
              </div>
            ) : null}
          </HardwareChassis>
        ) : null}

        {/* Main Split Layout: Ranked List + Preview/Transcript/Boundary Editor */}
        {(moments.length > 0 || (showWeaker && weakerMoments.length > 0)) && (
          <div className="sv-review-layout">
            <div className="sv-stack-md" data-testid="moment-ranked-list">
              {moments.map(renderMomentCard)}
            </div>

            {activeMoment ? (
              <aside className="sv-review-detail-sticky">
                <HardwareChassis
                  showScrews
                  screwSize="sm"
                  className="sv-card-pad sv-stack-md"
                  data-testid="moment-detail-panel"
                >
                <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "8px" }}>
                  <SkeuoBadge variant="lime" size="sm">
                    <StatusLed size={7} tone="lime" />
                    <span>Active #{activeMoment.rankOrder}</span>
                  </SkeuoBadge>
                  <Typography variant="label-sm" tone="muted" tabularNums>
                    {formatSeconds(activeMoment.startSec)} –{" "}
                    {formatSeconds(activeMoment.endSec)} ({activeMoment.predictedLengthSec}s)
                  </Typography>
                </div>

                <Typography as="h2" variant="title-lg" tone="default">
                  {activeMoment.summary}
                </Typography>

                {/* Clip Preview Surface */}
                <RecessedWell
                  className="sv-review-preview-frame"
                  data-testid="moment-preview-box"
                >
                  <div className="sv-row-between" style={{ width: "100%", flexWrap: "wrap", gap: "8px" }}>
                    <SkeuoBadge variant="tab" size="sm">
                      {config.aspectRatio}
                    </SkeuoBadge>
                    <Typography variant="label-sm" tone="muted" tabularNums>
                      Playhead: {formatSeconds(previewSec)} /{" "}
                      {formatSeconds(activeMoment.endSec)}
                    </Typography>
                  </div>
                  <Typography
                    as="p"
                    variant="body-md"
                    tone="default"
                    style={{ fontWeight: 600 }}
                  >
                    {activeMoment.transcriptExcerpt}
                  </Typography>
                  <SkeuoButton
                    variant="tab"
                    size="sm"
                    onClick={() => setIsPlayingPreview((prev) => !prev)}
                  >
                    <Icon name="play_arrow" size={15} />
                    <span>{isPlayingPreview ? "Pause preview" : "Preview moment"}</span>
                  </SkeuoButton>
                </RecessedWell>

                {/* Transcript around the moment */}
                <div className="sv-stack-sm">
                  <Typography as="h3" variant="title-md" tone="default">
                    Transcript around moment
                  </Typography>
                  <RecessedWell
                    className="sv-well-pad sv-stack-xs sv-review-transcript-box"
                    data-testid="moment-transcript-excerpt"
                  >
                    {transcriptCues.length > 0 ? (
                      transcriptCues.map((cue, idx) => {
                        const overlaps =
                          cue.endSec >= activeMoment.startSec &&
                          cue.startSec <= activeMoment.endSec;
                        return (
                          <div
                            key={`${cue.startSec}-${idx}`}
                            className={`sv-review-transcript-cue ${
                              overlaps ? "is-highlighted" : ""
                            }`}
                          >
                            <Typography variant="label-sm" tone="muted" tabularNums>
                              {formatSeconds(cue.startSec)}
                            </Typography>
                            <Typography
                              variant="body-md"
                              tone="default"
                              style={{ fontSize: "14px", lineHeight: "20px" }}
                            >
                              {cue.text}
                            </Typography>
                          </div>
                        );
                      })
                    ) : (
                      <Typography
                        as="p"
                        variant="body-md"
                        tone="default"
                        style={{ fontSize: "14px", lineHeight: "20px" }}
                      >
                        {activeMoment.transcriptExcerpt}
                      </Typography>
                    )}
                  </RecessedWell>
                </div>

                {/* Editable In/Out Boundaries */}
                <form className="sv-stack-sm" onSubmit={handleSaveBoundaries}>
                  <Typography as="h3" variant="title-md" tone="default">
                    Adjust in/out boundaries
                  </Typography>
                  <div className="sv-review-timeframe-row">
                    <Field htmlFor="moment-edit-start" label="In boundary (sec)">
                      <Input
                        id="moment-edit-start"
                        type="number"
                        min={0}
                        max={Math.max(0, editEndSec - 1)}
                        value={editStartSec}
                        onChange={(event) =>
                          setEditStartSec(Math.max(0, Number(event.target.value) || 0))
                        }
                      />
                    </Field>
                    <Field htmlFor="moment-edit-end" label="Out boundary (sec)">
                      <Input
                        id="moment-edit-end"
                        type="number"
                        min={1}
                        max={totalDuration}
                        value={editEndSec}
                        onChange={(event) =>
                          setEditEndSec(Math.max(1, Number(event.target.value) || 1))
                        }
                      />
                    </Field>
                  </div>
                  <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "10px" }}>
                    <Typography variant="label-sm" tone="muted" tabularNums>
                      New length: {Math.max(0, Math.round(editEndSec - editStartSec))}s
                    </Typography>
                    <SkeuoButton
                      type="submit"
                      variant="lime"
                      size="sm"
                      disabled={savingBoundaries}
                    >
                      {savingBoundaries ? "Saving..." : "Save boundaries"}
                    </SkeuoButton>
                  </div>
                </form>
                </HardwareChassis>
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
