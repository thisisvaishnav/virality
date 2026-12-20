import type { ProcessingSourcePreview } from "../components/ProcessingSourceArtwork.js";
import { getSourceThumbnail, getSubmittedYouTubeThumbnail } from "../lib/source-thumbnail.js";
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
import { MEDIA_UNAVAILABLE_MESSAGE, YOUTUBE_CLIPPING_UNAVAILABLE_MESSAGE } from "../../shared/media-availability.js";
import { DEFAULT_WORKSPACE_CONFIG } from "../../shared/plans.js";
import type { ClipLayout } from "../../shared/clip-layout.js";
import { ClipLayoutPicker } from "../components/ClipLayoutPicker.js";
import { ContextualPaywall } from "../components/ContextualPaywall.js";
import { LookPreview } from "../components/LookPreview.js";
import { OutOfMinutesModal } from "../components/OutOfMinutesModal.js";
import { PendingSourceSummary } from "../components/PendingSourceSummary.js";
import { PageHeader } from "../components/layout/index.js";
import {
  Banner,
  Field,
  HardwareChassis,
  Icon,
  Input,
  LoadingChassis,
  RangeSlider,
  RecessedWell,
  Select,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Switch,
  Typography
} from "../components/ui/index.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { formatDuration, formatPlanName, formatUtcDate } from "../lib/format.js";
import { clearPendingAuthIntent, clearStoredPendingSource, readPendingAuthIntent, takePendingUploadFile } from "../lib/pending-source.js";
import { useMediaAvailability } from "../lib/media-availability.js";
import { useLocation } from "../lib/router.js";
import "./configure-wait.css";
import "./configure-studio.css";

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

export function ConfigurePage({
  onStartAnalysis,
  onAnalysisNotStarted,
  onAnalysisQueued
}: {
  onStartAnalysis: (preview: ProcessingSourcePreview) => void;
  onAnalysisNotStarted: () => void;
  onAnalysisQueued: (jobId: string) => void;
}) {
  const { mediaUnavailable, youtubeUnavailable, publisherSourceAvailable } = useMediaAvailability(true);
  const analysisInFlight = useRef(false);
  const pendingAnalysis = useRef<{ projectId: string; requestId: string } | null>(null);
  useEffect(() => () => {
    analysisInFlight.current = false;
  }, []);

  const { session, refreshSession } = useAuth();
  const { search } = useLocation();
  const ws = session?.activeWorkspace;
  const queryProjectId = new URLSearchParams(search).get("projectId") || undefined;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedUpload, setSelectedUpload] = useState<File | null>(null);
  const [uploadHandoff, setUploadHandoff] = useState(false);
  const [windowFile, setWindowFile] = useState<File | null>(null);
  const [windowStart, setWindowStart] = useState("0");
  const [windowEnd, setWindowEnd] = useState("30");
  const [preparingWindow, setPreparingWindow] = useState(false);
  useEffect(() => {
    if (new URLSearchParams(search).get("source") !== "upload" && readPendingAuthIntent() !== "upload") {
      return;
    }
    const file = takePendingUploadFile();
    setUploadHandoff(true);
    if (file) setSelectedUpload(file);
    clearPendingAuthIntent();
    fileInputRef.current?.focus();
  }, [search]);
  const trackedInitialViewRef = useRef(false);
  const lastPendingInspectedRef = useRef<string | null>(null);

  const [sourceUrl, setSourceUrl] = useState(session?.pendingSource?.url ?? "");
  const [loadedSource, setLoadedSource] = useState<SourceDto | null>(null);
  const [clipLayout, setClipLayout] = useState<ClipLayout>({ mode: "full-frame" });
  const [referenceFile, setReferenceFile] = useState<{ sourceId: string; file: File }>();
  const [reference, setReference] = useState<{ sourceId: string; url: string }>();
  const [referenceReady, setReferenceReady] = useState(false);
  const referenceImageUrl = reference?.sourceId === loadedSource?.id ? reference?.url : undefined;
  useEffect(() => {
    if (!referenceFile || referenceFile.sourceId !== loadedSource?.id) return;
    let active = true;
    let url: string | undefined;
    void import("../lib/source-reference-frame.js")
      .then(({ readSourceReferenceFrame }) => active ? readSourceReferenceFrame(referenceFile.file) : undefined)
      .then(blob => {
        if (!active || !blob) return;
        url = URL.createObjectURL(blob);
        setReference({ sourceId: referenceFile.sourceId, url });
      })
      .catch(() => { /* Full frame remains available if a still cannot be decoded. */ });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [referenceFile, loadedSource?.id]);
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

  const [captionStyle, setCaptionStyle] = useState<string>(
    ws?.captionStyle ?? DEFAULT_WORKSPACE_CONFIG.captionStyle
  );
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
    if (loadedSource?.id !== result.source.id) {
      setReferenceReady(false);
      setClipLayout(result.config.clipLayout ?? { mode: "full-frame" });
    }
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
    if (youtubeUnavailable || !pendingUrl || loadedSource || lastPendingInspectedRef.current === pendingUrl) {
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
  }, [session?.pendingSource?.url, loadedSource, youtubeUnavailable]);

  if (!session || !ws) {
    return null;
  }

  if (loadingProject) {
    return (
      <>
        <LoadingChassis label="Loading project configuration..." />
      </>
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
    if (youtubeUnavailable) return;
    const trimmed = sourceUrl.trim();
    if (!trimmed) {
      setYoutubeFailure({
        code: "INVALID_YOUTUBE_URL",
        message: publisherSourceAvailable ? "Paste an eligible YouTube or publisher link, or upload the original." : "Paste a YouTube link or upload a video file below."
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

  const uploadFile = async (file: File, window?: { start: string; end: string }) => {
    if (mediaUnavailable || uploadingFile) return;
    setUploadingFile(true);
    setUploadError(null);
    setSaveError(null);
    setSavedNotice(null);

    try {
      let upload = file;
      if (window) {
        setPreparingWindow(true);
        const { prepareVideoWindow } = await import("../lib/local-video-window.js");
        try {
          upload = await prepareVideoWindow(file, window.start, window.end);
        } catch (err) {
          setUploadError(err instanceof Error ? err.message : "This browser could not prepare the selected range.");
          return;
        } finally {
          setPreparingWindow(false);
        }
      }
      const result = await api.uploadSource({
        file: upload,
        workspaceId: ws.id,
        resumePending: Boolean(session.pendingSource)
      });
      applyIngestResult(result);
      setReferenceFile({ sourceId: result.source.id, file: upload });
      setSelectedUpload(null);
      if (window) setWindowFile(null);
      setUploadHandoff(false);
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

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      setSelectedUpload(null);
      void uploadFile(file);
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
      clipLayout,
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

  const handleSaveConfig = async () => {
    setSaveError(null);
    setSavedNotice(null);
    setSavingConfig(true);

    try {
      const updated = await saveCurrentConfig();
      if (updated) {
        setSavedNotice(
          `Configuration saved for "${updated.project.title}" — ready for clip analysis.`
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

  const canGenerateMedia = !mediaUnavailable && (!youtubeUnavailable || loadedSource?.kind === "upload");
  const handleGenerateClips = async () => {
    if (!canGenerateMedia || analysisInFlight.current || uploadingFile || loadingSource || loadingProject) return;
    if (clipLayout.mode === "top-bottom" && (!referenceImageUrl || !referenceReady)) {
      setSaveError("A source reference frame is needed for Top + bottom. Use Full frame or upload the original.");
      return;
    }
    setSaveError(null);
    setSavedNotice(null);
    if (!loadedProject && !sourceUrl.trim()) {
      setSaveError("Load a YouTube link or upload a video file before continuing.");
      return;
    }
    analysisInFlight.current = true;
    setGeneratingClips(true);
    const submittedUrl = sourceUrl.trim();
    const pendingTitle = submittedUrl === session?.pendingSource?.url ? pendingInspectionTitle : null;
    onStartAnalysis(loadedSource ? {
      title: loadedSource.title,
      kind: loadedSource.kind,
      thumbnail: getSourceThumbnail(loadedSource)
    } : {
      title: pendingTitle ?? "YouTube video",
      kind: "youtube",
      thumbnail: getSubmittedYouTubeThumbnail(submittedUrl)
    });
    let enqueued = false;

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
      const projectId = updated.project.id;
      const requestId = pendingAnalysis.current?.projectId === projectId
        ? pendingAnalysis.current.requestId
        : crypto.randomUUID();
      pendingAnalysis.current = { projectId, requestId };
      const queued = await api.enqueueAnalysis(projectId, requestId).catch(async (error: unknown) => {
        if (error instanceof ApiClientError && error.status < 500) {
          pendingAnalysis.current = null;
          throw error;
        }
        const recovered = await api.getJobStatus(requestId, AbortSignal.timeout(10_000)).catch(() => null);
        if (recovered) return recovered;
        throw new Error("Analysis could not be confirmed.");
      });
      pendingAnalysis.current = null;
      if (analysisInFlight.current) onAnalysisQueued(queued.job.id);
      enqueued = true;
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
        setSaveError(pendingAnalysis.current
          ? "Couldn’t confirm the analysis request. Try Get Clips again to resume it without reserving minutes twice."
          : "Moment analysis failed. Please try again.");
      }
    } finally {
      if (analysisInFlight.current) {
        analysisInFlight.current = false;
        if (!enqueued) onAnalysisNotStarted();
        setGeneratingClips(false);
      }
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
    <>
      <div className="sv-stack-lg sv-configure-layout sv-configure-studio">
        <PageHeader
          eyebrow="STREAM CLIP STUDIO"
          title="Set up your stream clips"
          description={
            <>
              Add a stream VOD or recording and choose how you want your clips to look.
            </>
          }
        />

        <div className="sv-studio-columns">
          <div
            className="sv-studio-source"
            onErrorCapture={(event) => {
              if (event.target instanceof HTMLImageElement) event.target.hidden = true;
            }}
            onLoadCapture={(event) => {
              if (event.target instanceof HTMLImageElement) event.target.hidden = false;
            }}
          >
            {/* Source Ingestion Panel: YouTube Link + Manual Upload Fallback */}
            <HardwareChassis
              as="section"
              className="sv-card-pad sv-stack-md"
              data-testid="source-ingestion-panel"
            >
              <div className="sv-row-between-wrap">
                <div className="sv-cluster sv-gap-sm">
                  <Icon name="movie" size={18} className="sv-tone-lime" />
                  <Typography as="h2" variant="title-lg" tone="default">
                    Source stream
                  </Typography>
                </div>
                <SkeuoBadge variant="neutral" size="sm">
                  {publisherSourceAvailable ? "YouTube, publisher link, or upload" : "YouTube link or direct upload"}
                </SkeuoBadge>
              </div>

              {youtubeUnavailable ? (
                <Banner tone="warning" role="status" title={mediaUnavailable ? "Clip generation unavailable" : "YouTube unavailable"}>
                  {mediaUnavailable ? MEDIA_UNAVAILABLE_MESSAGE : YOUTUBE_CLIPPING_UNAVAILABLE_MESSAGE}
                </Banner>
              ) : null}

              <form className="sv-configure-url-form" onSubmit={handleLoadYouTube}>
                <Field
                  htmlFor="configure-source-url"
                  label={publisherSourceAvailable ? "YouTube or publisher source URL" : "YouTube source URL"}
                  className="sv-configure-url-field"
                >
                  <Input
                    id="configure-source-url"
                    type="url"
                    leadingIcon={<Icon name="link" size={16} />}
                    placeholder={publisherSourceAvailable ? "Paste an eligible YouTube stream or publisher link" : "Paste a YouTube stream or VOD link"}
                    value={sourceUrl}
                    disabled={youtubeUnavailable}
                    onChange={(event) => setSourceUrl(event.target.value)}
                  />
                </Field>
                <SkeuoButton type="submit" variant="tab" size="md" disabled={loadingSource || youtubeUnavailable}>
                  {loadingSource ? "Inspecting..." : publisherSourceAvailable ? "Load video" : "Load YouTube video"}
                </SkeuoButton>
              </form>

              {youtubeFailure && !youtubeUnavailable ? (
                <Banner
                  tone="danger"
                  role="alert"
                  testId="youtube-error-banner"
                  title={`YouTube video unavailable (${youtubeFailure.code})`}
                  actions={
                    <SkeuoButton
                      type="button"
                      variant="lime"
                      size="sm"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      Upload video file instead
                    </SkeuoButton>
                  }
                >
                  {youtubeFailure.message}
                </Banner>
              ) : null}

              {session.pendingSource && !loadedSource && !youtubeUnavailable ? (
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
                  heading="Video preview"
                  testId="configure-pending-source"
                  onClear={() => void handleDismissPending()}
                />
              ) : null}

              {loadedSource && loadedProject ? (
                <RecessedWell
                  className="sv-well-pad sv-configure-loaded-card"
                  data-testid="loaded-source-card"
                >
                  <div className="sv-configure-loaded-inner">
                    {loadedSource.thumbnailUrl ? (
                      <img
                        src={loadedSource.thumbnailUrl}
                        alt={loadedSource.title}
                        className="sv-configure-thumb"
                      />
                    ) : null}
                    <div className="sv-stack-xs sv-flex-1">
                      <div>
                        <SkeuoBadge variant="lime" size="sm">
                          <StatusLed size={7} tone="lime" />
                          <span>
                            {loadedSource.kind === "youtube" ? "YouTube source" : "Uploaded file"} ·{" "}
                            {loadedProject.status}
                          </span>
                        </SkeuoBadge>
                      </div>
                      <Typography as="strong" variant="title-md" tone="default" className="sv-wrap-anywhere">
                        {loadedSource.title}
                      </Typography>
                      <Typography variant="body-md" tone="muted" tabularNums className="sv-text-sm">
                        Duration: {formatDuration(loadedSource.durationSec)} ({loadedSource.durationSec}s)
                      </Typography>
                    </div>
                  </div>
                </RecessedWell>
              ) : null}
              <p className="sv-studio-thumb-fallback" role="status">Thumbnail unavailable</p>

              <RecessedWell
                className="sv-well-pad sv-stack-sm"
                data-testid="manual-upload-panel"
              >
                <div className="sv-configure-upload-row">
                  <div className="sv-stack-xs sv-min-0">
                    <label
                      htmlFor="configure-manual-upload"
                      className="sv-field-label"
                    >
                      Upload video file
                    </label>
                    <Typography variant="body-md" tone="muted" className="sv-text-sm">
                      MP4, MOV, or WebM for client footage or restricted YouTube videos.
                    </Typography>
                  </div>
                  <input
                    ref={fileInputRef}
                    id="configure-manual-upload"
                    type="file"
                    className="sv-file-input"
                    accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
                    onChange={(event) => void handleFileChange(event)}
                    disabled={uploadingFile || mediaUnavailable}
                  />
                </div>
                {selectedUpload ? (
                  <div className="sv-stack-xs" data-testid="homepage-file-handoff">
                    <p className="sv-wrap-anywhere">Selected: {selectedUpload.name}</p>
                    <SkeuoButton type="button" variant="tab" size="sm"
                      disabled={uploadingFile || mediaUnavailable}
                      onClick={() => void uploadFile(selectedUpload)}>
                      Upload selected video
                    </SkeuoButton>
                  </div>
                ) : uploadHandoff && !loadedSource && !mediaUnavailable ? (
                  <p role="status">Choose your video file here to continue.</p>
                ) : null}
                <details className="sv-stack-xs">
                  <summary>Upload only a time range</summary>
                  <p>Choose an original you can edit. Only the selected 15–60 seconds will be uploaded.</p>
                  <label htmlFor="configure-window-file">Original video for time range</label>
                  <input id="configure-window-file" type="file" accept="video/*,.mp4,.mov,.webm"
                    disabled={uploadingFile || mediaUnavailable}
                    onChange={event => {
                      setWindowFile(event.target.files?.[0] ?? null);
                      setUploadError(null);
                      event.currentTarget.value = "";
                    }} />
                  {windowFile && <p className="sv-wrap-anywhere">Selected: {windowFile.name}</p>}
                  <label htmlFor="configure-window-start">Range start (seconds)</label>
                  <Input id="configure-window-start" type="number" min={0} step="any" value={windowStart}
                    disabled={uploadingFile} onChange={event => setWindowStart(event.target.value)} />
                  <label htmlFor="configure-window-end">Range end (seconds)</label>
                  <Input id="configure-window-end" type="number" min={0} step="any" value={windowEnd}
                    disabled={uploadingFile} onChange={event => setWindowEnd(event.target.value)} />
                  <SkeuoButton type="button" variant="tab" size="sm"
                    disabled={!windowFile || uploadingFile || mediaUnavailable}
                    onClick={() => {
                      if (windowFile) void uploadFile(windowFile, { start: windowStart, end: windowEnd });
                    }}>
                    Upload selected range
                  </SkeuoButton>
                </details>
                {uploadingFile ? (
                  <Typography variant="label-sm" tone="lime">
                    {preparingWindow ? "Preparing the range on this device…" : "Uploading and checking video…"}
                  </Typography>
                ) : null}
                {uploadError ? (
                  <Banner tone="danger" role="alert">
                    {uploadError}
                  </Banner>
                ) : null}
              </RecessedWell>

            </HardwareChassis>

            {/* Cost, Balance, & Reset Date Summary */}
            <HardwareChassis
              as="section"
              className="sv-card-pad sv-stack-md"
              data-testid="configure-cost-summary"
            >
              <div className="sv-row-between-wrap">
                <Typography as="h2" variant="title-md" tone="default">
                  Processing estimate
                </Typography>
                {balance ? (
                  <SkeuoBadge variant="neutral" size="sm" className="sv-tabular">
                    {formatPlanName(balance.plan)} · {balance.monthlyLimitMinutes} min/mo
                  </SkeuoBadge>
                ) : null}
              </div>

              <div className="sv-configure-kv-grid">
                <RecessedWell className="sv-well-pad sv-stack-xs">
                  <Typography variant="label-sm" tone="muted">
                    Estimated cost (selected timeframe)
                  </Typography>
                  <Typography variant="title-md" tone="lime" tabularNums>
                    <span data-testid="cost-estimated-minutes">
                      {costPreview?.billedMinutes ?? 0} processing min
                      {costPreview && costPreview.reusedMinutes > 0
                        ? ` (${costPreview.reusedMinutes} min cached)`
                        : ""}
                    </span>
                  </Typography>
                </RecessedWell>

                <RecessedWell className="sv-well-pad sv-stack-xs">
                  <Typography variant="label-sm" tone="muted">
                    Remaining balance
                  </Typography>
                  <Typography variant="title-md" tone="default" tabularNums>
                    <span data-testid="cost-remaining-balance">
                      {balance
                        ? balance.topupRemainingMinutes > 0
                          ? `${balance.remainingMinutes} min remaining (${balance.monthlyRemainingMinutes} monthly + ${balance.topupRemainingMinutes} top-up)`
                          : `${balance.remainingMinutes} min remaining`
                        : "Loading..."}
                    </span>
                  </Typography>
                </RecessedWell>

                <RecessedWell className="sv-well-pad sv-stack-xs">
                  <Typography variant="label-sm" tone="muted">
                    Monthly reset date
                  </Typography>
                  <Typography variant="title-md" tone="default" tabularNums>
                    <span data-testid="cost-reset-date">
                      {balance ? formatUtcDate(balance.resetDate) : "Loading..."}
                    </span>
                  </Typography>
                </RecessedWell>
              </div>

              {costPreview && costPreview.reusedMinutes > 0 ? (
                <Banner
                  tone="lime"
                  testId="cost-cache-reuse-note"
                  title={`Cached transcript reuse: ${costPreview.reusedMinutes} min reused · ${costPreview.billedMinutes} newly billed min`}
                >
                  {costPreview.billedMinutes === 0
                    ? "Rerunning with updated clip type or quality settings reuses your cached transcript at 0 minute cost."
                    : `Expanding beyond the cached timeframe charges only the ${costPreview.billedMinutes} newly uncovered source minutes.`}
                </Banner>
              ) : null}

              {costPreview?.exceedsBalance || costPreview?.exceedsTrialCap ? (
                <Banner
                  tone="warning"
                  role="status"
                  testId={costPreview.exceedsTrialCap ? "trial-cap-banner" : "balance-cap-banner"}
                  actions={
                    <>
                      {costPreview.exceedsTrialCap ? (
                        <>
                          <SkeuoButton
                            type="button"
                            variant="tab"
                            size="sm"
                            data-testid="trim-to-10m-btn"
                            onClick={() => {
                              setTimeframeStartSec(0);
                              setTimeframeEndSec(
                                maxSourceDuration > 0 ? Math.min(600, maxSourceDuration) : 600
                              );
                            }}
                          >
                            Trim to first 10:00
                          </SkeuoButton>
                          <SkeuoButton
                            type="button"
                            variant="lime"
                            size="sm"
                            data-testid="trial-cap-upgrade-btn"
                            onClick={() => setPaywallFeature("source_cap")}
                          >
                            Upgrade for longer videos
                          </SkeuoButton>
                        </>
                      ) : null}
                      {costPreview.outOfMinutes ? (
                        <SkeuoButton
                          type="button"
                          variant="tab"
                          size="sm"
                          data-testid="open-oom-modal-btn"
                          onClick={() => setOomOptions(costPreview.outOfMinutes)}
                        >
                          Review trim, top-up &amp; upgrade options
                        </SkeuoButton>
                      ) : null}
                    </>
                  }
                >
                  {costPreview.exceedsTrialCap
                    ? "Selected timeframe exceeds the 10-minute Free Trial cap. Trim the processing timeframe below or upgrade for longer sources."
                    : "Selected timeframe exceeds your remaining minute balance. Zero automatic overages apply—trim the timeframe, buy a top-up pack, or upgrade."}
                </Banner>
              ) : null}
            </HardwareChassis>

            {/* 4-Section Configure Form */}
          </div>

          <form className="sv-studio-settings" onSubmit={(event) => event.preventDefault()}>
            {/* Named Workspace Preset Selector */}
            {/* 1. Clip Type (prominently first) */}
            <HardwareChassis
              as="section"
              className="sv-card-pad sv-stack-md"
              data-testid="configure-section-clip-type"
            >
              <div className="sv-row-between-wrap">
                <Typography as="h2" variant="title-lg" tone="default">
                  Clip type
                </Typography>
              </div>

              <div className="sv-grid-2">
                <Field
                  htmlFor="configure-clip-type"
                  label="1. Clip type"
                  hint={CLIP_TYPE_DESCRIPTIONS[clipType]}
                >
                  <Select
                    id="configure-clip-type"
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
                  </Select>
                </Field>

                <Field
                  htmlFor="configure-quality-mode"
                  label="Quality control"
                  hint="Returns up to 20 quality clips without padding weak segments."
                >
                  <Select
                    id="configure-quality-mode"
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
                  </Select>
                </Field>
              </div>
            </HardwareChassis>

            {/* Captions and layout + Live Visual Preview */}
            <HardwareChassis
              as="section"
              className="sv-card-pad sv-stack-md"
              data-testid="configure-section-look"
            >
              <Typography as="h2" variant="title-md" tone="default">
                Captions and layout
              </Typography>

              <div className="sv-configure-look-layout">
                <div className="sv-stack-md sv-min-0">
                  <Field htmlFor="configure-caption-style" label="Caption style">
                    <Select
                      id="configure-caption-style"
                      value={captionStyle}
                      onChange={(event) => setCaptionStyle(event.target.value)}
                    >
                      {CAPTION_STYLES.map((style) => (
                        <option key={style.id} value={style.id}>
                          {style.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <p className="sv-studio-caption-help">
                    Choose a style to see it in the preview. Nothing starts until you click Get Clips.
                  </p>
                  <div className="sv-studio-caption-tiles" role="group" aria-label="Visual caption previews">
                    {CAPTION_STYLES.map((style) => (
                      <button
                        key={style.id}
                        type="button"
                        className="sv-studio-caption-tile"
                        data-style={style.id}
                        aria-pressed={captionStyle === style.id}
                        onClick={() => setCaptionStyle(style.id)}
                      >
                        <span aria-hidden="true" className="sv-studio-caption-sample sv-caption-preset" data-caption-preset={style.id}>
                          <span>Make it <strong>worth watching</strong></span>
                        </span>
                        <span className="sv-studio-caption-title">
                          <span>{style.label}</span>
                          {captionStyle === style.id ? <Icon name="check" size={14} aria-hidden="true" /> : null}
                        </span>
                        <span className="sv-studio-caption-description">{style.description}</span>
                      </button>
                    ))}
                  </div>

                  <Switch
                    label={`Background / Split-screen video (${splitScreenEnabled ? "On" : "Off"})`}
                    checked={splitScreenEnabled}
                    onChange={(event) => setSplitScreenEnabled(event.target.checked)}
                  />

                  {splitScreenEnabled ? (
                    <RecessedWell
                      className="sv-well-pad sv-stack-md"
                      data-testid="split-screen-preset-controls"
                    >
                      <Field htmlFor="configure-split-preset" label="Split-screen preset">
                        <Select
                          id="configure-split-preset"
                          value={splitScreenPreset}
                          onChange={(event) => setSplitScreenPreset(event.target.value)}
                        >
                          {SPLIT_SCREEN_PRESETS.map((preset) => (
                            <option key={preset.id} value={preset.id}>
                              {preset.label}
                            </option>
                          ))}
                        </Select>
                      </Field>

                      <Field htmlFor="configure-split-ratio" label="Split ratio">
                        <Select
                          id="configure-split-ratio"
                          value={splitRatio}
                          onChange={(event) => setSplitRatio(event.target.value)}
                        >
                          {SPLIT_RATIOS.map((ratio) => (
                            <option key={ratio} value={ratio}>
                              {ratio}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    </RecessedWell>
                  ) : (
                    <Typography variant="body-md" tone="muted" className="sv-text-sm">
                      Background / split-screen presets are opt-in to keep client footage original.
                    </Typography>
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
                  variant="video"
                />
              </div>
            </HardwareChassis>

            {/* 3. Enhancements */}
            <HardwareChassis
              as="section"
              className="sv-card-pad sv-stack-md"
              data-testid="configure-section-enhancements"
            >
              <Typography as="h2" variant="title-md" tone="default">
                Enhancements
              </Typography>
              <div className="sv-configure-toggles">
                <Switch
                  label={`Auto Hook (${autoHook ? "On" : "Off"})`}
                  checked={autoHook}
                  onChange={(event) => setAutoHook(event.target.checked)}
                />

                <Switch
                  label={`Smart Reframing (${smartReframing ? "On" : "Off"})`}
                  checked={smartReframing}
                  onChange={(event) => setSmartReframing(event.target.checked)}
                />

                <Switch
                  label={
                    <>
                      AI Music ({aiMusic ? "On" : "Off"})
                      {session.trial.isTrialUser && !session.trial.capabilities.canUseAiMusic
                        ? " · Pro / Agency"
                        : ""}
                    </>
                  }
                  checked={aiMusic}
                  data-testid="configure-ai-music-toggle"
                  onChange={(event) => setAiMusic(event.target.checked)}
                />
              </div>
            </HardwareChassis>

            {/* 2. Core Settings */}
            <HardwareChassis
              as="section"
              className="sv-card-pad sv-stack-md"
              data-testid="configure-section-core"
            >
              <Typography as="h2" variant="title-md" tone="default">
                Clip settings
              </Typography>

              <div className="sv-grid-2">
                <Field
                  htmlFor="configure-duration-mode"
                  label="Clip duration"
                  hint={
                    <span className="sv-tabular" data-testid="resolved-duration-readout">
                      Target length: {resolvedMinSec}s–{resolvedMaxSec}s
                      {durationMode === "auto" ? ` (Auto from ${ws.name})` : ""}
                    </span>
                  }
                >
                  <Select
                    id="configure-duration-mode"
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
                  </Select>
                </Field>

                <Field htmlFor="configure-aspect-ratio" label="Aspect ratio">
                  <Select
                    id="configure-aspect-ratio"
                    aria-label="2. Aspect ratio"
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
                  </Select>
                </Field>
              </div>

              {durationMode === "custom" ? (
                <div className="sv-grid-2">
                  <Field htmlFor="configure-duration-min" label="Min clip duration (sec)">
                    <Input
                      id="configure-duration-min"
                      type="number"
                      min={5}
                      max={180}
                      value={durationMinSec}
                      onChange={(event) => setDurationMinSec(Number(event.target.value) || 5)}
                    />
                  </Field>
                  <Field htmlFor="configure-duration-max" label="Max clip duration (sec)">
                    <Input
                      id="configure-duration-max"
                      type="number"
                      min={5}
                      max={180}
                      value={durationMaxSec}
                      onChange={(event) => setDurationMaxSec(Number(event.target.value) || 60)}
                    />
                  </Field>
                </div>
              ) : null}

              <div className="sv-grid-2">
                <Field htmlFor="configure-language" label="Language">
                  <Select
                    id="configure-language"
                    value={language}
                    onChange={(event) => setLanguage(event.target.value)}
                  >
                    {SUPPORTED_LANGUAGES.map((lang) => (
                      <option key={lang.code} value={lang.code}>
                        {lang.label}
                      </option>
                    ))}
                  </Select>
                </Field>

                <div className="sv-stack-sm">
                  <Typography variant="label-lg" tone="default" tabularNums>
                    Processing timeframe ({formatDuration(timeframeStartSec)} –{" "}
                    {formatDuration(timeframeEndSec)})
                  </Typography>
                  <div className="sv-configure-timeframe-row">
                    <Field htmlFor="configure-timeframe-start" label="Start (sec)">
                      <Input
                        id="configure-timeframe-start"
                        type="number"
                        min={0}
                        max={Math.max(0, timeframeEndSec - 1)}
                        value={timeframeStartSec}
                        onChange={(event) =>
                          setTimeframeStartSec(Math.max(0, Number(event.target.value) || 0))
                        }
                      />
                    </Field>
                    <Field htmlFor="configure-timeframe-end" label="End (sec)">
                      <Input
                        id="configure-timeframe-end"
                        type="number"
                        min={1}
                        max={maxSourceDuration > 0 ? maxSourceDuration : undefined}
                        value={timeframeEndSec}
                        onChange={(event) => {
                          const val = Math.max(0, Number(event.target.value) || 0);
                          setTimeframeEndSec(
                            maxSourceDuration > 0 ? Math.min(maxSourceDuration, val) : val
                          );
                        }}
                      />
                    </Field>
                  </div>
                  {maxSourceDuration > 1 ? (
                    <RangeSlider
                      id="configure-timeframe-slider"
                      label="Timeframe end window"
                      min={Math.min(maxSourceDuration, timeframeStartSec + 1)}
                      max={maxSourceDuration}
                      value={Math.min(maxSourceDuration, Math.max(timeframeStartSec + 1, timeframeEndSec))}
                      valueLabel={`${formatDuration(timeframeStartSec)} – ${formatDuration(timeframeEndSec)}`}
                      onChange={(event) =>
                        setTimeframeEndSec(Number(event.target.value) || maxSourceDuration)
                      }
                    />
                  ) : null}
                </div>
              </div>
            </HardwareChassis>

            <details className="sv-studio-advanced">
              <summary>Presets and save settings</summary>
              <HardwareChassis
                as="section"
                className="sv-card-pad sv-stack-sm"
                data-testid="configure-preset-bar"
              >
                <div className="sv-row-between-wrap">
                  <div className="sv-stack-xs sv-min-0">
                    <label htmlFor="configure-preset-select" className="sv-field-label">
                      Named Configure preset ({ws.name})
                    </label>
                    <Typography variant="body-md" tone="muted" className="sv-text-sm">
                      Switch between saved client setups or save these overrides as a reusable preset.
                    </Typography>
                  </div>
                  <SkeuoButton to="/dashboard/workspaces" variant="tab" size="sm">
                    Manage workspaces &amp; presets
                  </SkeuoButton>
                </div>
                <div className="sv-configure-preset-row">
                  <div className="sv-configure-preset-select-col">
                    <Select
                      id="configure-preset-select"
                      data-testid="configure-preset-select"
                      value={selectedPresetId}
                      onChange={(event) => handleSelectPreset(event.target.value)}
                    >
                      <option value="">Workspace defaults ({ws.name})</option>
                      {presets.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="sv-configure-preset-input-col">
                    <Input
                      type="text"
                      aria-label="New preset name"
                      placeholder="Save current as preset..."
                      value={newPresetName}
                      onChange={(event) => setNewPresetName(event.target.value)}
                    />
                  </div>
                  <SkeuoButton
                    type="button"
                    variant="tab"
                    size="sm"
                    data-testid="configure-save-preset-btn"
                    disabled={savingPreset || !newPresetName.trim()}
                    onClick={() => void handleSaveAsPreset()}
                  >
                    {savingPreset ? "Saving..." : "Save preset"}
                  </SkeuoButton>
                </div>
              </HardwareChassis>

              <SkeuoButton
                type="button"
                variant="tab"
                size="sm"
                disabled={savingConfig || generatingClips}
                onClick={() => void handleSaveConfig()}
              >
                {savingConfig ? "Saving..." : "Save configuration & continue"}
              </SkeuoButton>
            </details>

            {saveError ? (
              <Banner tone="danger" role="alert">
                {saveError}
              </Banner>
            ) : null}

            {savedNotice ? (
              <Banner tone="lime" testId="configure-saved-banner" title={savedNotice}>
                <span className="sv-tabular">
                  Clip Type: {CLIP_TYPE_LABELS[clipType]} · Duration: {resolvedMinSec}s–
                  {resolvedMaxSec}s · Aspect Ratio: {aspectRatio} · Timeframe:{" "}
                  {formatDuration(timeframeStartSec)}–{formatDuration(timeframeEndSec)} (
                  {costPreview?.billedMinutes ?? 0} min)
                </span>
              </Banner>
            ) : null}

            {loadedSource || sourceUrl.trim() ? (
              <HardwareChassis as="section" className="sv-card-pad" data-testid="configure-clip-layout">
                <ClipLayoutPicker
                  key={loadedSource?.id ?? "link"}
                  layout={clipLayout}
                  onChange={setClipLayout}
                  aspectRatio={aspectRatio}
                  referenceImageUrl={referenceImageUrl}
                  onReferenceReady={setReferenceReady}
                />
              </HardwareChassis>
            ) : null}

            <HardwareChassis className="sv-card-pad sv-configure-actions-bar">
              <Typography variant="body-md" tone="muted" className="sv-text-sm">
                Minutes are confirmed before analysis.
              </Typography>
              <SkeuoButton
                type="button"
                variant="lime"
                size="md"
                className="sv-studio-get-clips"
                data-testid="generate-clips-btn"
                disabled={savingConfig || generatingClips || uploadingFile || loadingSource || loadingProject || !canGenerateMedia ||
                  (clipLayout.mode === "top-bottom" && (!referenceImageUrl || !referenceReady))}
                onClick={() => void handleGenerateClips()}
              >
                <span>{generatingClips ? "Getting clips…" : "Get Clips"}</span>
                <Icon name="auto_awesome" size={16} />
              </SkeuoButton>
            </HardwareChassis>
          </form>
        </div>

        {oomOptions ? (
          <OutOfMinutesModal
            options={oomOptions}
            onClose={() => setOomOptions(null)}
            onApplyTrim={(startSec, endSec) => {
              setTimeframeStartSec(startSec);
              setTimeframeEndSec(endSec);
              setSavedNotice(
                `Trimmed processing timeframe to ${formatDuration(startSec)}–${formatDuration(
                  endSec
                )}. Click "Get Clips" to run within your balance.`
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
    </>
  );
}
