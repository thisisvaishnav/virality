import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from "react";
import {
  cameraSlotAspectRatio,
  clampCameraRegion,
  getCameraRegion,
  defaultFramingTemplate,
  defaultEditableFramingTemplate,
  framingTemplatesEqual,
  fitRegionToAspect,
  truncateBannerToTwoLines,
  type CameraRegion,
  type CameraRegionId,
  type FramingLayout,
  type FramingTemplateV1
} from "../../../shared/framing.js";
import {
  CAPTION_STYLES,
  hasFixedCaptionPalette,
  SPLIT_RATIOS,
  SPLIT_SCREEN_PRESETS,
  type AspectRatio,
  type SourceDto
} from "../../../shared/types.js";
import { useReferenceFrames } from "./useReferenceFrames.js";
import { ProjectFramingPreview } from "./ProjectFramingPreview.js";
import type { PreviewReferenceFrame } from "../project-review/MomentPreviewPlayer.js";
import { REFERENCE_FRAME_FRACTIONS } from "../../lib/reference-frame.js";
import { formatDuration } from "../../lib/format.js";
import {
  Field,
  HardwareChassis,
  Input,
  SkeuoButton,
  Switch,
  Typography
} from "../ui/index.js";
import { RESIZE_HANDLES, resizeCamera, type ResizeHandle } from "./framing-geometry.js";
import "./framing-studio.css";

export interface FramingSetupPanelProps {
  source: SourceDto | null;
  /** Local playback supplies a decoded source frame instead of requesting server stills. */
  localReference?: { sourceKey: string; frame: { url: string; timeSec: number } | null };
  projectPreview?: { projectId: string; startSec: number };
  aspectRatio: AspectRatio;
  framingTemplate: FramingTemplateV1;
  captionEnabled: boolean;
  captionStyle: string;
  bannerEnabled: boolean;
  background?: {
    enabled: boolean;
    preset: string;
    ratio: string;
    onChangeEnabled: (enabled: boolean) => void;
    onChangePreset: (preset: string) => void;
    onChangeRatio: (ratio: string) => void;
  };
  fontFamily: string;
  primaryColor: string;
  accentColor: string;
  bannerSampleText?: string;
  onChangeFraming: (next: FramingTemplateV1) => void;
  onChangeCaptionEnabled: (next: boolean) => void;
  onChangeCaptionStyle: (next: string) => void;
  onChangeBannerEnabled: (next: boolean) => void;
  rightFooter?: ReactNode;
  onReferenceReady?: (sourceId: string | null) => void;
}

const backgroundVideos = import.meta.glob<string>("../../assets/backgrounds/*.mp4", {
  eager: true,
  import: "default",
  query: "?url"
});

const backgroundPosters = import.meta.glob<string>("../../assets/backgrounds/*.webp", {
  eager: true,
  import: "default",
  query: "?url"
});

function getBackgroundVideo(preset: string) {
  return backgroundVideos[`../../assets/backgrounds/${preset}.mp4`];
}

function speakerShare(ratio?: string): number {
  return ratio === "50:50" ? 0.5 : ratio === "60:40" ? 0.6 : ratio === "70:30" ? 0.7 : 1;
}

const CAPTION_SHORT_LABELS: Record<string, string> = {
  bold_lime: "Pop",
  clean_minimal: "Clean",
  high_contrast: "Broadcast",
  boxed_word: "Box",
  editorial_serif: "Serif",
  cyan_outline: "Cyan"
};

type DragState = {
  pointerId: number;
  cameraId: CameraRegionId;
  mode: "move" | ResizeHandle;
  startX: number;
  startY: number;
  stageWidth: number;
  stageHeight: number;
  origin: CameraRegion;
};

function roundPct(value: number): number {
  return Math.round(value * 100);
}

function SlotCanvas({
  media,
  region,
  slotLabel,
  slotAspect
}: {
  media: HTMLVideoElement | HTMLImageElement | null;
  region: CameraRegion;
  slotLabel: string;
  slotAspect: number;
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
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);

    if (!media) {
      ctx.fillStyle = "rgba(255,255,255,0.2)";
      ctx.font = "600 18px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(slotLabel, w / 2, h / 2);
      return;
    }

    const mediaWidth =
      media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
    const mediaHeight =
      media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;

    if (!mediaWidth || !mediaHeight) return;

    const sx = Math.max(0, Math.min(mediaWidth - 2, region.x * mediaWidth));
    const sy = Math.max(0, Math.min(mediaHeight - 2, region.y * mediaHeight));
    const sw = Math.max(2, Math.min(mediaWidth - sx, region.width * mediaWidth));
    const sh = Math.max(2, Math.min(mediaHeight - sy, region.height * mediaHeight));

    const srcRatio = sw / sh;
    const dstRatio = w / h;
    const contain = region.fit === "free";
    const fillHeight = contain ? srcRatio > dstRatio : srcRatio < dstRatio;
    const drawW = fillHeight ? w : h * srcRatio;
    const drawH = fillHeight ? w / srcRatio : h;
    const drawX = (w - drawW) / 2;
    const drawY = (h - drawH) / 2;

    try {
      ctx.drawImage(media, sx, sy, sw, sh, drawX, drawY, drawW, drawH);
    } catch {
      // Ignore cross-origin or unready frames.
    }
  });

  return (
    <canvas
      ref={canvasRef}
      width={360}
      height={Math.round(360 / slotAspect)}
      className="sv-framing-slot-canvas"
      aria-label={`${slotLabel} preview`}
    />
  );
}

/**
 * Accessible numeric bounds editor rendered inside the collapsed More options drawer.
 */
export function FramingBoundsControls({
  framingTemplate,
  onChangeFraming,
  aspectRatio,
  backgroundRatio,
  disabled = false
}: {
  framingTemplate: FramingTemplateV1;
  aspectRatio: AspectRatio;
  backgroundRatio?: string;
  onChangeFraming: (next: FramingTemplateV1) => void;
  disabled?: boolean;
}) {
  const isStacked = framingTemplate.layout === "stacked";
  const [activeCam, setActiveCam] = useState<CameraRegionId>("cam1");
  const effectiveActiveCam: CameraRegionId = isStacked ? activeCam : "cam1";
  const cam1 = getCameraRegion(framingTemplate, "cam1")!;
  const cam2 = getCameraRegion(framingTemplate, "cam2");
  const activeRegion = effectiveActiveCam === "cam2" && cam2 ? cam2 : cam1;

  const sourceAspect = framingTemplate.referenceFrame
    ? framingTemplate.referenceFrame.previewWidth / framingTemplate.referenceFrame.previewHeight : 16 / 9;
  const normalizedAspect = cameraSlotAspectRatio(aspectRatio, framingTemplate.layout) / speakerShare(backgroundRatio) / sourceAspect;

  const updateRegion = (cameraId: CameraRegionId, nextRegion: CameraRegion) => {
    if (disabled) return;
    const clamped = clampCameraRegion({ ...nextRegion, fit: nextRegion.fit ?? "slot" });
    onChangeFraming({
      ...framingTemplate,
      regions: framingTemplate.regions.map((region) =>
        region.id === cameraId ? clamped : region
      )
    });
  };

  return (
    <div className="sv-stack-xs" data-testid="framing-bounds-controls">
      <div className="sv-row-between-wrap">
        <Typography variant="label-md" tone="default">
          {effectiveActiveCam === "cam2"
            ? "Cam 2 (Top)"
            : isStacked
              ? "Cam 1 (Bottom)"
              : "Cam 1"}{" "}
          bounds (%)
        </Typography>
        {isStacked ? (
          <div className="sv-framing-mode-row">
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
            disabled={disabled}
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
            disabled={disabled}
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
            disabled={disabled}
            type="number"
            min={5}
            max={100}
            value={roundPct(activeRegion.width)}
            onChange={(e) =>
              updateRegion(effectiveActiveCam, resizeCamera(activeRegion, "e",
                (Number(e.target.value) || 5) / 100 - activeRegion.width, 0, normalizedAspect))
            }
          />
        </Field>
        <Field htmlFor="framing-num-h" label="H %">
          <Input
            id="framing-num-h"
            disabled={disabled}
            type="number"
            min={5}
            max={100}
            value={roundPct(activeRegion.height)}
            onChange={(e) =>
              updateRegion(effectiveActiveCam, resizeCamera(activeRegion, "s",
                0, (Number(e.target.value) || 5) / 100 - activeRegion.height, normalizedAspect))
            }
          />
        </Field>
      </div>
    </div>
  );
}

/**
 * Simple two-column Configure studio matching the reference screenshot:
 * Left card: Frame it (16:9 stage, 8-handle Cam 1 / Cam 2 boxes, 4 thumbnails, Follow the faces).
 * Right rail: Format / Banner / Captions / tiles / live phone preview, plus optional rightFooter card.
 */
export function FramingSetupPanel({
  source,
  localReference,
  projectPreview,
  aspectRatio,
  framingTemplate,
  captionEnabled,
  captionStyle,
  bannerEnabled,
  background,
  fontFamily,
  primaryColor,
  accentColor,
  bannerSampleText = "Why most podcast clips lose viewers in 3 seconds",
  onChangeFraming,
  onChangeCaptionEnabled,
  onChangeCaptionStyle,
  onChangeBannerEnabled,
  rightFooter,
  onReferenceReady
}: FramingSetupPanelProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stillRef = useRef<HTMLImageElement | null>(null);
  const initializedSource = useRef<string | null>(null);
  const layoutDrafts = useRef<{ sourceId: string | null; layouts: Partial<Record<FramingLayout, FramingTemplateV1>> }>({ sourceId: null, layouts: {} });
  const previousRatio = useRef<{ aspect: AspectRatio; share: number } | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const [activeCam, setActiveCam] = useState<CameraRegionId>("cam1");
  const references = useReferenceFrames(localReference ? null : source, framingTemplate.referenceFrame?.sourceId === source?.id ? framingTemplate.referenceFrame?.fraction : undefined);
  const [playbackReference, setPlaybackReference] = useState<{ sourceId: string; frame: PreviewReferenceFrame } | null>(null);
  const captured = playbackReference?.sourceId === source?.id ? playbackReference?.frame : undefined;
  const frame = localReference ? localReference.frame : captured ?? references.frame;
  const sourceKey = localReference?.sourceKey ?? source?.id;
  const [sourceAspect, setSourceAspect] = useState<number>(16 / 9);
  const [decodedUrl, setDecodedUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const currentFrame = useRef<string | undefined>(undefined);
  currentFrame.current = frame?.url;
  const frameReady = Boolean(frame && decodedUrl === frame.url);
  const imageFailed = Boolean(frame && failedUrl === frame.url);
  useEffect(() => { onReferenceReady?.(frameReady ? source?.id ?? null : null); }, [frameReady, source?.id, onReferenceReady]);
  useEffect(() => {
    const drag = dragRef.current;
    dragRef.current = null;
    const stage = stageRef.current;
    if (drag && stage?.hasPointerCapture(drag.pointerId)) stage.releasePointerCapture(drag.pointerId);
  }, [sourceKey, frame?.url]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const drag = dragRef.current;
      if (!drag) return;
      const rect = stage.getBoundingClientRect();
      if (Math.abs(rect.width - drag.stageWidth) <= 1 && Math.abs(rect.height - drag.stageHeight) <= 1) return;
      // Stop a drag if the responsive stage changes under the pointer.
      dragRef.current = null;
      if (stage.hasPointerCapture(drag.pointerId)) stage.releasePointerCapture(drag.pointerId);
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  const isStacked = framingTemplate.layout === "stacked";
  const effectiveActiveCam: CameraRegionId = isStacked ? activeCam : "cam1";
  const cam1 = getCameraRegion(framingTemplate, "cam1")!;
  const cam2 = getCameraRegion(framingTemplate, "cam2");
  const activeRegion = effectiveActiveCam === "cam2" && cam2 ? cam2 : cam1;
  const hasBackground = Boolean(background?.enabled && !isStacked);
  const topShare = speakerShare(hasBackground ? background?.ratio : undefined);
  const slotAspect = cameraSlotAspectRatio(aspectRatio, framingTemplate.layout) / topShare;
  const selectedBackground = background ? getBackgroundVideo(background.preset) : undefined;

  useEffect(() => {
    const oldRatio = previousRatio.current;
    if (!frameReady || (oldRatio?.aspect === aspectRatio && oldRatio.share === topShare)) return;
    previousRatio.current = { aspect: aspectRatio, share: topShare };
    if (oldRatio === null && topShare === 1) return;
    const resizeForRatio = (template: FramingTemplateV1, share: number): FramingTemplateV1 => ({
      ...template,
      regions: template.regions.map(region => region.fit === "free" ? region : {
        ...fitRegionToAspect(region.id, region.x + region.width / 2, region.y + region.height / 2,
          region.height, cameraSlotAspectRatio(aspectRatio, template.layout) / share, sourceAspect), fit: "slot"
      })
    });
    if (oldRatio?.aspect !== aspectRatio) {
      for (const layout of ["single", "stacked"] as const) {
        const stored = layoutDrafts.current.layouts[layout];
        if (stored) layoutDrafts.current.layouts[layout] = resizeForRatio(stored, 1);
      }
    }
    onChangeFraming(resizeForRatio(framingTemplate, topShare));
  }, [aspectRatio, topShare, frameReady, framingTemplate, onChangeFraming, sourceAspect]);

  const updateRegion = useCallback(
    (cameraId: CameraRegionId, nextRegion: CameraRegion) => {
      const clamped = clampCameraRegion({ ...nextRegion, fit: nextRegion.fit ?? "slot" });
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
    const sourceId = sourceKey ?? null;
    if (layoutDrafts.current.sourceId !== sourceId) layoutDrafts.current = { sourceId, layouts: {} };
    layoutDrafts.current.layouts[framingTemplate.layout] = framingTemplate;
    const nextTemplate = layoutDrafts.current.layouts[nextLayout] ?? defaultEditableFramingTemplate(
      nextLayout, aspectRatio, framingTemplate.tracking, sourceAspect
    );
    onChangeFraming({ ...nextTemplate, tracking: framingTemplate.tracking, referenceFrame: framingTemplate.referenceFrame });
    if (nextLayout === "single") {
      setActiveCam("cam1");
      if (bannerEnabled) onChangeBannerEnabled(false);
    }
  };

  const handlePointerDown = (
    event: ReactPointerEvent<HTMLElement>,
    cameraId: CameraRegionId,
    mode: "move" | ResizeHandle
  ) => {
    if (!frameReady || event.button !== 0 || dragRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    const stage = stageRef.current;
    const region = getCameraRegion(framingTemplate, cameraId);
    if (!stage || !region) return;
    const rect = stage.getBoundingClientRect();
    setActiveCam(cameraId);
    dragRef.current = {
      pointerId: event.pointerId,
      cameraId,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      stageWidth: Math.max(1, rect.width),
      stageHeight: Math.max(1, rect.height),
      origin: region
    };
    stage.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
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

    const normAspect = slotAspect / Math.max(0.1, sourceAspect);
    updateRegion(
      drag.cameraId,
      resizeCamera(drag.origin, drag.mode, dx, dy, normAspect)
    );
  };

  const finishDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const stage = stageRef.current;
    if (stage?.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
  };

  const cancelDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    finishDrag(event);
    updateRegion(drag.cameraId, drag.origin);
  };

  function setCropFit(fit: "slot" | "free") {
    if (!frameReady || activeRegion.fit === fit) return;
    if (fit === "free") {
      updateRegion(activeRegion.id, { ...activeRegion, fit });
      return;
    }
    updateRegion(activeRegion.id, {
      ...fitRegionToAspect(activeRegion.id, activeRegion.x + activeRegion.width / 2,
        activeRegion.y + activeRegion.height / 2, activeRegion.height, slotAspect, sourceAspect),
      fit
    });
  }

  function resetCrop() {
    if (!frameReady) return;
    const normalizedAspect = slotAspect / sourceAspect;
    const fit = activeRegion.fit ?? "slot";
    const centerX = isStacked ? activeRegion.id === "cam1" ? 0.26 : 0.74 : 0.5;
    const height = Math.min(0.84, (isStacked ? 0.45 : 0.84) / normalizedAspect);
    const reset = fitRegionToAspect(activeRegion.id, centerX, 0.5, height, slotAspect, sourceAspect);
    updateRegion(activeRegion.id, { ...reset, fit });
  }

  const handleBoxKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    cameraId: CameraRegionId
  ) => {
    const region = getCameraRegion(framingTemplate, cameraId);
    if (!region) return;
    const step = 0.02;
    const normAspect = slotAspect / Math.max(0.1, sourceAspect);

    if (event.shiftKey) {
      const dx = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
      const dy = event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0;
      if (dx || dy) {
        event.preventDefault();
        updateRegion(cameraId, resizeCamera(region, dx ? "e" : "s", dx, dy, normAspect));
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

  const displayAspect = sourceKey && initializedSource.current === sourceKey ? sourceAspect : 16 / 9;
  const stageAspect = Math.max(0.8, Math.min(16 / 9, displayAspect));
  const previewMedia = frameReady ? stillRef.current : null;
  const drawRevision = `${decodedUrl ?? "empty"}-${aspectRatio}-${JSON.stringify(framingTemplate)}`;
  const bannerLines = isStacked && bannerEnabled ? truncateBannerToTwoLines(bannerSampleText) : [];
  const usesFixedPalette = hasFixedCaptionPalette(captionStyle);

  const stillPreview = (
          <div className="sv-framing-phone-wrap" data-testid="configure-look-preview">
            <div className="sv-framing-phone-bezel">
              <div
                className="sv-framing-portrait-frame"
                data-aspect-ratio={aspectRatio}
                data-caption-style={captionStyle}
                data-layout={hasBackground ? "background" : framingTemplate.layout}
                style={{ fontFamily, ["--framing-speaker-share" as string]: `${topShare * 100}%` }}
              >
                {hasBackground ? (
                  <>
                    <div className="sv-framing-slot sv-framing-background-top" data-testid="preview-slot-background-top">
                      <SlotCanvas key={`speaker-${drawRevision}`} media={previewMedia} region={cam1}
                        slotLabel="Cam 1" slotAspect={slotAspect} />
                    </div>
                    <div className="sv-framing-slot sv-framing-background-bottom" data-testid="preview-slot-background-bottom">
                      {selectedBackground ? (
                        <video
                          key={selectedBackground}
                          className="sv-framing-background-video"
                          data-testid="preview-background-video"
                          aria-label="Muted background loop preview"
                          muted autoPlay loop playsInline preload="metadata" src={selectedBackground}
                        />
                      ) : <Typography variant="body-md" tone="muted">Choose an available motion clip</Typography>}
                    </div>
                  </>
                ) : isStacked && cam2 ? (
                  <>
                    <div className="sv-framing-slot" data-testid="preview-slot-top">
                      <SlotCanvas
                        key={`top-${drawRevision}`}
                        media={previewMedia}
                        region={cam2}
                        slotLabel="Cam 2"
                        slotAspect={slotAspect}
                      />
                    </div>
                    <div className="sv-framing-slot" data-testid="preview-slot-bottom">
                      <SlotCanvas
                        key={`bot-${drawRevision}`}
                        media={previewMedia}
                        region={cam1}
                        slotLabel="Cam 1"
                        slotAspect={slotAspect}
                      />
                    </div>
                  </>
                ) : (
                  <div className="sv-framing-slot" data-testid="preview-slot-single">
                    <SlotCanvas
                      key={`single-${drawRevision}`}
                      media={previewMedia}
                      region={cam1}
                      slotLabel="Cam 1"
                      slotAspect={slotAspect}
                    />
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
                    aria-label="Example caption styling, not the source transcript"
                    data-caption-preset={captionStyle}
                    style={{
                      color: usesFixedPalette ? undefined : primaryColor,
                      ["--preview-accent" as string]: accentColor
                    }}
                  >
                    <span>No way </span>
                    <strong style={{ color: usesFixedPalette ? undefined : accentColor }}>
                      bro
                    </strong>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
  );

  return (
    <div className={`sv-framing-studio${localReference ? " sv-framing-studio-local" : ""}`}>
      <div className="sv-framing-left-rail">
      <HardwareChassis as="section" className="sv-card-pad sv-dashboard-panel sv-framing-card" aria-label="Frame it">
        <div className="sv-framing-card-head">
          <Typography as="h2" variant="title-lg">Frame it</Typography>
          <Typography as="p" variant="body-md" tone="muted" className="sv-framing-copy">
            {isStacked
              ? "Drag the green box (Cam 2) over what goes on top and the blue box (Cam 1) over what goes below. Select either camera, then pull any edge or corner. Use Free resize to change width and height independently."
              : "Drag the blue box (Cam 1) over your subject. Pull any edge or corner to resize, or choose Free resize for independent width and height."}
          </Typography>
        </div>

        {localReference && <div className="sv-framing-mode-row" role="group" aria-label="Camera layout format">
          <SkeuoButton type="button" size="sm" variant={!isStacked ? "tab-active" : "tab"}
            aria-pressed={!isStacked} data-testid="framing-layout-single-btn" onClick={() => { background?.onChangeEnabled(false); handleSetLayout("single"); }}>One cam</SkeuoButton>
          <SkeuoButton type="button" size="sm" variant={isStacked ? "tab-active" : "tab"}
            aria-pressed={isStacked} data-testid="framing-layout-stacked-btn" onClick={() => { background?.onChangeEnabled(false); handleSetLayout("stacked"); }}>Two cams</SkeuoButton>
        </div>}

        <div className="sv-framing-editor-controls" aria-disabled={!frameReady}>
          {isStacked ? (
            <div className="sv-framing-mode-row" role="group" aria-label="Select camera crop">
              <SkeuoButton type="button" size="sm" variant={effectiveActiveCam === "cam1" ? "tab-active" : "tab"}
                aria-pressed={effectiveActiveCam === "cam1"} onClick={() => setActiveCam("cam1")}>Cam 1 (Bottom)</SkeuoButton>
              <SkeuoButton type="button" size="sm" variant={effectiveActiveCam === "cam2" ? "tab-active" : "tab"}
                aria-pressed={effectiveActiveCam === "cam2"} onClick={() => setActiveCam("cam2")}>Cam 2 (Top)</SkeuoButton>
            </div>
          ) : null}
          <div className="sv-framing-mode-row" role="group" aria-label="Crop resize mode">
            <SkeuoButton type="button" size="sm" variant={activeRegion.fit !== "free" ? "tab-active" : "tab"}
              disabled={!frameReady} aria-pressed={activeRegion.fit !== "free"} onClick={() => setCropFit("slot")}>Fit to slot</SkeuoButton>
            <SkeuoButton type="button" size="sm" variant={activeRegion.fit === "free" ? "tab-active" : "tab"}
              disabled={!frameReady} aria-pressed={activeRegion.fit === "free"} onClick={() => setCropFit("free")}>Free resize</SkeuoButton>
            <SkeuoButton type="button" size="sm" variant="tab" disabled={!frameReady} onClick={resetCrop}>Reset crop</SkeuoButton>
          </div>
        </div>

        <div className="sv-framing-source-stage" data-testid="framing-source-stage" style={{ aspectRatio: stageAspect }}>
          <div
            ref={stageRef}
            className="sv-framing-source-content"
            data-testid="framing-source-content"
            style={{
              width: `${Math.min(100, displayAspect / stageAspect * 100)}%`,
              height: `${Math.min(100, stageAspect / displayAspect * 100)}%`
            }}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={cancelDrag}
            onLostPointerCapture={cancelDrag}
          >
          {frame && !imageFailed ? (
            <img
              key={frame.url}
              ref={stillRef}
              src={frame.url}
              alt={`Reference frame from ${source?.title ?? "source video"}`}
              data-testid="framing-reference-image"
              data-source-id={source?.id}
              data-frame-time={frame.timeSec}
              className="sv-framing-source-media"
              onError={() => { if (currentFrame.current === frame.url) setFailedUrl(frame.url); }}
              onLoad={(event) => {
                const image = event.currentTarget;
                if (image.src !== currentFrame.current || image.src !== frame.url || !image.naturalWidth || !image.naturalHeight) return;
                const actualAspect = image.naturalWidth / image.naturalHeight;
                setSourceAspect(actualAspect);
                setDecodedUrl(frame.url);
                if (localReference) {
                  if (initializedSource.current !== localReference.sourceKey) {
                    initializedSource.current = localReference.sourceKey;
                    const editable = defaultEditableFramingTemplate(framingTemplate.layout, aspectRatio, framingTemplate.tracking);
                    if (framingTemplatesEqual(framingTemplate, editable)) {
                      onChangeFraming(defaultEditableFramingTemplate(framingTemplate.layout, aspectRatio, framingTemplate.tracking, actualAspect));
                    }
                  }
                } else if (source && frame) {
                  let template = framingTemplate;
                  if (initializedSource.current !== source.id) {
                    initializedSource.current = source.id;
                    const initial = defaultFramingTemplate(framingTemplate.layout, aspectRatio, framingTemplate.tracking);
                    const editable = defaultEditableFramingTemplate(framingTemplate.layout, aspectRatio, framingTemplate.tracking);
                    if (!framingTemplate.referenceFrame && (framingTemplatesEqual(framingTemplate, initial) || framingTemplatesEqual(framingTemplate, editable))) {
                      template = defaultEditableFramingTemplate(framingTemplate.layout, aspectRatio, framingTemplate.tracking, actualAspect);
                    }
                  }
                  const referenceFrame = { sourceId: source.id, timestampSec: frame.timeSec,
                    fraction: references.selected, previewWidth: image.naturalWidth, previewHeight: image.naturalHeight };
                  if (!framingTemplatesEqual(framingTemplate, { ...template, referenceFrame })) {
                    onChangeFraming({ ...template, referenceFrame });
                  }
                }
              }}
            />
          ) : null}
          {!frameReady ? (
            <div className="sv-reference-empty" role="status" data-testid="framing-reference-status">
              {localReference ? "Play the preview and choose a frame to position the camera crops." : !source ? "Load a video to choose its actual frame." : references.pending && !imageFailed ? "Loading a frame from your video…" : "Reference frame unavailable. Upload an accessible original or retry."}
              {source && (!references.pending || imageFailed) ? (
                <SkeuoButton type="button" size="sm" variant="tab" onClick={() => { setPlaybackReference(null); references.retry(); }}>Retry frame</SkeuoButton>
              ) : null}
            </div>
          ) : null}

          {frameReady && framingTemplate.regions.map((region) => {
            const isSelected = effectiveActiveCam === region.id;
            const tabText = region.id === "cam2" ? "CAM 2" : "CAM 1";
            const ariaLabel =
              region.id === "cam2"
                ? "Cam 2 (Top) framing box — arrow keys to move, Shift+arrow to resize"
                : isStacked
                  ? "Cam 1 (Bottom) framing box — arrow keys to move, Shift+arrow to resize"
                  : "Cam 1 framing box — arrow keys to move, Shift+arrow to resize";

            return (
              <div
                key={region.id}
                role="button"
                tabIndex={0}
                aria-label={ariaLabel}
                data-testid={`framing-box-${region.id}`}
                data-camera-id={region.id}
                data-active={isSelected ? "true" : "false"}
                data-near-top={region.y < 0.08 ? "true" : "false"}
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
                <span className="sv-framing-box-label">{tabText}</span>
                {RESIZE_HANDLES.map((handle) => (
                  <span
                    key={handle}
                    className="sv-framing-handle"
                    data-handle={handle}
                    data-testid={`framing-resize-${region.id}-${handle}`}
                    aria-hidden="true"
                    onPointerDown={(e) => handlePointerDown(e, region.id, handle)}
                  />
                ))}
              </div>
            );
          })}
          </div>
        </div>

        {localReference ? <p className="sv-framing-helper-note">{frameReady && frame ? `Reference at ${formatDuration(frame.timeSec)} · Changes update the live preview` : "Waiting for a decoded source frame."}</p> : <div className="sv-framing-thumbs-block">
          <div className="sv-framing-seek-thumbs" role="group" aria-label="Source frame seek points">
            {REFERENCE_FRAME_FRACTIONS.map((fraction) => {
              const thumb = references.frames[fraction];
              return (
                <button
                  key={fraction}
                  type="button"
                  className="sv-framing-seek-thumb"
                  disabled={!thumb}
                  aria-pressed={Boolean(thumb && !captured && references.selected === fraction && frameReady)}
                  aria-label={thumb ? `Jump to frame at ${formatDuration(thumb.timeSec)}` : "Reference frame unavailable"}
                  data-testid={`framing-seek-${Math.round(fraction * 100)}`}
                  onClick={() => { if (captured || fraction !== references.selected) onReferenceReady?.(null); setPlaybackReference(null); references.select(fraction); }}
                >
                  {thumb ? <img src={thumb.url} alt="" /> : <span className="sv-reference-thumb-empty">{references.pending ? "Loading…" : "—"}</span>}
                  {thumb ? <span className="sv-framing-thumb-time">{formatDuration(thumb.timeSec)}</span> : null}
                </button>
              );
            })}
          </div>
          <p className="sv-framing-helper-note">{frameReady && frame ? `Reference at ${formatDuration(frame.timeSec)} · ${captured ? "Changes update the live preview" : "Draw on the frame you like best"}` : "Crop controls unlock after a real reference frame loads."}</p>
          {references.error && frameReady ? <p className="sv-framing-helper-note" role="status">Some seek frames could not load. <SkeuoButton type="button" variant="ghost" size="sm" onClick={references.retry}>Retry</SkeuoButton></p> : null}
        </div>}

        {!localReference && <Switch
          id="framing-tracking-input"
          label="Follow the faces"
          description="Flag scene changes for review while keeping your selected camera crops in place."
          aria-label="Follow the faces"
          checked={framingTemplate.tracking === "face"}
          data-testid="framing-tracking-toggle"
          wrapperClassName="sv-framing-face-row"
          onChange={(event) =>
            onChangeFraming({
              ...framingTemplate,
              tracking: event.target.checked ? "face" : "off"
            })
          }
        />}
      </HardwareChassis>

        {!localReference && background && hasBackground ? (
        <HardwareChassis as="section" className="sv-card-pad sv-dashboard-panel sv-stack-sm" data-testid="split-screen-preset-controls" aria-label="Background motion library">
          <Typography as="h2" variant="title-md">Motion library</Typography>
          <div className="sv-framing-background-library" role="group" aria-label="Background motion clips">
            {SPLIT_SCREEN_PRESETS.map(preset => {
              const url = getBackgroundVideo(preset.id);
              const poster = backgroundPosters[`../../assets/backgrounds/${preset.id}.webp`];
              return (
                <SkeuoButton
                  key={preset.id}
                  type="button"
                  variant={background.preset === preset.id ? "tab-active" : "tab"}
                  className="sv-framing-background-tile"
                  aria-pressed={background.preset === preset.id}
                  data-testid={`background-preset-${preset.id}`}
                  disabled={!url}
                  onClick={() => background.onChangePreset(preset.id)}
                >
                  {poster ? <img loading="lazy" decoding="async" alt="" src={poster} /> : null}
                  <span>{preset.label}</span>
                </SkeuoButton>
              );
            })}
          </div>
          <div className="sv-stack-xs" role="group" aria-label="Split ratio">
            <Typography variant="label-md" tone="muted">Split ratio · speaker / background</Typography>
            <div className="sv-framing-mode-row">
              {SPLIT_RATIOS.map(ratio => (
                <SkeuoButton key={ratio} type="button" size="sm"
                  variant={background.ratio === ratio ? "tab-active" : "tab"}
                  aria-pressed={background.ratio === ratio}
                  onClick={() => background.onChangeRatio(ratio)}>{ratio}</SkeuoButton>
              ))}
            </div>
          </div>
        </HardwareChassis>
      ) : null}
      </div>

      {/* Right column: Setup card + optional How many shorts card */}
      {!localReference && <div className="sv-framing-right-rail">
        <HardwareChassis
          as="section"
          className="sv-card-pad sv-dashboard-panel sv-framing-card sv-framing-setup-stack"
          data-testid="configure-section-look"
          aria-label="Format, banner, captions, and preview"
        >
          <div role="group" aria-label="Layout options" data-testid="configure-background-video-section" className="sv-stack-sm">
            <Typography as="h2" variant="title-md">Layout options</Typography>
            <div className="sv-framing-format-grid" role="group" aria-label="Camera layout format">
              <SkeuoButton
                type="button"
                className="sv-framing-format-card"
                variant={isStacked || hasBackground ? "tab" : "tab-active"}
                aria-pressed={!isStacked && !hasBackground}
                data-testid="framing-layout-single-btn"
                onClick={() => { background?.onChangeEnabled(false); handleSetLayout("single"); }}
              >
                <svg width="24" height="28" viewBox="0 0 24 28" fill="none" aria-hidden="true">
                  <rect
                    x="3"
                    y="2"
                    width="18"
                    height="24"
                    rx="4"
                    fill="var(--framing-cam1)"
                    fillOpacity="0.22"
                    stroke="var(--framing-cam1)"
                    strokeWidth="2"
                  />
                </svg>
                <span className="sv-framing-format-name">One cam</span>
                <span className="sv-framing-format-sub">Cam 1 + captions</span>
              </SkeuoButton>

              <SkeuoButton
                type="button"
                className="sv-framing-format-card"
                variant={isStacked ? "tab-active" : "tab"}
                aria-pressed={isStacked}
                data-testid="framing-layout-stacked-btn"
                onClick={() => handleSetLayout("stacked")}
              >
                <svg width="24" height="28" viewBox="0 0 24 28" fill="none" aria-hidden="true">
                  <rect
                    x="3"
                    y="2"
                    width="18"
                    height="24"
                    rx="4"
                    fill="none"
                    stroke="var(--framing-cam2)"
                    strokeWidth="2"
                  />
                  <rect x="5" y="4" width="14" height="9" rx="2" fill="var(--framing-cam2)" fillOpacity="0.55" />
                  <rect x="5" y="15" width="14" height="9" rx="2" fill="var(--framing-cam1)" fillOpacity="0.55" />
                </svg>
                <span className="sv-framing-format-name">Two cams</span>
                <span className="sv-framing-format-sub">Cam 2 on top, Cam 1 below</span>
              </SkeuoButton>
            </div>
            {background ? <>
              <Switch
                id="framing-background-input"
                label="Background split"
                aria-label="Background split"
                description="Use a 9:16 canvas with the speaker on top and a muted motion loop below."
                checked={hasBackground}
                onChange={(event) => {
                  if (event.target.checked) handleSetLayout("single");
                  background.onChangeEnabled(event.target.checked);
                }}
              />
            </> : null}
          </div>

          {projectPreview && source && source.status === "ready" && !source.isExpired ? (
            <ProjectFramingPreview key={`${projectPreview.projectId}:${source.id}`} projectId={projectPreview.projectId} source={source}
              config={{ aspectRatio, framingTemplate, captionEnabled: false, bannerEnabled,
                splitScreenEnabled: hasBackground, splitScreenPreset: background?.preset ?? null, splitRatio: background?.ratio ?? "50:50" }}
              initialStartSec={projectPreview.startSec} onReferenceFrame={(captured) => {
                if (captured.timeSec < source.durationSec) setPlaybackReference({ sourceId: source.id, frame: captured });
              }}>{stillPreview}</ProjectFramingPreview>
          ) : stillPreview}

          <Switch
            id="framing-banner-input"
            label="Banner"
            description={isStacked ? "A headline card on the seam between the cams" : "Available in Two cams mode"}
            aria-label="Banner"
            checked={isStacked && bannerEnabled}
            disabled={!isStacked}
            data-testid="framing-banner-toggle"
            onChange={(event) => onChangeBannerEnabled(event.target.checked)}
          />

          <div className="sv-stack-sm">
            <Switch
              id="framing-caption-input"
              label="Captions"
              description={captionEnabled ? "Example styling only; subtitles are generated automatically" : "No burned-in captions on export"}
              aria-label="Captions"
              checked={captionEnabled}
              data-testid="framing-caption-toggle"
              onChange={(event) => onChangeCaptionEnabled(event.target.checked)}
            />

            <div
              className="sv-framing-caption-grid"
              role="group"
              aria-label="Visual caption styles"
            >
              {CAPTION_STYLES.map((style) => (
                <SkeuoButton
                  key={style.id}
                  type="button"
                  className="sv-framing-caption-tile"
                  variant={captionStyle === style.id ? "tab-active" : "tab"}
                  data-style={style.id}
                  aria-label={style.label}
                  title={style.label}
                  aria-pressed={captionStyle === style.id}
                  disabled={!captionEnabled}
                  onClick={() => onChangeCaptionStyle(style.id)}
                >
                  <span
                    aria-hidden="true"
                    className="sv-framing-caption-swatch sv-caption-preset"
                    data-caption-preset={style.id}
                  >
                    No way
                  </span>
                  <span className="sv-framing-caption-name">
                    {CAPTION_SHORT_LABELS[style.id] ?? style.label}
                  </span>
                </SkeuoButton>
              ))}
            </div>
          </div>

        </HardwareChassis>

        {rightFooter}
      </div>}
    </div>
  );
}
