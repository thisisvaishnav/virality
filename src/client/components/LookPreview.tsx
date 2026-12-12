import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CAPTION_STYLES,
  hasFixedCaptionPalette,
  SPLIT_SCREEN_PRESETS,
  type AspectRatio
} from "../../shared/types.js";
import {
  GlassSheen,
  HardwareChassis,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "./ui/index.js";
import footage from "../assets/look-preview/podcast-studio.mp4";
import footagePoster from "../assets/look-preview/podcast-studio.webp";

type LookSettings = {
  aspectRatio: AspectRatio;
  captionStyle: string;
  fontFamily: string;
  primaryColor: string;
  accentColor: string;
  autoHook: boolean;
  smartReframing: boolean;
  aiMusic: boolean;
  splitScreenEnabled: boolean;
  splitScreenPreset: string | null;
  splitRatio: string;
};

type PreviewSource =
  | { kind: "upload"; file: File }
  | { kind: "still"; url: string };

export type LookPreviewProps = LookSettings & (
  | { variant: "video"; source?: PreviewSource; toolbar?: ReactNode }
  | { variant?: "mock"; workspaceName: string; sourceTitle: string | null }
);

function getSplitTopPercent(ratio: string): number {
  const [first] = ratio.split(":");
  const parsed = Number(first);
  if (Number.isFinite(parsed) && parsed >= 30 && parsed <= 70) {
    return parsed;
  }
  return 50;
}

export function LookPreview(props: LookPreviewProps) {
  const {
    aspectRatio, captionStyle, fontFamily, primaryColor, accentColor,
    autoHook, smartReframing, aiMusic, splitScreenEnabled, splitScreenPreset, splitRatio
  } = props;
  const useFootage = props.variant === "video";
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playingMedia, setPlayingMedia] = useState<string | null>(null);
  const [showSourceStill, setShowSourceStill] = useState(false);
  const [sampleInsteadOf, setSampleInsteadOf] = useState<File | null>(null);
  const [unavailableSource, setUnavailableSource] = useState<string | null>(null);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const source = useFootage ? props.source : undefined;
  const selectedFile = source?.kind === "upload" ? source.file : null;
  const stillUrl = source?.kind === "still" ? source.url : null;

  useEffect(() => {
    if (!selectedFile) {
      setLocalUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedFile);
    setLocalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedFile]);

  const canPreviewUpload = Boolean(selectedFile && localUrl && unavailableSource !== localUrl);
  const activeUpload = canPreviewUpload && sampleInsteadOf !== selectedFile ? localUrl : null;
  const activeStill = stillUrl && showSourceStill && unavailableSource !== stillUrl ? stillUrl : null;
  const mediaUrl = activeUpload || footage;
  const playing = playingMedia === mediaUrl;
  const playbackName = activeUpload ? "uploaded video" : "sample video";
  const previewLabel = activeUpload ? "Your upload" : activeStill ? "YouTube thumbnail" : "Sample footage";

  useEffect(() => {
    if (!useFootage || activeStill || !videoRef.current) return;
    const video = videoRef.current;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncMotion = () => {
      if (reducedMotion.matches || activeUpload) video.pause();
      else void video.play().catch(() => {});
    };
    syncMotion();
    reducedMotion.addEventListener("change", syncMotion);
    return () => {
      reducedMotion.removeEventListener("change", syncMotion);
      video.pause();
    };
  }, [useFootage, activeStill, activeUpload, mediaUrl]);

  const togglePlayback = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => {});
    else video.pause();
  };

  const usesFixedPalette = hasFixedCaptionPalette(captionStyle);
  const captionLabel =
    CAPTION_STYLES.find((style) => style.id === captionStyle)?.label ?? captionStyle;
  const presetLabel =
    SPLIT_SCREEN_PRESETS.find((preset) => preset.id === splitScreenPreset)?.label ??
    "Default visual backdrop";

  const frameClass =
    aspectRatio === "16:9"
      ? "sv-look-frame sv-look-frame-landscape"
      : aspectRatio === "1:1"
        ? "sv-look-frame sv-look-frame-square"
        : "sv-look-frame sv-look-frame-vertical";

  const primaryPct = getSplitTopPercent(splitRatio);

  return (
    <HardwareChassis
      className="sv-look-preview-panel sv-stack-sm"
      data-testid="configure-look-preview"
    >
      <div className="sv-row-between sv-row-wrap sv-gap-sm">
        <div className="sv-cluster sv-gap-sm">
          <StatusLed size={8} tone="lime" />
          <Typography variant="label-md" tone="muted">
            {useFootage ? `${previewLabel} · ${aspectRatio}` : `Live Visual Preview (${aspectRatio})`}
          </Typography>
        </div>
        <div className="sv-cluster sv-gap-xs">
          {!useFootage || !props.toolbar ? <SkeuoBadge variant="neutral" size="sm">{captionLabel}</SkeuoBadge> : null}
          {canPreviewUpload ? (
            <SkeuoButton type="button" variant="tab" size="sm"
              onClick={() => setSampleInsteadOf(activeUpload ? selectedFile : null)}>
              {activeUpload ? "Show sample video" : "Show my upload"}
            </SkeuoButton>
          ) : null}
          {stillUrl && unavailableSource !== stillUrl ? (
            <SkeuoButton type="button" variant="tab" size="sm" aria-pressed={Boolean(activeStill)}
              onClick={() => setShowSourceStill(!showSourceStill)}>
              {activeStill ? "Show sample video" : "Preview my thumbnail"}
            </SkeuoButton>
          ) : null}
          {useFootage && !activeStill ? (
            <SkeuoButton type="button" variant="tab" size="sm" onClick={togglePlayback}
              aria-label={`${playing ? "Pause" : "Play"} ${playbackName}`}>
              {playing ? "Pause" : "Play"}
            </SkeuoButton>
          ) : null}
        </div>
      </div>

      {useFootage ? props.toolbar : null}

      <RecessedWell className="sv-look-stage">
        <div
          className={frameClass}
          data-aspect-ratio={aspectRatio}
          data-caption-style={captionStyle}
          data-split-screen={splitScreenEnabled ? "on" : "off"}
          style={{ fontFamily }}
        >
          {useFootage ? null : <GlassSheen />}
          <div
            className={useFootage ? "sv-look-primary-pane sv-look-video-pane" : "sv-look-primary-pane"}
            style={{
              flexBasis: splitScreenEnabled ? `${primaryPct}%` : "100%"
            }}
          >
            {props.variant === "video" ? activeStill ? (
              <img src={activeStill} alt="YouTube source thumbnail" className="sv-look-footage"
                onError={() => setUnavailableSource(activeStill)} />
            ) : (
              <video
                key={mediaUrl}
                ref={videoRef}
                className="sv-look-footage"
                data-testid="look-preview-footage"
                src={mediaUrl}
                poster={activeUpload ? undefined : footagePoster}
                muted
                playsInline
                loop
                preload="metadata"
                aria-hidden="true"
                onError={() => { if (activeUpload) setUnavailableSource(activeUpload); }}
                onPlay={() => setPlayingMedia(mediaUrl)}
                onPause={() => setPlayingMedia((current) => current === mediaUrl ? null : current)}
              />
            ) : (
              <>
                <div className="sv-look-frame-meta">
                  <SkeuoBadge variant="lime" size="sm">
                    {props.workspaceName}
                  </SkeuoBadge>
                  {smartReframing ? (
                    <span className="sv-look-reframe-pill">Subject tracked</span>
                  ) : null}
                </div>

                {autoHook ? (
                  <div
                    className="sv-look-hook-chip"
                    style={{ borderColor: accentColor, color: accentColor }}
                  >
                    HOOK: &ldquo;Stop watching the whole video&hellip;&rdquo;
                  </div>
                ) : null}

                <div className="sv-look-subject-box" aria-hidden="true">
                  <span>{props.sourceTitle ? props.sourceTitle.slice(0, 34) : "Speaker frame"}</span>
                </div>

              </>
            )}

            <div
              className={`sv-look-caption look-caption-${captionStyle} sv-caption-preset`}
              data-caption-preset={captionStyle}
              style={{
                color: usesFixedPalette ? undefined : primaryColor,
                ["--preview-accent" as string]: accentColor
              }}
            >
              <span>Keep the </span>
              <strong style={{ color: usesFixedPalette ? undefined : accentColor }}>30s moment</strong>
              <span> that hits.</span>
            </div>
          </div>

          {splitScreenEnabled ? (
            <div
              className="sv-look-secondary-pane look-split-pane"
              data-testid="look-split-pane"
              style={{ flexBasis: `${100 - primaryPct}%` }}
            >
              <span className="sv-look-split-label">
                Split ({splitRatio}) · {presetLabel}
              </span>
            </div>
          ) : null}
        </div>
      </RecessedWell>

      {useFootage ? (
        <p className="sv-look-preview-note">
          {unavailableSource && (unavailableSource === localUrl || unavailableSource === stillUrl)
            ? "Couldn’t preview that source here. Showing sample footage instead. "
            : ""}
          Example caption · This does not start analysis.
        </p>
      ) : null}
      <div className="sv-look-preview-summary">
        <SkeuoBadge variant="well" size="sm">
          Auto Hook: {autoHook ? "On" : "Off"}
        </SkeuoBadge>
        <SkeuoBadge variant="well" size="sm">
          Smart Reframing: {smartReframing ? "On" : "Off"}
        </SkeuoBadge>
        <SkeuoBadge variant="well" size="sm">
          AI Music: {aiMusic ? "On" : "Off"}
        </SkeuoBadge>
        <SkeuoBadge variant="well" size="sm">
          Split-Screen: {splitScreenEnabled ? `${presetLabel} (${splitRatio})` : "Off"}
        </SkeuoBadge>
      </div>
    </HardwareChassis>
  );
}
