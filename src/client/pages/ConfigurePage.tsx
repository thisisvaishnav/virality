import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  ASPECT_RATIOS,
  CAPTION_STYLES,
  CLIP_TYPES,
  CLIP_TYPE_LABELS,
  QUALITY_MODES,
  QUALITY_MODE_LABELS,
  SPLIT_RATIOS,
  SPLIT_SCREEN_PRESETS,
  SUPPORTED_LANGUAGES,
  type AspectRatio,
  type BalanceSummaryDto,
  type ClipType,
  type CostPreviewDto,
  type DurationMode,
  type OutOfMinutesOptionsDto,
  type PaywallFeature,
  type ProjectDto,
  type QualityMode,
  type SourceDto,
  type SourceIngestResultDto,
  type WorkspacePresetDto
} from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { ContextualPaywall } from "../components/ContextualPaywall.js";
import { LookPreview } from "../components/LookPreview.js";
import { OutOfMinutesModal } from "../components/OutOfMinutesModal.js";
import { PendingSourceSummary } from "../components/PendingSourceSummary.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { clearPendingAuthIntent, clearStoredPendingSource } from "../lib/pending-source.js";
import { Link, navigate, useLocation } from "../lib/router.js";
import { preloadWaitingGame } from "../lib/waiting-game-loader.js";

const CLIP_TYPE_DESCRIPTIONS: Record<ClipType, string> = {
  viral_clips: "Broadly strong short-form moments prioritized across hook, retention, and clarity.",
  memorable_phrases: "Sharp, quotable one-liners and high-impact statements.",
  topic_clips: "Self-contained discussion segments weighted for clarity and full context.",
  jokes_funny_moments: "Comedic payoffs weighted for emotion and punchline timing."
};

function isClipType(value: string): value is ClipType {
  return (CLIP_TYPES as readonly string[]).includes(value);
}

function isAspectRatio(value: string): value is AspectRatio {
  return (ASPECT_RATIOS as readonly string[]).includes(value);
}

function formatSeconds(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatResetDate(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) {
    return isoDate;
  }
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC"
  });
}

function formatPlanName(plan: BalanceSummaryDto["plan"]): string {
  if (plan === "pro") return "Pro";
  if (plan === "agency") return "Agency";
  return "Free Trial";
}

export function ConfigurePage() {
  const { session, loading: authLoading, refreshSession } = useAuth();
  const { search } = useLocation();
  const ws = session?.activeWorkspace;
  const queryProjectId = new URLSearchParams(search).get("projectId") || undefined;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const trackedInitialViewRef = useRef(false);
  const lastPendingInspectedRef = useRef<string | null>(null);

  const [sourceUrl, setSourceUrl] = useState(session?.pendingSource?.url ?? "");
  const [loadedSource, setLoadedSource] = useState<SourceDto | null>(null);
  const [loadedProject, setLoadedProject] = useState<ProjectDto | null>(null);
  const [balance, setBalance] = useState<BalanceSummaryDto | null>(null);
  const [costPreview, setCostPreview] = useState<CostPreviewDto | null>(null);
  const [oomOptions, setOomOptions] = useState<OutOfMinutesOptionsDto | null>(null);

  const [youtubeFailure, setYoutubeFailure] = useState<{
    code: string;
    message: string;
  } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [pendingInspectionTitle, setPendingInspectionTitle] = useState<string | null>(
    session?.pendingSource?.meta?.title ?? null
  );
  const [pendingInspectionDurationSec, setPendingInspectionDurationSec] = useState<number | null>(
    session?.pendingSource?.meta?.durationSec ?? null
  );

  const [loadingSource, setLoadingSource] = useState(false);
  const [loadingProject, setLoadingProject] = useState(Boolean(queryProjectId));
  const [uploadingFile, setUploadingFile] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [generatingClips, setGeneratingClips] = useState(false);
  const [paywallFeature, setPaywallFeature] = useState<PaywallFeature | null>(null);

  // Configuration state prefilled from active workspace
  const [clipType, setClipType] = useState<ClipType>(ws?.defaultClipType ?? "viral_clips");
  const [durationMode, setDurationMode] = useState<DurationMode>(ws?.durationMode ?? "auto");
  const [durationMinSec, setDurationMinSec] = useState<number>(ws?.durationMinSec ?? 20);
  const [durationMaxSec, setDurationMaxSec] = useState<number>(ws?.durationMaxSec ?? 60);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(ws?.aspectRatio ?? "9:16");
  const [language, setLanguage] = useState<string>(ws?.language ?? "en");
  const [qualityMode, setQualityMode] = useState<QualityMode>(ws?.qualityMode ?? "balanced");
  const [timeframeStartSec, setTimeframeStartSec] = useState<number>(0);
  const [timeframeEndSec, setTimeframeEndSec] = useState<number>(
    session?.pendingSource?.meta?.durationSec ?? 0
  );

  const [autoHook, setAutoHook] = useState<boolean>(ws?.autoHook ?? true);
  const [smartReframing, setSmartReframing] = useState<boolean>(
    ws?.smartReframing ?? true
  );
  const [aiMusic, setAiMusic] = useState<boolean>(ws?.aiMusic ?? false);

  const [captionStyle, setCaptionStyle] = useState<string>(ws?.captionStyle ?? "bold_lime");
  const [splitScreenEnabled, setSplitScreenEnabled] = useState<boolean>(
    ws?.splitScreenEnabled ?? false
  );
  const [splitScreenPreset, setSplitScreenPreset] = useState<string>(
    ws?.splitScreenPreset ?? SPLIT_SCREEN_PRESETS[0].id
  );
  const [splitRatio, setSplitRatio] = useState<string>(ws?.splitRatio ?? "50:50");
  const [presets, setPresets] = useState<WorkspacePresetDto[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>("");
  const [newPresetName, setNewPresetName] = useState<string>("");
  const [savingPreset, setSavingPreset] = useState<boolean>(false);

  const hasSession = session !== null;
  const hideWaitingGame = session?.user.hideWaitingGame ?? true;

  // Preload the waiting game chunk in the background unless the Actor has permanently hidden it
  useEffect(() => {
    if (authLoading || !hasSession) {
      return;
    }
    void preloadWaitingGame({ hideWaitingGame });
  }, [authLoading, hasSession, hideWaitingGame]);

  // Sync URL from pending source when session arrives
  useEffect(() => {
    if (session?.pendingSource?.url && !sourceUrl) {
      setSourceUrl(session.pendingSource.url);
    }
  }, [session?.pendingSource?.url, sourceUrl]);

  // Prefill configuration when active workspace changes
  useEffect(() => {
    if (!ws) {
      return;
    }
    setSelectedPresetId("");
    setClipType(ws.defaultClipType);
    setDurationMode(ws.durationMode);
    setDurationMinSec(ws.durationMinSec);
    setDurationMaxSec(ws.durationMaxSec);
    setAspectRatio(ws.aspectRatio);
    setLanguage(ws.language);
    setQualityMode(ws.qualityMode);
    setAutoHook(ws.autoHook);
    setSmartReframing(ws.smartReframing);
    setAiMusic(ws.aiMusic);
    setCaptionStyle(ws.captionStyle);
    setSplitScreenEnabled(ws.splitScreenEnabled);
    setSplitScreenPreset(ws.splitScreenPreset ?? SPLIT_SCREEN_PRESETS[0].id);
    setSplitRatio(ws.splitRatio);
  }, [ws]);

  const applyIngestResult = (result: SourceIngestResultDto) => {
    setLoadedSource(result.source);
    setLoadedProject(result.project);
    if (result.source.youtubeUrl) {
      setSourceUrl(result.source.youtubeUrl);
    }
    setBalance(result.balance);
    setCostPreview(result.costPreview);
    setClipType(result.config.clipType);
    setDurationMode(result.config.durationMode);
    setDurationMinSec(result.config.resolvedDurationMinSec);
    setDurationMaxSec(result.config.resolvedDurationMaxSec);
    setAspectRatio(result.config.aspectRatio);
    setLanguage(result.config.language);
    setQualityMode(result.config.qualityMode);
    setTimeframeStartSec(result.config.timeframeStartSec);
    setTimeframeEndSec(result.config.timeframeEndSec);
    setAutoHook(result.config.autoHook);
    setSmartReframing(result.config.smartReframing);
    setAiMusic(result.config.aiMusic);
    setCaptionStyle(result.config.captionStyle);
    setSplitScreenEnabled(result.config.splitScreenEnabled);
    setSplitScreenPreset(result.config.splitScreenPreset ?? SPLIT_SCREEN_PRESETS[0].id);
    setSplitRatio(result.config.splitRatio);
    setYoutubeFailure(null);
    setUploadError(null);
    setSavedNotice(null);
  };

  // Load existing project when navigated with ?projectId=...
  useEffect(() => {
    if (!session || !queryProjectId || loadedProject?.id === queryProjectId) {
      setLoadingProject(false);
      return;
    }
    let cancelled = false;
    setLoadingProject(true);
    void api
      .getProject(queryProjectId)
      .then((details) => {
        if (!cancelled) {
          applyIngestResult(details);
        }
      })
      .catch(() => {
        // Ignore invalid projectId query
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingProject(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [session, queryProjectId, loadedProject?.id]);

  // Load initial configure context (balance, reset date, cost preview) and track configure_viewed once
  useEffect(() => {
    if (!session || !ws) {
      return;
    }
    let cancelled = false;
    const shouldTrack = !trackedInitialViewRef.current;
    trackedInitialViewRef.current = true;
    void api
      .getConfigureContext({
        projectId: loadedProject?.id,
        timeframeStartSec,
        timeframeEndSec,
        language,
        track: shouldTrack
      })
      .then((ctx) => {
        if (cancelled) {
          return;
        }
        setBalance(ctx.balance);
        setCostPreview(ctx.costPreview);
        setPresets(ctx.presets ?? []);
      })
      .catch(() => {
        // Non-fatal preview refresh failure
      });
    return () => {
      cancelled = true;
    };
  }, [session, ws, loadedProject?.id, timeframeStartSec, timeframeEndSec, language]);

  // Non-mutating metadata preview when arriving with a pending source from signup/verify
  useEffect(() => {
    const pendingUrl = session?.pendingSource?.url;
    if (!pendingUrl || loadedSource || lastPendingInspectedRef.current === pendingUrl) {
      return;
    }
    lastPendingInspectedRef.current = pendingUrl;
    void api
      .inspectYouTube(pendingUrl)
      .then((meta) => {
        setYoutubeFailure(null);
        setPendingInspectionTitle(meta.title);
        setPendingInspectionDurationSec(meta.durationSec);
        setTimeframeStartSec(0);
        setTimeframeEndSec(meta.durationSec);
      })
      .catch((err: unknown) => {
        if (err instanceof ApiClientError) {
          setYoutubeFailure({ code: err.code, message: err.message });
        }
      });
  }, [session?.pendingSource?.url, loadedSource]);

  if (!session || !ws) {
    return null;
  }

  if (loadingProject) {
    return (
      <AppShell>
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            Loading project configuration...
          </p>
        </div>
      </AppShell>
    );
  }

  const handleDismissPending = async () => {
    clearStoredPendingSource();
    clearPendingAuthIntent();
    setSourceUrl("");
    setPendingInspectionTitle(null);
    setPendingInspectionDurationSec(null);
    setYoutubeFailure(null);
    await refreshSession();
  };

  const handleLoadYouTube = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = sourceUrl.trim();
    if (!trimmed) {
      setYoutubeFailure({
        code: "INVALID_YOUTUBE_URL",
        message: "Paste a YouTube link or upload a video file below."
      });
      return;
    }

    setLoadingSource(true);
    setYoutubeFailure(null);
    setSaveError(null);
    setSavedNotice(null);

    try {
      const result = await api.ingestYouTube({
        url: trimmed,
        workspaceId: ws.id,
        resumePending: Boolean(session.pendingSource)
      });
      applyIngestResult(result);
      if (session.pendingSource) {
        clearStoredPendingSource();
        clearPendingAuthIntent();
        await refreshSession();
      }
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setYoutubeFailure({ code: err.code, message: err.message });
      } else {
        setYoutubeFailure({
          code: "YOUTUBE_ERROR",
          message: "Unable to inspect that YouTube video. Upload a file manually instead."
        });
      }
    } finally {
      setLoadingSource(false);
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    setUploadingFile(true);
    setUploadError(null);
    setSaveError(null);
    setSavedNotice(null);

    try {
      const result = await api.uploadSource({
        file,
        workspaceId: ws.id,
        resumePending: Boolean(session.pendingSource)
      });
      applyIngestResult(result);
      if (session.pendingSource) {
        clearStoredPendingSource();
        clearPendingAuthIntent();
        await refreshSession();
      }
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setUploadError(err.message);
      } else {
        setUploadError("Upload failed. Choose an MP4, MOV, or WebM video file.");
      }
    } finally {
      setUploadingFile(false);
    }
  };

  const saveCurrentConfig = async (): Promise<SourceIngestResultDto | null> => {
    let targetProject = loadedProject;
    let targetSource = loadedSource;

    if (!targetProject) {
      if (!sourceUrl.trim()) {
        setSaveError("Load a YouTube link or upload a video file before continuing.");
        return null;
      }
      const ingested = await api.ingestYouTube({
        url: sourceUrl.trim(),
        workspaceId: ws.id,
        resumePending: Boolean(session.pendingSource)
      });
      targetProject = ingested.project;
      targetSource = ingested.source;
      setLoadedProject(ingested.project);
      setLoadedSource(ingested.source);
    }

    const maxDuration = targetSource?.durationSec ?? 0;
    const effectiveEnd =
      timeframeEndSec > 0
        ? timeframeEndSec
        : maxDuration > 0
          ? maxDuration
          : 480;

    const updated = await api.updateProjectConfig(targetProject.id, {
      clipType,
      durationMode,
      durationMinSec: durationMode === "auto" ? ws.durationMinSec : durationMinSec,
      durationMaxSec: durationMode === "auto" ? ws.durationMaxSec : durationMaxSec,
      aspectRatio,
      language,
      qualityMode,
      timeframeStartSec,
      timeframeEndSec: effectiveEnd,
      autoHook,
      smartReframing,
      aiMusic,
      captionStyle,
      fontFamily: ws.fontFamily,
      primaryColor: ws.primaryColor,
      accentColor: ws.accentColor,
      splitScreenEnabled,
      splitScreenPreset: splitScreenEnabled ? splitScreenPreset : null,
      splitRatio,
      resumePending: Boolean(session.pendingSource)
    });

    applyIngestResult(updated);
    if (session.pendingSource) {
      clearStoredPendingSource();
      clearPendingAuthIntent();
      await refreshSession();
    }
    return updated;
  };

  const handleSaveConfig = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaveError(null);
    setSavedNotice(null);
    setSavingConfig(true);

    try {
      const updated = await saveCurrentConfig();
      if (updated) {
        setSavedNotice(
          `Configuration saved for "${updated.project.title}" — ready to generate clips.`
        );
      }
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        if (
          err.code === "PRIVATE_VIDEO" ||
          err.code === "DELETED_VIDEO" ||
          err.code === "REGION_RESTRICTED" ||
          err.code === "INVALID_YOUTUBE_URL"
        ) {
          setYoutubeFailure({ code: err.code, message: err.message });
        }
        setSaveError(err.message);
      } else {
        setSaveError("Could not save configuration.");
      }
    } finally {
      setSavingConfig(false);
    }
  };

  const handleGenerateClips = async () => {
    setSaveError(null);
    setSavedNotice(null);
    setGeneratingClips(true);

    try {
      const updated = await saveCurrentConfig();
      if (!updated) {
        return;
      }
      if (
        (updated.costPreview.exceedsBalance || updated.costPreview.exceedsTrialCap) &&
        updated.costPreview.outOfMinutes
      ) {
        setOomOptions(updated.costPreview.outOfMinutes);
        return;
      }
      const queued = await api.enqueueAnalysis(updated.project.id, {
        clipType,
        qualityMode,
        timeframeStartSec: updated.config.timeframeStartSec,
        timeframeEndSec: updated.config.timeframeEndSec
      });
      navigate(`/app/jobs/${queued.job.id}`);
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        const details = err.details as { options?: OutOfMinutesOptionsDto } | undefined;
        if (err.status === 402 && details?.options) {
          setOomOptions(details.options);
        } else {
          setSaveError(err.message);
          if (err.code === "TRIAL_SOURCE_CAP_EXCEEDED") {
            setPaywallFeature("source_cap");
          } else if (err.code === "TRIAL_ATTEMPT_USED" || err.code === "TRIAL_ABUSE_GUARD") {
            setPaywallFeature("trial_used");
          } else if (err.code === "TRIAL_EXPIRED") {
            setPaywallFeature("expired");
          } else if (err.code === "TRIAL_UPGRADE_REQUIRED") {
            const featureDetails = err.details as { feature?: PaywallFeature } | undefined;
            setPaywallFeature(featureDetails?.feature ?? "edit");
          }
        }
      } else {
        setSaveError("Moment analysis failed. Please try again.");
      }
    } finally {
      setGeneratingClips(false);
    }
  };

  const maxSourceDuration =
    loadedSource?.durationSec ?? pendingInspectionDurationSec ?? 0;
  const resolvedMinSec =
    durationMode === "auto" ? ws.durationMinSec : durationMinSec;
  const resolvedMaxSec =
    durationMode === "auto" ? ws.durationMaxSec : durationMaxSec;

  const handleSelectPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    setSaveError(null);
    if (!presetId) {
      setClipType(ws.defaultClipType);
      setDurationMode(ws.durationMode);
      setDurationMinSec(ws.durationMinSec);
      setDurationMaxSec(ws.durationMaxSec);
      setAspectRatio(ws.aspectRatio);
      setLanguage(ws.language);
      setQualityMode(ws.qualityMode);
      setAutoHook(ws.autoHook);
      setSmartReframing(ws.smartReframing);
      setAiMusic(ws.aiMusic);
      setCaptionStyle(ws.captionStyle);
      setSplitScreenEnabled(ws.splitScreenEnabled);
      setSplitScreenPreset(ws.splitScreenPreset ?? SPLIT_SCREEN_PRESETS[0].id);
      setSplitRatio(ws.splitRatio);
      setSavedNotice(`Reset settings to workspace "${ws.name}" defaults.`);
      return;
    }
    const preset = presets.find((p) => p.id === presetId);
    if (!preset) {
      return;
    }
    setClipType(preset.config.clipType);
    setDurationMode(preset.config.durationMode);
    setDurationMinSec(preset.config.durationMinSec);
    setDurationMaxSec(preset.config.durationMaxSec);
    setAspectRatio(preset.config.aspectRatio);
    setLanguage(preset.config.language);
    setQualityMode(preset.config.qualityMode);
    setAutoHook(preset.config.autoHook);
    setSmartReframing(preset.config.smartReframing);
    setAiMusic(preset.config.aiMusic);
    setCaptionStyle(preset.config.captionStyle);
    setSplitScreenEnabled(preset.config.splitScreenEnabled);
    setSplitScreenPreset(preset.config.splitScreenPreset ?? SPLIT_SCREEN_PRESETS[0].id);
    setSplitRatio(preset.config.splitRatio);
    setSavedNotice(`Applied named preset "${preset.name}".`);
  };

  const handleSaveAsPreset = async () => {
    const trimmed = newPresetName.trim();
    if (!trimmed) {
      return;
    }
    setSavingPreset(true);
    setSaveError(null);
    try {
      const res = await api.createWorkspacePreset(ws.id, {
        name: trimmed,
        config: {
          clipType,
          durationMode,
          durationMinSec: resolvedMinSec,
          durationMaxSec: resolvedMaxSec,
          aspectRatio,
          language,
          qualityMode,
          autoHook,
          smartReframing,
          aiMusic,
          captionStyle,
          fontFamily: ws.fontFamily,
          primaryColor: ws.primaryColor,
          accentColor: ws.accentColor,
          splitScreenEnabled,
          splitScreenPreset: splitScreenEnabled ? splitScreenPreset : null,
          splitRatio
        }
      });
      setPresets((prev) => [...prev, res.preset]);
      setSelectedPresetId(res.preset.id);
      setNewPresetName("");
      setSavedNotice(`Saved "${res.preset.name}" to ${ws.name} presets.`);
    } catch (err: unknown) {
      setSaveError(
        err instanceof ApiClientError ? err.message : "Could not save named preset."
      );
    } finally {
      setSavingPreset(false);
    }
  };

  const activePreset = presets.find((p) => p.id === selectedPresetId) ?? null;

  return (
    <AppShell>
      <div className="stack-lg">
        <div className="stack-sm">
          <h1 style={{ margin: 0, fontSize: "1.875rem" }}>Configure Clip Run</h1>
          <p className="muted" style={{ margin: 0 }}>
            Prefilled from <strong>{ws.name}</strong>. Override only what differs for this
            video.
          </p>
        </div>

        {session.pendingSource ? (
          <PendingSourceSummary
            pendingSource={{
              url: session.pendingSource.url,
              meta:
                session.pendingSource.meta ||
                pendingInspectionTitle ||
                pendingInspectionDurationSec !== null
                  ? {
                      ...session.pendingSource.meta,
                      ...(pendingInspectionTitle && !session.pendingSource.meta?.title
                        ? { title: pendingInspectionTitle }
                        : {}),
                      ...(pendingInspectionDurationSec !== null &&
                      session.pendingSource.meta?.durationSec === undefined
                        ? {
                            durationSec: pendingInspectionDurationSec,
                            requiredMinutes: Math.max(
                              1,
                              Math.ceil(pendingInspectionDurationSec / 60)
                            )
                          }
                        : {})
                    }
                  : null
            }}
            heading="Pending video preserved from signup"
            testId="configure-pending-source"
            onClear={() => void handleDismissPending()}
          />
        ) : null}

        {/* Source Ingestion Panel: YouTube Link + Manual Upload Fallback */}
        <section className="card stack-md" data-testid="source-ingestion-panel">
          <div className="row-between">
            <h2 style={{ margin: 0, fontSize: "1.125rem" }}>Add source video</h2>
            <span className="badge">YouTube link or direct upload</span>
          </div>

          <form className="source-url-form" onSubmit={handleLoadYouTube}>
            <div className="field" style={{ flex: "1 1 320px" }}>
              <label htmlFor="configure-source-url">YouTube source URL</label>
              <input
                id="configure-source-url"
                type="url"
                className="input"
                placeholder="Paste a YouTube link"
                value={sourceUrl}
                onChange={(event) => setSourceUrl(event.target.value)}
              />
            </div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={loadingSource}
              style={{ alignSelf: "flex-end" }}
            >
              {loadingSource ? "Inspecting..." : "Load YouTube video"}
            </button>
          </form>

          {youtubeFailure ? (
            <div
              className="error-banner stack-sm"
              role="alert"
              data-testid="youtube-error-banner"
            >
              <div className="row-between">
                <strong>YouTube video unavailable ({youtubeFailure.code})</strong>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Upload video file instead
                </button>
              </div>
              <span>{youtubeFailure.message}</span>
            </div>
          ) : null}

          <div className="card-subtle stack-sm" data-testid="manual-upload-panel">
            <div className="row-between">
              <div className="stack-sm" style={{ gap: "2px" }}>
                <label
                  htmlFor="configure-manual-upload"
                  style={{ fontWeight: 600, fontSize: "0.9375rem" }}
                >
                  Upload video file
                </label>
                <span className="muted" style={{ fontSize: "0.8125rem" }}>
                  MP4, MOV, or WebM for client footage or restricted YouTube videos.
                </span>
              </div>
              <input
                ref={fileInputRef}
                id="configure-manual-upload"
                type="file"
                accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
                onChange={(event) => void handleFileChange(event)}
                disabled={uploadingFile}
              />
            </div>
            {uploadingFile ? (
              <span className="muted" style={{ fontSize: "0.875rem" }}>
                Probing video metadata...
              </span>
            ) : null}
            {uploadError ? (
              <div className="error-banner" role="alert">
                {uploadError}
              </div>
            ) : null}
          </div>

          {loadedSource && loadedProject ? (
            <div className="source-loaded-card" data-testid="loaded-source-card">
              <div className="row-between">
                <div className="stack-sm" style={{ gap: "4px" }}>
                  <span className="badge badge-lime">
                    {loadedSource.kind === "youtube" ? "YouTube source" : "Uploaded file"} ·{" "}
                    {loadedProject.status}
                  </span>
                  <strong>{loadedSource.title}</strong>
                  <span className="muted" style={{ fontSize: "0.875rem" }}>
                    Duration: {formatSeconds(loadedSource.durationSec)} ({loadedSource.durationSec}s)
                  </span>
                </div>
                {loadedSource.thumbnailUrl ? (
                  <img
                    src={loadedSource.thumbnailUrl}
                    alt={loadedSource.title}
                    className="source-thumb"
                  />
                ) : null}
              </div>
            </div>
          ) : null}
        </section>

        {/* Cost, Balance, & Reset Date Summary */}
        <section className="card" data-testid="configure-cost-summary">
          <div className="row-between">
            <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>
              Processing minute estimate &amp; balance
            </h2>
            {balance ? (
              <span className="badge">
                {formatPlanName(balance.plan)} · {balance.monthlyLimitMinutes} min/mo
              </span>
            ) : null}
          </div>

          <div className="kv-list">
            <div className="kv-item">
              <span className="kv-label">Estimated cost (selected timeframe)</span>
              <span className="kv-value" data-testid="cost-estimated-minutes">
                {costPreview?.billedMinutes ?? 0} processing min
                {costPreview && costPreview.reusedMinutes > 0
                  ? ` (${costPreview.reusedMinutes} min cached)`
                  : ""}
              </span>
            </div>

            <div className="kv-item">
              <span className="kv-label">Remaining balance</span>
              <span className="kv-value" data-testid="cost-remaining-balance">
                {balance
                  ? balance.topupRemainingMinutes > 0
                    ? `${balance.remainingMinutes} min remaining (${balance.monthlyRemainingMinutes} monthly + ${balance.topupRemainingMinutes} top-up)`
                    : `${balance.remainingMinutes} min remaining`
                  : "Loading..."}
              </span>
            </div>

            <div className="kv-item">
              <span className="kv-label">Monthly reset date</span>
              <span className="kv-value" data-testid="cost-reset-date">
                {balance ? formatResetDate(balance.resetDate) : "Loading..."}
              </span>
            </div>
          </div>

          {costPreview && costPreview.reusedMinutes > 0 ? (
            <div
              className="pending-source-banner"
              style={{ marginTop: "12px" }}
              data-testid="cost-cache-reuse-note"
            >
              <strong>
                Cached transcript reuse: {costPreview.reusedMinutes} min reused ·{" "}
                {costPreview.billedMinutes} newly billed min
              </strong>
              <span style={{ fontSize: "0.875rem" }}>
                {costPreview.billedMinutes === 0
                  ? "Rerunning with updated clip type or quality settings reuses your cached transcript at 0 minute cost."
                  : `Expanding beyond the cached timeframe charges only the ${costPreview.billedMinutes} newly uncovered source minutes.`}
              </span>
            </div>
          ) : null}

          {costPreview?.exceedsBalance || costPreview?.exceedsTrialCap ? (
            <div
              className="error-banner stack-sm"
              style={{ marginTop: "12px" }}
              role="status"
              data-testid={costPreview.exceedsTrialCap ? "trial-cap-banner" : "balance-cap-banner"}
            >
              <span>
                {costPreview.exceedsTrialCap
                  ? "Selected timeframe exceeds the 10-minute Free Trial cap. Trim the processing timeframe below or upgrade for longer sources."
                  : "Selected timeframe exceeds your remaining minute balance. Zero automatic overages apply—trim the timeframe, buy a top-up pack, or upgrade."}
              </span>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                {costPreview.exceedsTrialCap ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="trim-to-10m-btn"
                      onClick={() => {
                        setTimeframeStartSec(0);
                        setTimeframeEndSec(
                          maxSourceDuration > 0 ? Math.min(600, maxSourceDuration) : 600
                        );
                      }}
                    >
                      Trim to first 10:00
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      data-testid="trial-cap-upgrade-btn"
                      onClick={() => setPaywallFeature("source_cap")}
                    >
                      Upgrade for longer videos
                    </button>
                  </>
                ) : null}
                {costPreview.outOfMinutes ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="open-oom-modal-btn"
                    onClick={() => setOomOptions(costPreview.outOfMinutes)}
                  >
                    Review trim, top-up &amp; upgrade options
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>

        {/* 4-Section Configure Form */}
        <form className="stack-lg" onSubmit={handleSaveConfig}>
          {/* Named Workspace Preset Selector */}
          <section className="card stack-sm" data-testid="configure-preset-bar">
            <div className="row-between">
              <div className="stack-sm" style={{ gap: "2px" }}>
                <label
                  htmlFor="configure-preset-select"
                  style={{ fontWeight: 600, fontSize: "0.9375rem" }}
                >
                  Named Configure preset ({ws.name})
                </label>
                <span className="muted" style={{ fontSize: "0.8125rem" }}>
                  Switch between saved client setups or save these overrides as a reusable preset.
                </span>
              </div>
              <Link to="/app/workspaces" className="badge">
                Manage workspaces &amp; presets
              </Link>
            </div>
            <div className="source-url-form">
              <select
                id="configure-preset-select"
                data-testid="configure-preset-select"
                className="input"
                style={{ flex: "1 1 220px" }}
                value={selectedPresetId}
                onChange={(event) => handleSelectPreset(event.target.value)}
              >
                <option value="">Workspace defaults ({ws.name})</option>
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name}
                  </option>
                ))}
              </select>
              <input
                type="text"
                aria-label="New preset name"
                className="input"
                style={{ flex: "1 1 180px" }}
                placeholder="Save current as preset..."
                value={newPresetName}
                onChange={(event) => setNewPresetName(event.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm"
                data-testid="configure-save-preset-btn"
                disabled={savingPreset || !newPresetName.trim()}
                onClick={() => void handleSaveAsPreset()}
              >
                {savingPreset ? "Saving..." : "Save preset"}
              </button>
            </div>
          </section>

          {/* 1. Clip Type (prominently first) */}
          <section className="card card-prominent stack-md" data-testid="configure-section-clip-type">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: "1.25rem" }}>1. Clip Type</h2>
              <span className="badge badge-lime">Primary scoring target</span>
            </div>
            <div className="field">
              <label htmlFor="configure-clip-type">1. Clip type</label>
              <select
                id="configure-clip-type"
                className="input"
                value={clipType}
                onChange={(event) => {
                  const next = event.target.value;
                  if (isClipType(next)) {
                    setClipType(next);
                  }
                }}
              >
                {CLIP_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {CLIP_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
              <span className="muted" style={{ fontSize: "0.875rem" }}>
                {CLIP_TYPE_DESCRIPTIONS[clipType]}
              </span>
            </div>

            <div className="field">
              <label htmlFor="configure-quality-mode">Quality control</label>
              <select
                id="configure-quality-mode"
                className="input"
                value={qualityMode}
                onChange={(event) => {
                  const val = event.target.value;
                  if ((QUALITY_MODES as readonly string[]).includes(val)) {
                    setQualityMode(val as QualityMode);
                  }
                }}
              >
                {QUALITY_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {QUALITY_MODE_LABELS[mode]}
                  </option>
                ))}
              </select>
              <span className="muted" style={{ fontSize: "0.8125rem" }}>
                Returns up to 20 quality clips without padding weak segments.
              </span>
            </div>
          </section>

          {/* 2. Core Settings */}
          <section className="card stack-md" data-testid="configure-section-core">
            <h2 style={{ margin: 0, fontSize: "1.125rem" }}>2. Core settings</h2>

            <div className="grid-2">
              <div className="field">
                <label htmlFor="configure-duration-mode">Clip duration</label>
                <select
                  id="configure-duration-mode"
                  className="input"
                  value={durationMode}
                  onChange={(event) => {
                    const next = event.target.value === "custom" ? "custom" : "auto";
                    setDurationMode(next);
                    if (next === "auto") {
                      setDurationMinSec(ws.durationMinSec);
                      setDurationMaxSec(ws.durationMaxSec);
                    }
                  }}
                >
                  <option value="auto">
                    Auto ({ws.durationMinSec}s–{ws.durationMaxSec}s workspace range)
                  </option>
                  <option value="custom">Custom duration range</option>
                </select>
                <span
                  className="muted"
                  style={{ fontSize: "0.8125rem" }}
                  data-testid="resolved-duration-readout"
                >
                  Target length: {resolvedMinSec}s–{resolvedMaxSec}s
                  {durationMode === "auto" ? ` (Auto from ${ws.name})` : ""}
                </span>
              </div>

              <div className="field">
                <label htmlFor="configure-aspect-ratio">Aspect ratio</label>
                <select
                  id="configure-aspect-ratio"
                  aria-label="2. Aspect ratio"
                  className="input"
                  value={aspectRatio}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (isAspectRatio(next)) {
                      setAspectRatio(next);
                    }
                  }}
                >
                  {ASPECT_RATIOS.map((ratio) => (
                    <option key={ratio} value={ratio}>
                      {ratio}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {durationMode === "custom" ? (
              <div className="grid-2">
                <div className="field">
                  <label htmlFor="configure-duration-min">Min clip duration (sec)</label>
                  <input
                    id="configure-duration-min"
                    type="number"
                    min={5}
                    max={180}
                    className="input"
                    value={durationMinSec}
                    onChange={(event) => setDurationMinSec(Number(event.target.value) || 5)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="configure-duration-max">Max clip duration (sec)</label>
                  <input
                    id="configure-duration-max"
                    type="number"
                    min={5}
                    max={180}
                    className="input"
                    value={durationMaxSec}
                    onChange={(event) => setDurationMaxSec(Number(event.target.value) || 60)}
                  />
                </div>
              </div>
            ) : null}

            <div className="grid-2">
              <div className="field">
                <label htmlFor="configure-language">Language</label>
                <select
                  id="configure-language"
                  className="input"
                  value={language}
                  onChange={(event) => setLanguage(event.target.value)}
                >
                  {SUPPORTED_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <span style={{ fontWeight: 500, fontSize: "0.875rem" }}>
                  Processing timeframe ({formatSeconds(timeframeStartSec)} –{" "}
                  {formatSeconds(timeframeEndSec)})
                </span>
                <div className="timeframe-row">
                  <div className="field" style={{ flex: 1 }}>
                    <label htmlFor="configure-timeframe-start">Start (sec)</label>
                    <input
                      id="configure-timeframe-start"
                      type="number"
                      min={0}
                      max={Math.max(0, timeframeEndSec - 1)}
                      className="input"
                      value={timeframeStartSec}
                      onChange={(event) =>
                        setTimeframeStartSec(Math.max(0, Number(event.target.value) || 0))
                      }
                    />
                  </div>
                  <div className="field" style={{ flex: 1 }}>
                    <label htmlFor="configure-timeframe-end">End (sec)</label>
                    <input
                      id="configure-timeframe-end"
                      type="number"
                      min={1}
                      max={maxSourceDuration > 0 ? maxSourceDuration : undefined}
                      className="input"
                      value={timeframeEndSec}
                      onChange={(event) => {
                        const val = Math.max(0, Number(event.target.value) || 0);
                        setTimeframeEndSec(
                          maxSourceDuration > 0 ? Math.min(maxSourceDuration, val) : val
                        );
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* 3. Enhancements */}
          <section className="card stack-md" data-testid="configure-section-enhancements">
            <h2 style={{ margin: 0, fontSize: "1.125rem" }}>3. Enhancements</h2>
            <div className="kv-list" style={{ marginTop: 0 }}>
              <label className="kv-item toggle-item">
                <input
                  type="checkbox"
                  checked={autoHook}
                  onChange={(event) => setAutoHook(event.target.checked)}
                />
                <span>Auto Hook ({autoHook ? "On" : "Off"})</span>
              </label>

              <label className="kv-item toggle-item">
                <input
                  type="checkbox"
                  checked={smartReframing}
                  onChange={(event) => setSmartReframing(event.target.checked)}
                />
                <span>Smart Reframing ({smartReframing ? "On" : "Off"})</span>
              </label>

              <label className="kv-item toggle-item">
                <input
                  type="checkbox"
                  checked={aiMusic}
                  data-testid="configure-ai-music-toggle"
                  onChange={(event) => setAiMusic(event.target.checked)}
                />
                <span>
                  AI Music ({aiMusic ? "On" : "Off"})
                  {session.trial.isTrialUser && !session.trial.capabilities.canUseAiMusic
                    ? " · Pro / Agency"
                    : ""}
                </span>
              </label>
            </div>
          </section>

          {/* 4. Look + Live Visual Preview */}
          <section className="card stack-md" data-testid="configure-section-look">
            <h2 style={{ margin: 0, fontSize: "1.125rem" }}>4. Look</h2>

            <div className="look-layout">
              <div className="stack-md">
                <div className="field">
                  <label htmlFor="configure-caption-style">Caption style</label>
                  <select
                    id="configure-caption-style"
                    className="input"
                    value={captionStyle}
                    onChange={(event) => setCaptionStyle(event.target.value)}
                  >
                    {CAPTION_STYLES.map((style) => (
                      <option key={style.id} value={style.id}>
                        {style.label}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="kv-item toggle-item">
                  <input
                    type="checkbox"
                    checked={splitScreenEnabled}
                    onChange={(event) => setSplitScreenEnabled(event.target.checked)}
                  />
                  <span>
                    Background / Split-screen video ({splitScreenEnabled ? "On" : "Off"})
                  </span>
                </label>

                {splitScreenEnabled ? (
                  <div className="card-subtle stack-md" data-testid="split-screen-preset-controls">
                    <div className="field">
                      <label htmlFor="configure-split-preset">Split-screen preset</label>
                      <select
                        id="configure-split-preset"
                        className="input"
                        value={splitScreenPreset}
                        onChange={(event) => setSplitScreenPreset(event.target.value)}
                      >
                        {SPLIT_SCREEN_PRESETS.map((preset) => (
                          <option key={preset.id} value={preset.id}>
                            {preset.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="field">
                      <label htmlFor="configure-split-ratio">Split ratio</label>
                      <select
                        id="configure-split-ratio"
                        className="input"
                        value={splitRatio}
                        onChange={(event) => setSplitRatio(event.target.value)}
                      >
                        {SPLIT_RATIOS.map((ratio) => (
                          <option key={ratio} value={ratio}>
                            {ratio}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ) : (
                  <p className="muted" style={{ margin: 0, fontSize: "0.8125rem" }}>
                    Background / split-screen presets are opt-in to keep client footage original.
                  </p>
                )}
              </div>

              <LookPreview
                aspectRatio={aspectRatio}
                captionStyle={captionStyle}
                fontFamily={activePreset?.config.fontFamily ?? ws.fontFamily}
                primaryColor={activePreset?.config.primaryColor ?? ws.primaryColor}
                accentColor={activePreset?.config.accentColor ?? ws.accentColor}
                autoHook={autoHook}
                smartReframing={smartReframing}
                aiMusic={aiMusic}
                splitScreenEnabled={splitScreenEnabled}
                splitScreenPreset={splitScreenEnabled ? splitScreenPreset : null}
                splitRatio={splitRatio}
                workspaceName={ws.name}
                sourceTitle={loadedSource?.title ?? pendingInspectionTitle}
              />
            </div>
          </section>

          {saveError ? (
            <div className="error-banner" role="alert">
              {saveError}
            </div>
          ) : null}

          {savedNotice ? (
            <div className="pending-source-banner" data-testid="configure-saved-banner">
              <strong>{savedNotice}</strong>
              <span style={{ fontSize: "0.875rem" }}>
                Clip Type: {CLIP_TYPE_LABELS[clipType]} · Duration: {resolvedMinSec}s–
                {resolvedMaxSec}s · Aspect Ratio: {aspectRatio} · Timeframe:{" "}
                {formatSeconds(timeframeStartSec)}–{formatSeconds(timeframeEndSec)} (
                {costPreview?.billedMinutes ?? 0} min)
              </span>
            </div>
          ) : null}

          <div className="row-between">
            <span className="muted" style={{ fontSize: "0.875rem" }}>
              Cost is confirmed before clip analysis runs.
            </span>
            <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
              <button
                type="submit"
                className="btn"
                disabled={savingConfig || generatingClips}
              >
                {savingConfig ? "Saving..." : "Save configuration & continue"}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="generate-clips-btn"
                disabled={savingConfig || generatingClips}
                onClick={() => void handleGenerateClips()}
              >
                {generatingClips ? "Finding moments..." : "Generate clips"}
              </button>
            </div>
          </div>
        </form>

        {oomOptions ? (
          <OutOfMinutesModal
            options={oomOptions}
            onClose={() => setOomOptions(null)}
            onApplyTrim={(startSec, endSec) => {
              setTimeframeStartSec(startSec);
              setTimeframeEndSec(endSec);
              setSavedNotice(
                `Trimmed processing timeframe to ${formatSeconds(startSec)}–${formatSeconds(
                  endSec
                )}. Click "Generate clips" to run within your balance.`
              );
            }}
            onBalanceUpdated={async (notice) => {
              await refreshSession();
              const ctx = await api.getConfigureContext({
                projectId: loadedProject?.id,
                timeframeStartSec,
                timeframeEndSec,
                language
              });
              setBalance(ctx.balance);
              setCostPreview(ctx.costPreview);
              setSavedNotice(notice);
            }}
          />
        ) : null}
      </div>

      <ContextualPaywall
        feature={paywallFeature}
        projectId={loadedProject?.id}
        onClose={() => setPaywallFeature(null)}
      />
    </AppShell>
  );
}
