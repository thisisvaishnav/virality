import { useEffect, useRef, useState } from "react";
import { SOURCE_UPLOAD_REQUIRED_CODE, SOURCE_UPLOAD_REQUIRED_MESSAGE } from "../../shared/youtube.js";
import type {
  CandidateMomentDto,
  ClipDto,
  PaywallFeature,
  ProjectClipsResultDto,
  ProjectMomentsResultDto
} from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { ContextualPaywall } from "../components/ContextualPaywall.js";
import {
  DeleteConfirmationModal,
  type DeleteTarget
} from "../components/DeleteConfirmationModal.js";
import { PublishClipModal } from "../components/PublishClipModal.js";
import { MomentBulkToolbar } from "../components/project-review/MomentBulkToolbar.js";
import { MomentDetailPanel } from "../components/project-review/MomentDetailPanel.js";
import { MomentReviewCard } from "../components/project-review/MomentReviewCard.js";
import { ProjectReviewHeader } from "../components/project-review/ProjectReviewHeader.js";
import { RenderedClipsSection } from "../components/project-review/RenderedClipsSection.js";
import { SourceMomentTimeline } from "../components/project-review/SourceMomentTimeline.js";
import {
  Banner,
  HardwareChassis,
  LoadingChassis,
  SkeuoButton,
  Typography
} from "../components/ui/index.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { formatDuration } from "../lib/format.js";
import { navigate } from "../lib/router.js";
import "./review-board.css";

/**
 * Project moment review, progressive render queue, and clip editing/publishing page.
 */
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
  const [savingBoundaries, setSavingBoundaries] = useState(false);
  const [recoveringSource, setRecoveringSource] = useState(false);
  const recoveryFile = useRef<HTMLInputElement>(null);

  const loadVersion = useRef(0);
  const [clipLoadError, setClipLoadError] = useState(false);
  const [topNInput, setTopNInput] = useState<number>(3);
  const [clipsData, setClipsData] = useState<ProjectClipsResultDto | null>(null);
  const [startingRender, setStartingRender] = useState(false);
  const [export4kAvailable, setExport4kAvailable] = useState(false);
  const [editingClipId, setEditingClipId] = useState<string | null>(null);
  const [publishingClipId, setPublishingClipId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);

  const loadMoments = async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setError(null);
    setClipLoadError(false);
    setClipsData(null);
    void api.getProjectClips(projectId).then(clips => {
      if (loadVersion.current === version) setClipsData(current => current ?? clips);
    }).catch(() => {
      if (loadVersion.current === version) setClipLoadError(true);
    });
    try {
      const result = await api.getProjectMoments(projectId);
      if (loadVersion.current !== version) return;
      void refreshSession();
      setData(result);
      const firstMoment = result.moments[0] ?? result.weakerMoments[0] ?? null;
      setActiveMomentId(firstMoment?.id ?? null);
      if (result.moments.length > 0) {
        setTopNInput((prev) =>
          Math.max(1, Math.min(result.moments.length, prev || 3))
        );
      }
    } catch (err: unknown) {
      if (loadVersion.current !== version) return;
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to load moment analysis."
      );
    } finally {
      if (loadVersion.current === version) setLoading(false);
    }
  };

  useEffect(() => {
    void loadMoments();
    let current = true;
    void api.getPublicConfig().then(config => {
      if (current) setExport4kAvailable(config.export4kAvailable === true);
    }).catch(() => {});
    return () => { current = false; loadVersion.current++; };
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

  const isFreeTrialPlan = session?.user.plan === "free_trial";
  const isExpired = Boolean(data?.project.isExpired || data?.project.status === "expired");

  const reportActionError = (err: unknown, fallback: string) => {
    if (err instanceof ApiClientError && err.code === "TRIAL_EXPIRED") {
      setPaywallFeature("expired");
    } else {
      setActionError(err instanceof ApiClientError ? err.message : fallback);
    }
  };

  const guardUnexpired = (): boolean => {
    if (isExpired) {
      setPaywallFeature("expired");
      return false;
    }
    return true;
  };

  const handleToggleSelect = async (moment: CandidateMomentDto) => {
    if (!guardUnexpired()) return;
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await api.updateMoment(projectId, moment.id, {
        selected: !moment.selected
      });
      replaceMoment(res.moment);
    } catch (err: unknown) {
      reportActionError(err, "Could not update selection.");
    }
  };

  const handleAcceptSuggestedFix = async (moment: CandidateMomentDto) => {
    if (!guardUnexpired()) return;
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await api.updateMoment(projectId, moment.id, {
        applySuggestedFix: true
      });
      replaceMoment(res.moment);
      setActionNotice(
        `Applied suggested trim for "${res.moment.summary}" (${formatDuration(
          res.moment.startSec
        )} – ${formatDuration(res.moment.endSec)}).`
      );
    } catch (err: unknown) {
      reportActionError(err, "Could not apply suggested trim.");
    }
  };

  const handleSaveBoundaries = async (
    momentId: string,
    startSec: number,
    endSec: number
  ) => {
    if (!guardUnexpired()) return;
    setSavingBoundaries(true);
    setActionError(null);
    setActionNotice(null);

    try {
      const res = await api.updateMoment(projectId, momentId, {
        startSec,
        endSec
      });
      replaceMoment(res.moment);
      setActionNotice(
        `Updated boundaries for "${res.moment.summary}" to ${formatDuration(
          res.moment.startSec
        )} – ${formatDuration(res.moment.endSec)}.`
      );
    } catch (err: unknown) {
      reportActionError(err, "Invalid clip boundaries.");
    } finally {
      setSavingBoundaries(false);
    }
  };

  const handleBulkSelect = async (action: "select" | "reject", ids: string[]) => {
    if (ids.length === 0 || !guardUnexpired()) return;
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
      reportActionError(err, "Bulk update failed.");
    }
  };

  const handleGenerateTopN = async () => {
    if (!data || data.moments.length === 0 || !guardUnexpired()) return;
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
      setClipLoadError(false);
      setClipsData(renderRes);
      setActionNotice(
        `Rendering top ${res.selectedCount} ranked clip${
          res.selectedCount === 1 ? "" : "s"
        } progressively.`
      );
    } catch (err: unknown) {
      reportActionError(err, "Generate top N failed.");
    } finally {
      setStartingRender(false);
    }
  };

  const handleExport4k = async () => {
    if (!activeMoment || !guardUnexpired()) return;
    setActionError(null);
    setActionNotice(null);
    setStartingRender(true);
    try {
      const result = await api.renderProjectClips(projectId, {
        momentIds: [activeMoment.id], resolution: "2160p"
      });
      setClipsData(result);
      setActionNotice("Check Rendered clips for the 4K version. Existing clips are unchanged.");
    } catch (err: unknown) {
      reportActionError(err, "Could not export this moment in 4K.");
    } finally {
      setStartingRender(false);
    }
  };

  const handleRenderSelected = async () => {
    if (!data || !guardUnexpired()) return;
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
      setClipLoadError(false);
      setClipsData(renderRes);
      setActionNotice(
        `Started progressive rendering for ${chosenIds.length} selected clip${
          chosenIds.length === 1 ? "" : "s"
        }.`
      );
    } catch (err: unknown) {
      reportActionError(err, "Could not start rendering.");
    } finally {
      setStartingRender(false);
    }
  };

  const handleRetryClip = async (clipId: string) => {
    if (!guardUnexpired()) return;
    setActionError(null);
    try {
      await api.retryClip(clipId);
      const refreshed = await api.getProjectClips(projectId);
      setClipsData(refreshed);
    } catch (err: unknown) {
      reportActionError(err, "Could not retry clip render.");
    }
  };

  const handleSourceRecovery = async (file: File) => {
    if (recoveringSource || !guardUnexpired()) return;
    setRecoveringSource(true);
    setActionError(null);
    try {
      const queuedClips = clipsData?.clips.filter(clip => clip.renderError === SOURCE_UPLOAD_REQUIRED_MESSAGE) ?? [];
      const attached = await api.uploadSource({ file, recoveryProjectId: projectId });
      setData(current => current ? { ...current, source: attached.source } : current);
      const retries = await Promise.allSettled(queuedClips.map(clip => api.retryClip(clip.id)));
      setClipsData(await api.getProjectClips(projectId));
      setActionNotice(retries.some(result => result.status === "rejected")
        ? "Original attached. Use Retry render on any clips that didn’t restart."
        : "Original attached. The selected timestamps were kept and the exports restarted.");
    } catch (error: unknown) {
      reportActionError(error, "Could not attach the original video.");
    } finally {
      setRecoveringSource(false);
      if (recoveryFile.current) recoveryFile.current.value = "";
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
          <Typography as="h1" variant="headline-md" tone="default">
            Could not open project
          </Typography>
          <Banner tone="danger" role="alert">
            {error ?? "Project not found."}
          </Banner>
          <div>
            <SkeuoButton to="/dashboard/configure" variant="lime" size="md">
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
  const maxTopN = Math.min(qualityFraming.maxClipsCeiling, moments.length);

  const toggleBreakdown = (momentId: string) => {
    setExpandedScores((prev) => ({
      ...prev,
      [momentId]: !prev[momentId]
    }));
  };

  const renderMomentCard = (moment: CandidateMomentDto) => (
    <MomentReviewCard
      key={moment.id}
      moment={moment}
      isActive={activeMoment?.id === moment.id}
      isBreakdownOpen={Boolean(expandedScores[moment.id])}
      scoringNote={qualityFraming.scoringNote}
      onToggleSelect={(target) => void handleToggleSelect(target)}
      onSelectActive={setActiveMomentId}
      onToggleBreakdown={toggleBreakdown}
      onAcceptSuggestedFix={(target) => void handleAcceptSuggestedFix(target)}
    />
  );

  return (
    <AppShell>
      <div className="sv-stack-lg sv-review-page">
        <ProjectReviewHeader
          project={project}
          source={source}
          config={config}
          qualityFraming={qualityFraming}
          momentCount={moments.length}
          hasClips={Boolean(clipsData && clipsData.clips.length > 0)}
          isFreeTrialPlan={isFreeTrialPlan}
          isExpired={isExpired}
          onRequestPaywall={setPaywallFeature}
          onRequestDelete={setDeleteTarget}
        />

        <SourceMomentTimeline
          moments={moments}
          totalDuration={totalDuration}
          activeMomentId={activeMoment?.id ?? null}
          onSelectMoment={setActiveMomentId}
        />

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

        {export4kAvailable && (session?.user.plan === "pro" || session?.user.plan === "agency") && activeMoment ? (
          <div className="sv-stack-xs">
            <div>
              <SkeuoButton variant="ghost" size="sm"
                disabled={startingRender || isExpired || activeMoment.endSec - activeMoment.startSec > 60}
                onClick={() => void handleExport4k()}>
                Export current moment in 4K
              </SkeuoButton>
            </div>
            <Typography as="p" variant="label-sm" tone="muted">
              Standard export is 1080p. 4K is a separate export for moments up to 60 seconds,
              only if the original supports it. Source quality is checked when you export.
            </Typography>
          </div>
        ) : null}

        {moments.length > 0 ? (
          <MomentBulkToolbar
            totalMoments={moments.length}
            totalSelectedCount={totalSelectedCount}
            canRejectSelected={selectedMoments.length > 0}
            maxTopN={maxTopN}
            topNInput={topNInput}
            startingRender={startingRender}
            onTopNChange={(val) => setTopNInput(Math.max(1, Math.min(qualityFraming.maxClipsCeiling, val)))}
            onSelectAll={() =>
              void handleBulkSelect(
                "select",
                moments.map((m) => m.id)
              )
            }
            onRejectSelected={() =>
              void handleBulkSelect(
                "reject",
                selectedMoments.map((m) => m.id)
              )
            }
            onRenderSelected={() => void handleRenderSelected()}
            onGenerateTopN={() => void handleGenerateTopN()}
          />
        ) : null}

        {clipLoadError && !clipsData ? (
          <Banner tone="danger" role="status">
            Couldn’t load previous exports. Reload this page to try again.
          </Banner>
        ) : null}

        {!isExpired && source.kind === "youtube" && (
          source.failureCode === SOURCE_UPLOAD_REQUIRED_CODE ||
          clipsData?.clips.some(clip => clip.renderError === SOURCE_UPLOAD_REQUIRED_MESSAGE)
        ) ? (
          <Banner tone="warning" role="status" title="Original video needed">
            <div className="sv-stack-sm">
              <span>YouTube blocked access. Upload the same full-length video to finish the selected clips.</span>
              <input ref={recoveryFile} type="file" accept="video/*,.mkv,.mov"
                hidden aria-label="Original video for this project"
                onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  if (file) void handleSourceRecovery(file);
                }} />
              <SkeuoButton variant="tab" size="sm" disabled={recoveringSource} onClick={() => recoveryFile.current?.click()}>
                {recoveringSource ? "Attaching original…" : "Upload original to this project"}
              </SkeuoButton>
            </div>
          </Banner>
        ) : null}

        {clipsData && clipsData.clips.length > 0 ? (
          <RenderedClipsSection
            clipsData={clipsData}
            youtubeSource={source.kind === "youtube"}
            aspectRatio={config.aspectRatio}
            totalDuration={totalDuration}
            isFreeTrialPlan={isFreeTrialPlan}
            isExpired={isExpired}
            editingClipId={editingClipId}
            onEditClip={setEditingClipId}
            onCloseEditor={() => setEditingClipId(null)}
            onClipUpdated={handleClipUpdated}
            onPublishClip={setPublishingClipId}
            onRetryClip={(clipId) => void handleRetryClip(clipId)}
            onDeleteClip={setDeleteTarget}
            onRequestPaywall={setPaywallFeature}
          />
        ) : null}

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
              <div className="sv-row-between sv-row-wrap sv-gap-md">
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
                <Typography variant="body-md" tone="muted" className="sv-text-sm">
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

        {(moments.length > 0 || (showWeaker && weakerMoments.length > 0)) && (
          <div className="sv-review-layout">
            <div className="sv-stack-md" data-testid="moment-ranked-list">
              {moments.map(renderMomentCard)}
            </div>

            {activeMoment ? (
              <MomentDetailPanel
                activeMoment={activeMoment}
                aspectRatio={config.aspectRatio}
                totalDuration={totalDuration}
                transcriptCues={transcriptCues}
                youtubePreviewProjectId={data.youtubeMomentPreviewAvailable && !isExpired ? projectId : undefined}
                savingBoundaries={savingBoundaries}
                onSaveBoundaries={handleSaveBoundaries}
              />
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
            navigate("/dashboard");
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
