import { useEffect, useRef, useState } from "react";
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

export type LookPreviewProps = LookSettings & (
  | { variant: "video" }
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
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!useFootage || !videoRef.current) return;
    const video = videoRef.current;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncMotion = () => {
      if (reducedMotion.matches) video.pause();
      else void video.play().catch(() => {});
    };
    syncMotion();
    reducedMotion.addEventListener("change", syncMotion);
    return () => {
      reducedMotion.removeEventListener("change", syncMotion);
      video.pause();
    };
  }, [useFootage]);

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
            Live Visual Preview ({aspectRatio})
          </Typography>
        </div>
        <div className="sv-cluster sv-gap-xs">
          <SkeuoBadge variant="neutral" size="sm">{captionLabel}</SkeuoBadge>
          {useFootage ? (
            <SkeuoButton type="button" variant="tab" size="sm" onClick={togglePlayback}
              aria-label={playing ? "Pause sample video" : "Play sample video"}>
              {playing ? "Pause" : "Play"}
            </SkeuoButton>
          ) : null}
        </div>
      </div>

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
            {props.variant === "video" ? (
              <video
                ref={videoRef}
                className="sv-look-footage"
                data-testid="look-preview-footage"
                src={footage}
                poster={footagePoster}
                muted
                playsInline
                loop
                preload="metadata"
                aria-hidden="true"
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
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
