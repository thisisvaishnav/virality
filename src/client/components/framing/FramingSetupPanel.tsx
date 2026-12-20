import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from "react";
import {
  cameraSlotAspectRatio,
  clampCameraRegion,
  getCameraRegion,
  MIN_CAMERA_REGION_SIZE,
  switchFramingLayout,
  truncateBannerToTwoLines,
  type CameraRegion,
  type CameraRegionId,
  type FramingLayout,
  type FramingTemplateV1
} from "../../../shared/framing.js";
import {
  CAPTION_STYLES,
  hasFixedCaptionPalette,
  type AspectRatio,
  type SourceDto
} from "../../../shared/types.js";
import { getCurrentAccessToken } from "../../lib/supabase.js";
import { formatDuration } from "../../lib/format.js";
import {
  Field,
  HardwareChassis,
  Icon,
  Input,
  RangeSlider,
  RecessedWell,
  Select,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Switch,
  Typography
} from "../ui/index.js";
import fallbackStudioPoster from "../../assets/look-preview/podcast-studio.webp";
import "./framing-studio.css";

export interface FramingSetupPanelProps {
  source: SourceDto | null;
  aspectRatio: AspectRatio;
  framingTemplate: FramingTemplateV1;
  captionEnabled: boolean;
  captionStyle: string;
  bannerEnabled: boolean;
  fontFamily: string;
  primaryColor: string;
  accentColor: string;
  bannerSampleText?: string;
  onChangeFraming: (next: FramingTemplateV1) => void;
  onChangeCaptionEnabled: (next: boolean) => void;
  onChangeCaptionStyle: (next: string) => void;
  onChangeBannerEnabled: (next: boolean) => void;
}

type DragState = {
  cameraId: CameraRegionId;
  mode: "move" | "resize";
  startX: number;
  startY: number;
  stageWidth: number;
  stageHeight: number;
  origin: CameraRegion;
};

const SEEK_FRACTIONS = [0, 0.25, 0.5, 0.75, 0.95] as const;

function roundPct(value: number): number {
  return Math.round(value * 100);
}

/**
 * Draws the normalized crop rectangle of the active video frame (or fallback image)
 * onto a live portrait preview canvas so preview mirrors export region ordering.
 */
function SlotCanvas({
  media,
  region,
  slotLabel
}: {
  media: HTMLVideoElement | HTMLImageElement | null;
  region: CameraRegion;
  slotLabel: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#12141a";
    ctx.fillRect(0, 0, w, h);

    if (!media) {
      ctx.fillStyle = "rgba(255,255,255,0.22)";
      ctx.font = "600 18px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(slotLabel, w / 2, h / 2);
      return;
    }

    const mediaWidth =
      media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
    const mediaHeight =
      media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;

    if (!mediaWidth || !mediaHeight) {
      return;
    }

    const sx = Math.max(0, Math.min(mediaWidth - 2, region.x * mediaWidth));
    const sy = Math.max(0, Math.min(mediaHeight - 2, region.y * mediaHeight));
    const sw = Math.max(2, Math.min(mediaWidth - sx, region.width * mediaWidth));
    const sh = Math.max(2, Math.min(mediaHeight - sy, region.height * mediaHeight));

    // Cover-fit source crop into the output slot canvas (matches FFmpeg force_original_aspect_ratio=increase).
    const srcRatio = sw / sh;
    const dstRatio = w / h;
    let drawX = 0;
    let drawY = 0;
    let drawW = w;
    let drawH = h;
    if (srcRatio > dstRatio) {
      drawW = h * srcRatio;
      drawX = (w - drawW) / 2;
    } else {
      drawH = w / srcRatio;
      drawY = (h - drawH) / 2;
    }

    try {
      ctx.drawImage(media, sx, sy, sw, sh, drawX, drawY, drawW, drawH);
    } catch {
      // Ignore cross-origin or unready video frames.
    }
  });

  return (
    <canvas
      ref={canvasRef}
      width={360}
      height={320}
      className="sv-framing-slot-canvas"
      aria-label={`${slotLabel} preview`}
    />
  );
}

/**
 * Unified pre-generation setup panel: Source Frame (draggable/resizable Cam 1 & Cam 2),
 * Format (One cam / Two cams, Follow the faces, Seam Banner), Captions (On/Off + styles),
 * and live portrait output preview on a single surface.
 */
export function FramingSetupPanel({
  source,
  aspectRatio,
  framingTemplate,
  captionEnabled,
  captionStyle,
  bannerEnabled,
  fontFamily,
  primaryColor,
  accentColor,
  bannerSampleText = "Why most podcast clips lose viewers in 3 seconds",
  onChangeFraming,
  onChangeCaptionEnabled,
  onChangeCaptionStyle,
  onChangeBannerEnabled
}: FramingSetupPanelProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fallbackImgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const [activeCam, setActiveCam] = useState<CameraRegionId>("cam1");
  const [previewVideoUrl, setPreviewVideoUrl] = useState<string | null>(null);
  const [videoDuration, setVideoDuration] = useState<number>(source?.durationSec ?? 0);
  const [seekSec, setSeekSec] = useState<number>(0);
  const [sourceAspect, setSourceAspect] = useState<number>(16 / 9);
  const [mediaVersion, setMediaVersion] = useState<number>(0);

  const isStacked = framingTemplate.layout === "stacked";
  const effectiveActiveCam: CameraRegionId = isStacked ? activeCam : "cam1";
  const cam1 = getCameraRegion(framingTemplate, "cam1")!;
  const cam2 = getCameraRegion(framingTemplate, "cam2");
  const activeRegion = (effectiveActiveCam === "cam2" && cam2) ? cam2 : cam1;

  // Load authorized uploaded-source preview media as a Blob URL so JWT headers apply cleanly.
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setPreviewVideoUrl(null);
    setSeekSec(0);
    setVideoDuration(source?.durationSec ?? 0);

    if (!source || source.kind !== "upload" || source.status !== "ready") {
      return;
    }

    void (async () => {
      try {
        const token = await getCurrentAccessToken();
        const res = await fetch(`/api/sources/${encodeURIComponent(source.id)}/preview-media`, {
          credentials: "same-origin",
          headers: token ? { authorization: `Bearer ${token}` } : undefined
        });
        if (!res.ok || !active) return;
        const blob = await res.blob();
        if (!active || blob.size === 0) return;
        objectUrl = URL.createObjectURL(blob);
        setPreviewVideoUrl(objectUrl);
      } catch {
        // Fallback thumbnail / studio preview frame renders cleanly if stream unavailable.
      }
    })();

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [source?.id, source?.kind, source?.status]);

  const updateRegion = useCallback(
    (cameraId: CameraRegionId, nextRegion: CameraRegion) => {
      const clamped = clampCameraRegion(nextRegion);
      onChangeFraming({
        ...framingTemplate,
        regions: framingTemplate.regions.map((region) =>
          region.id === cameraId ? clamped : region
        )
      });
    },
    [framingTemplate, onChangeFraming]
  );

  const handleSetLayout = (nextLayout: FramingLayout) => {
    if (nextLayout === framingTemplate.layout) return;
    const nextTemplate = switchFramingLayout(
      framingTemplate,
      nextLayout,
      aspectRatio,
      sourceAspect
    );
    onChangeFraming(nextTemplate);
    if (nextLayout === "single") {
      setActiveCam("cam1");
      if (bannerEnabled) onChangeBannerEnabled(false);
    }
  };

  const handlePointerDown = (
    event: ReactPointerEvent<HTMLElement>,
    cameraId: CameraRegionId,
    mode: "move" | "resize"
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const stage = stageRef.current;
    const region = getCameraRegion(framingTemplate, cameraId);
    if (!stage || !region) return;
    const rect = stage.getBoundingClientRect();
    setActiveCam(cameraId);
    dragRef.current = {
      cameraId,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      stageWidth: Math.max(1, rect.width),
      stageHeight: Math.max(1, rect.height),
      origin: region
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = (event.clientX - drag.startX) / drag.stageWidth;
    const dy = (event.clientY - drag.startY) / drag.stageHeight;

    if (drag.mode === "move") {
      updateRegion(drag.cameraId, {
        ...drag.origin,
        x: drag.origin.x + dx,
        y: drag.origin.y + dy
      });
      return;
    }

    // Maintain the camera slot's output aspect ratio while resizing inside [0, 1].
    const slotAspect = cameraSlotAspectRatio(aspectRatio, framingTemplate.layout);
    const normAspect = slotAspect / Math.max(0.1, sourceAspect);
    let nextWidth = Math.max(MIN_CAMERA_REGION_SIZE, drag.origin.width + dx);
    let nextHeight = nextWidth / normAspect;

    if (drag.origin.x + nextWidth > 1) {
      nextWidth = 1 - drag.origin.x;
      nextHeight = nextWidth / normAspect;
    }
    if (drag.origin.y + nextHeight > 1) {
      nextHeight = 1 - drag.origin.y;
      nextWidth = nextHeight * normAspect;
    }
    if (nextHeight < MIN_CAMERA_REGION_SIZE) {
      nextHeight = MIN_CAMERA_REGION_SIZE;
      nextWidth = nextHeight * normAspect;
    }
    if (nextWidth < MIN_CAMERA_REGION_SIZE) {
      nextWidth = MIN_CAMERA_REGION_SIZE;
      nextHeight = nextWidth / normAspect;
    }

    updateRegion(drag.cameraId, {
      ...drag.origin,
      width: nextWidth,
      height: nextHeight
    });
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleBoxKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    cameraId: CameraRegionId
  ) => {
    const region = getCameraRegion(framingTemplate, cameraId);
    if (!region) return;
    const step = 0.02;
    const slotAspect = cameraSlotAspectRatio(aspectRatio, framingTemplate.layout);
    const normAspect = slotAspect / Math.max(0.1, sourceAspect);

    if (event.shiftKey) {
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        event.preventDefault();
        const nextWidth = Math.min(1 - region.x, region.width + step);
        const nextHeight = nextWidth / normAspect;
        if (region.y + nextHeight <= 1) {
          updateRegion(cameraId, { ...region, width: nextWidth, height: nextHeight });
        }
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault();
        const nextWidth = Math.max(MIN_CAMERA_REGION_SIZE, region.width - step);
        const nextHeight = Math.max(MIN_CAMERA_REGION_SIZE, nextWidth / normAspect);
        updateRegion(cameraId, { ...region, width: nextWidth, height: nextHeight });
      }
      return;
    }

    if (event.key === "ArrowLeft") {
      event.preventDefault();
      updateRegion(cameraId, { ...region, x: region.x - step });
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      updateRegion(cameraId, { ...region, x: region.x + step });
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      updateRegion(cameraId, { ...region, y: region.y - step });
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      updateRegion(cameraId, { ...region, y: region.y + step });
    }
  };

  const handleSeek = (targetSec: number) => {
    const maxSec = Math.max(0, videoDuration || source?.durationSec || 0);
    const clamped = Math.max(0, Math.min(maxSec, targetSec));
    setSeekSec(clamped);
    if (videoRef.current && previewVideoUrl) {
      try {
        videoRef.current.currentTime = clamped;
      } catch {
        // Ignore seek before metadata loaded
      }
    }
  };

  const previewMedia = previewVideoUrl
    ? videoRef.current
    : fallbackImgRef.current;

  // Keep canvas refreshed after state or media changes.
  const drawRevision = `${mediaVersion}-${seekSec}-${aspectRatio}-${framingTemplate.layout}-${cam1.x}-${cam1.y}-${cam1.width}-${cam1.height}-${cam2?.x ?? 0}-${cam2?.y ?? 0}-${cam2?.width ?? 0}-${cam2?.height ?? 0}`;
  const bannerLines = isStacked && bannerEnabled
    ? truncateBannerToTwoLines(bannerSampleText)
    : [];
  const usesFixedPalette = hasFixedCaptionPalette(captionStyle);
  const captionLabel =
    CAPTION_STYLES.find((style) => style.id === captionStyle)?.label ?? captionStyle;
  const maxSeekSec = Math.max(0, videoDuration || source?.durationSec || 0);

  return (
    <HardwareChassis
      as="section"
      className="sv-card-pad sv-framing-studio"
      data-testid="configure-section-look"
      aria-label="Frame, format, and captions setup"
    >
      <div className="sv-row-between sv-row-wrap sv-gap-sm">
        <div className="sv-stack-xs">
          <div className="sv-cluster sv-gap-sm">
            <StatusLed size={8} tone="lime" />
            <Typography as="h2" variant="title-lg" tone="default">
              Frame, format, and captions
            </Typography>
          </div>
          <Typography as="p" variant="body-md" tone="muted" className="sv-text-sm">
            Set framing, camera layout, face following, banner, and captions once for every clip in this batch.
          </Typography>
        </div>
        <SkeuoBadge variant="neutral" size="sm" data-testid="framing-layout-badge">
          {isStacked ? "Two cams · Cam 2 top / Cam 1 bottom" : "One cam"} ·{" "}
          {captionEnabled ? captionLabel : "Captions off"}
        </SkeuoBadge>
      </div>

      {/* Top row: interactive source frame + live portrait output preview */}
      <div className="sv-framing-top-grid">
        <div className="sv-framing-stage-wrap">
          <div
            ref={stageRef}
            className="sv-framing-source-stage"
            data-testid="framing-source-stage"
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          >
            {previewVideoUrl ? (
              <video
                ref={videoRef}
                src={previewVideoUrl}
                muted
                playsInline
                preload="metadata"
                className="sv-framing-source-media"
                data-testid="framing-source-video"
                onLoadedMetadata={(e) => {
                  const vid = e.currentTarget;
                  if (vid.videoWidth && vid.videoHeight) {
                    setSourceAspect(vid.videoWidth / vid.videoHeight);
                  }
                  if (Number.isFinite(vid.duration) && vid.duration > 0) {
                    setVideoDuration(Math.floor(vid.duration));
                  }
                  setMediaVersion((v) => v + 1);
                }}
                onSeeked={() => setMediaVersion((v) => v + 1)}
              />
            ) : (
              <img
                ref={fallbackImgRef}
                src={source?.thumbnailUrl || fallbackStudioPoster}
                alt={source?.title ?? "Sample podcast studio frame"}
                className="sv-framing-source-media"
                crossOrigin="anonymous"
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth && img.naturalHeight) {
                    setSourceAspect(img.naturalWidth / img.naturalHeight);
                  }
                  setMediaVersion((v) => v + 1);
                }}
              />
            )}

            {framingTemplate.regions.map((region) => {
              const isSelected = effectiveActiveCam === region.id;
              const label =
                region.id === "cam2"
                  ? "Cam 2 (Top)"
                  : isStacked
                    ? "Cam 1 (Bottom)"
                    : "Cam 1";
              return (
                <div
                  key={region.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`${label} framing box — arrow keys to move, Shift+arrow to resize`}
                  data-testid={`framing-box-${region.id}`}
                  data-camera-id={region.id}
                  data-active={isSelected ? "true" : "false"}
                  className="sv-framing-box"
                  style={{
                    left: `${region.x * 100}%`,
                    top: `${region.y * 100}%`,
                    width: `${region.width * 100}%`,
                    height: `${region.height * 100}%`
                  }}
                  onPointerDown={(e) => handlePointerDown(e, region.id, "move")}
                  onFocus={() => setActiveCam(region.id)}
                  onKeyDown={(e) => handleBoxKeyDown(e, region.id)}
                >
                  <span className="sv-framing-box-label">{label}</span>
                  <span
                    className="sv-framing-resize-handle"
                    data-testid={`framing-resize-${region.id}`}
                    aria-hidden="true"
                    onPointerDown={(e) => handlePointerDown(e, region.id, "resize")}
                  />
                </div>
              );
            })}
          </div>

          {maxSeekSec > 0 ? (
            <div className="sv-stack-xs">
              <div className="sv-framing-seek-thumbs" role="group" aria-label="Source frame seek points">
                {SEEK_FRACTIONS.map((fraction) => {
                  const t = Math.round(maxSeekSec * fraction);
                  return (
                    <button
                      key={fraction}
                      type="button"
                      className="sv-framing-seek-thumb"
                      aria-pressed={Math.abs(seekSec - t) <= 1}
                      data-testid={`framing-seek-${Math.round(fraction * 100)}`}
                      onClick={() => handleSeek(t)}
                    >
                      {formatDuration(t)}
                    </button>
                  );
                })}
              </div>
              <RangeSlider
                id="framing-source-scrubber"
                label="Preview source frame"
                min={0}
                max={maxSeekSec}
                value={Math.min(maxSeekSec, seekSec)}
                valueLabel={formatDuration(seekSec)}
                onChange={(e) => handleSeek(Number(e.target.value) || 0)}
              />
            </div>
          ) : (
            <Typography variant="label-sm" tone="muted">
              Upload a recording or load a source URL to seek real frames. Sample frame shown for setup.
            </Typography>
          )}
        </div>

        {/* Live portrait preview */}
        <div className="sv-framing-portrait-shell" data-testid="configure-look-preview">
          <div className="sv-row-between sv-w-full">
            <Typography variant="label-md" tone="muted">
              Live output preview ({aspectRatio})
            </Typography>
            <SkeuoBadge variant="well" size="sm">
              {isStacked ? "Stacked" : "Single"}
            </SkeuoBadge>
          </div>
          <div
            className="sv-framing-portrait-frame"
            data-aspect-ratio={aspectRatio}
            data-caption-style={captionStyle}
            data-layout={framingTemplate.layout}
            style={{ fontFamily }}
          >
            {isStacked && cam2 ? (
              <>
                <div className="sv-framing-slot" data-testid="preview-slot-top">
                  <SlotCanvas key={`top-${drawRevision}`} media={previewMedia} region={cam2} slotLabel="Cam 2 (Top)" />
                  <span className="sv-framing-slot-badge">Cam 2 · Top</span>
                </div>
                <div className="sv-framing-slot" data-testid="preview-slot-bottom">
                  <SlotCanvas key={`bot-${drawRevision}`} media={previewMedia} region={cam1} slotLabel="Cam 1 (Bottom)" />
                  <span className="sv-framing-slot-badge">Cam 1 · Bottom</span>
                </div>
              </>
            ) : (
              <div className="sv-framing-slot" data-testid="preview-slot-single">
                <SlotCanvas key={`single-${drawRevision}`} media={previewMedia} region={cam1} slotLabel="Cam 1" />
                <span className="sv-framing-slot-badge">Cam 1</span>
              </div>
            )}

            {bannerLines.length > 0 ? (
              <div className="sv-framing-seam-banner" data-testid="framing-banner-preview">
                {bannerLines.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            ) : null}

            {captionEnabled ? (
              <div
                className={`sv-framing-caption-overlay sv-caption-preset look-caption-${captionStyle}`}
                data-testid="framing-caption-preview"
                data-caption-preset={captionStyle}
                style={{
                  color: usesFixedPalette ? undefined : primaryColor,
                  ["--preview-accent" as string]: accentColor
                }}
              >
                <span>Keep the </span>
                <strong style={{ color: usesFixedPalette ? undefined : accentColor }}>
                  30s moment
                </strong>
                <span> that hits.</span>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Unified Format + Numeric Frame + Captions Controls */}
      <div className="sv-framing-controls-grid">
        {/* Format & Tracking */}
        <RecessedWell className="sv-well-pad sv-stack-md" data-testid="framing-format-controls">
          <div className="sv-stack-xs">
            <Typography variant="label-lg" tone="default">Format</Typography>
            <div className="sv-framing-mode-row" role="group" aria-label="Camera layout format">
              <SkeuoButton
                type="button"
                variant={!isStacked ? "tab-active" : "tab"}
                size="sm"
                aria-pressed={!isStacked}
                data-testid="framing-layout-single-btn"
                onClick={() => handleSetLayout("single")}
              >
                One cam
              </SkeuoButton>
              <SkeuoButton
                type="button"
                variant={isStacked ? "tab-active" : "tab"}
                size="sm"
                aria-pressed={isStacked}
                data-testid="framing-layout-stacked-btn"
                onClick={() => handleSetLayout("stacked")}
              >
                Two cams (Cam 2 top · Cam 1 bottom)
              </SkeuoButton>
            </div>
            {isStacked ? (
              <Typography variant="label-sm" tone="muted">
                Cam 2 renders on top and Cam 1 renders on the bottom in both preview and MP4 export.
              </Typography>
            ) : null}
          </div>

          <Switch
            label={`Follow the faces (${framingTemplate.tracking === "face" ? "On" : "Off"})`}
            checked={framingTemplate.tracking === "face"}
            data-testid="framing-tracking-toggle"
            onChange={(event) =>
              onChangeFraming({
                ...framingTemplate,
                tracking: event.target.checked ? "face" : "off"
              })
            }
          />
          <Typography variant="label-sm" tone="muted">
            When on, camera cuts are checked and flagged for review while preserving Cam 1/Cam 2 order. Non-face regions stay anchored.
          </Typography>

          <div className="sv-stack-xs">
            <Switch
              label={`Seam banner (${isStacked && bannerEnabled ? "On" : "Off"})`}
              checked={isStacked && bannerEnabled}
              disabled={!isStacked}
              data-testid="framing-banner-toggle"
              onChange={(event) => onChangeBannerEnabled(event.target.checked)}
            />
            <Typography variant="label-sm" tone="muted">
              {isStacked
                ? "Places a 2-line headline card on the seam between Cam 2 and Cam 1. Edit each clip's headline in Review."
                : "Available in Two cams mode — adds a headline card on the seam between speakers."}
            </Typography>
          </div>

          {/* Accessible numeric box coordinates */}
          <div className="sv-stack-xs">
            <div className="sv-row-between">
              <Typography variant="label-md" tone="default">
                {effectiveActiveCam === "cam2" ? "Cam 2 (Top)" : isStacked ? "Cam 1 (Bottom)" : "Cam 1"} bounds (%)
              </Typography>
              {isStacked ? (
                <div className="sv-cluster sv-gap-xs">
                  <SkeuoButton
                    type="button"
                    variant={effectiveActiveCam === "cam1" ? "tab-active" : "tab"}
                    size="sm"
                    onClick={() => setActiveCam("cam1")}
                  >
                    Cam 1
                  </SkeuoButton>
                  <SkeuoButton
                    type="button"
                    variant={effectiveActiveCam === "cam2" ? "tab-active" : "tab"}
                    size="sm"
                    onClick={() => setActiveCam("cam2")}
                  >
                    Cam 2
                  </SkeuoButton>
                </div>
              ) : null}
            </div>
            <div className="sv-framing-numeric-grid">
              <Field htmlFor="framing-num-x" label="X %">
                <Input
                  id="framing-num-x"
                  type="number"
                  min={0}
                  max={95}
                  value={roundPct(activeRegion.x)}
                  onChange={(e) =>
                    updateRegion(effectiveActiveCam, {
                      ...activeRegion,
                      x: (Number(e.target.value) || 0) / 100
                    })
                  }
                />
              </Field>
              <Field htmlFor="framing-num-y" label="Y %">
                <Input
                  id="framing-num-y"
                  type="number"
                  min={0}
                  max={95}
                  value={roundPct(activeRegion.y)}
                  onChange={(e) =>
                    updateRegion(effectiveActiveCam, {
                      ...activeRegion,
                      y: (Number(e.target.value) || 0) / 100
                    })
                  }
                />
              </Field>
              <Field htmlFor="framing-num-w" label="W %">
                <Input
                  id="framing-num-w"
                  type="number"
                  min={5}
                  max={100}
                  value={roundPct(activeRegion.width)}
                  onChange={(e) =>
                    updateRegion(effectiveActiveCam, {
                      ...activeRegion,
                      width: (Number(e.target.value) || 5) / 100
                    })
                  }
                />
              </Field>
              <Field htmlFor="framing-num-h" label="H %">
                <Input
                  id="framing-num-h"
                  type="number"
                  min={5}
                  max={100}
                  value={roundPct(activeRegion.height)}
                  onChange={(e) =>
                    updateRegion(effectiveActiveCam, {
                      ...activeRegion,
                      height: (Number(e.target.value) || 5) / 100
                    })
                  }
                />
              </Field>
            </div>
          </div>
        </RecessedWell>

        {/* Captions */}
        <RecessedWell className="sv-well-pad sv-stack-md" data-testid="framing-caption-controls">
          <Switch
            label={`Captions (${captionEnabled ? "On" : "Off"})`}
            checked={captionEnabled}
            data-testid="framing-caption-toggle"
            onChange={(event) => onChangeCaptionEnabled(event.target.checked)}
          />
          <Typography variant="label-sm" tone="muted">
            {captionEnabled
              ? "Captions are burned into exports and can be edited before final render."
              : "No captions will be burned into exported MP4s. Transcription still finds strong moments."}
          </Typography>

          <Field htmlFor="configure-caption-style" label="Caption style">
            <Select
              id="configure-caption-style"
              value={captionStyle}
              disabled={!captionEnabled}
              onChange={(event) => onChangeCaptionStyle(event.target.value)}
            >
              {CAPTION_STYLES.map((style) => (
                <option key={style.id} value={style.id}>
                  {style.label}
                </option>
              ))}
            </Select>
          </Field>

          <div className="sv-framing-caption-tiles" role="group" aria-label="Visual caption styles">
            {CAPTION_STYLES.map((style) => (
              <button
                key={style.id}
                type="button"
                className="sv-studio-caption-tile"
                data-style={style.id}
                aria-pressed={captionStyle === style.id}
                disabled={!captionEnabled}
                onClick={() => onChangeCaptionStyle(style.id)}
              >
                <span
                  aria-hidden="true"
                  className="sv-studio-caption-sample sv-caption-preset"
                  data-caption-preset={style.id}
                >
                  <span>Make it <strong>worth watching</strong></span>
                </span>
                <span className="sv-studio-caption-title">
                  <span>{style.label}</span>
                  {captionStyle === style.id && captionEnabled ? (
                    <Icon name="check" size={14} aria-hidden="true" />
                  ) : null}
                </span>
              </button>
            ))}
          </div>
        </RecessedWell>
      </div>
    </HardwareChassis>
  );
}
