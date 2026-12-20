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
  Input,
  SkeuoButton,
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
  rightFooter?: ReactNode;
}

type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

const RESIZE_HANDLES: readonly ResizeHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const SEEK_FRACTIONS = [0.12, 0.36, 0.6, 0.84] as const;

const CAPTION_SHORT_LABELS: Record<string, string> = {
  bold_lime: "Pop",
  clean_minimal: "Clean",
  high_contrast: "Broadcast",
  boxed_word: "Box",
  editorial_serif: "Serif",
  cyan_outline: "Cyan"
};

type DragState = {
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

/**
 * Resizes a camera box from any edge or corner handle while keeping the
 * target output slot aspect ratio and clamping inside [0, 1].
 */
function resizeRegionFromHandle(
  origin: CameraRegion,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  normAspect: number
): CameraRegion {
  const cx = origin.x + origin.width / 2;
  const cy = origin.y + origin.height / 2;

  let nextWidth = origin.width;
  if (handle === "e" || handle === "ne" || handle === "se") {
    nextWidth = origin.width + dx;
  } else if (handle === "w" || handle === "nw" || handle === "sw") {
    nextWidth = origin.width - dx;
  } else if (handle === "s") {
    nextWidth = (origin.height + dy) * normAspect;
  } else if (handle === "n") {
    nextWidth = (origin.height - dy) * normAspect;
  }

  let nextHeight = nextWidth / normAspect;

  // Enforce minimum dimensions in both axes.
  if (nextWidth < MIN_CAMERA_REGION_SIZE) {
    nextWidth = MIN_CAMERA_REGION_SIZE;
    nextHeight = nextWidth / normAspect;
  }
  if (nextHeight < MIN_CAMERA_REGION_SIZE) {
    nextHeight = MIN_CAMERA_REGION_SIZE;
    nextWidth = nextHeight * normAspect;
  }

  // Anchor the opposite corner or edge depending on the dragged handle.
  const anchorRight = origin.x + origin.width;
  const anchorBottom = origin.y + origin.height;
  let x = origin.x;
  let y = origin.y;

  if (handle === "w" || handle === "nw" || handle === "sw") {
    x = anchorRight - nextWidth;
  } else if (handle === "n" || handle === "s") {
    x = cx - nextWidth / 2;
  }

  if (handle === "n" || handle === "nw" || handle === "ne") {
    y = anchorBottom - nextHeight;
  } else if (handle === "e" || handle === "w") {
    y = cy - nextHeight / 2;
  }

  // Bound maximum size to fit the stage without breaking aspect ratio.
  const maxW =
    handle === "w" || handle === "nw" || handle === "sw"
      ? anchorRight
      : handle === "e" || handle === "ne" || handle === "se"
        ? 1 - origin.x
        : 1;
  const maxH =
    handle === "n" || handle === "nw" || handle === "ne"
      ? anchorBottom
      : handle === "s" || handle === "sw" || handle === "se"
        ? 1 - origin.y
        : 1;

  if (nextWidth > maxW) {
    nextWidth = maxW;
    nextHeight = nextWidth / normAspect;
  }
  if (nextHeight > maxH) {
    nextHeight = maxH;
    nextWidth = nextHeight * normAspect;
  }

  if (handle === "w" || handle === "nw" || handle === "sw") {
    x = anchorRight - nextWidth;
  } else if (handle === "n" || handle === "s") {
    x = Math.max(0, Math.min(1 - nextWidth, cx - nextWidth / 2));
  }

  if (handle === "n" || handle === "nw" || handle === "ne") {
    y = anchorBottom - nextHeight;
  } else if (handle === "e" || handle === "w") {
    y = Math.max(0, Math.min(1 - nextHeight, cy - nextHeight / 2));
  }

  return clampCameraRegion({
    id: origin.id,
    x,
    y,
    width: nextWidth,
    height: nextHeight
  });
}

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
    ctx.fillStyle = "#14110f";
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
      // Ignore cross-origin or unready frames.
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

function OrangeSwitch({
  id,
  checked,
  disabled,
  testId,
  ariaLabel,
  onChange
}: {
  id: string;
  checked: boolean;
  disabled?: boolean;
  testId?: string;
  ariaLabel: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="sv-cfg-switch" htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        data-testid={testId}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="sv-cfg-switch-track" aria-hidden="true" />
    </label>
  );
}

/**
 * Accessible numeric bounds editor rendered inside the collapsed More options drawer.
 */
export function FramingBoundsControls({
  framingTemplate,
  onChangeFraming
}: {
  framingTemplate: FramingTemplateV1;
  onChangeFraming: (next: FramingTemplateV1) => void;
}) {
  const isStacked = framingTemplate.layout === "stacked";
  const [activeCam, setActiveCam] = useState<CameraRegionId>("cam1");
  const effectiveActiveCam: CameraRegionId = isStacked ? activeCam : "cam1";
  const cam1 = getCameraRegion(framingTemplate, "cam1")!;
  const cam2 = getCameraRegion(framingTemplate, "cam2");
  const activeRegion = effectiveActiveCam === "cam2" && cam2 ? cam2 : cam1;

  const updateRegion = (cameraId: CameraRegionId, nextRegion: CameraRegion) => {
    const clamped = clampCameraRegion(nextRegion);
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
  );
}

/**
 * Simple two-column Configure studio matching the reference screenshot:
 * Left card: Frame it (16:9 stage, 8-handle Cam 1 / Cam 2 boxes, 4 thumbnails, Follow the faces).
 * Right rail: Format / Banner / Captions / tiles / live phone preview, plus optional rightFooter card.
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
  onChangeBannerEnabled,
  rightFooter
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
  const [extractedThumbs, setExtractedThumbs] = useState<Record<number, string>>({});

  const isStacked = framingTemplate.layout === "stacked";
  const effectiveActiveCam: CameraRegionId = isStacked ? activeCam : "cam1";
  const cam1 = getCameraRegion(framingTemplate, "cam1")!;
  const cam2 = getCameraRegion(framingTemplate, "cam2");

  // Load authorized uploaded-source preview media as a Blob URL so JWT headers apply.
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setPreviewVideoUrl(null);
    setExtractedThumbs({});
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
        // Fallback thumbnail renders cleanly if stream unavailable.
      }
    })();

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [source?.id, source?.kind, source?.status]);

  // Decode 4 real JPEG frame thumbnails offscreen when an uploaded video is available.
  useEffect(() => {
    if (!previewVideoUrl) return;
    let cancelled = false;
    const probe = document.createElement("video");
    probe.muted = true;
    probe.playsInline = true;
    probe.preload = "auto";
    probe.src = previewVideoUrl;

    const captureFrames = async () => {
      await new Promise<void>((resolve) => {
        probe.addEventListener("loadedmetadata", () => resolve(), { once: true });
        probe.addEventListener("error", () => resolve(), { once: true });
      });
      if (cancelled || !probe.videoWidth || !Number.isFinite(probe.duration) || probe.duration <= 0) {
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = 240;
      canvas.height = 135;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const next: Record<number, string> = {};
      for (const fraction of SEEK_FRACTIONS) {
        if (cancelled) return;
        const target = Math.max(0, Math.min(probe.duration - 0.1, probe.duration * fraction));
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, 1200);
          probe.addEventListener(
            "seeked",
            () => {
              window.clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
          try {
            probe.currentTime = target;
          } catch {
            window.clearTimeout(timer);
            resolve();
          }
        });
        if (cancelled) return;
        try {
          ctx.drawImage(probe, 0, 0, canvas.width, canvas.height);
          next[fraction] = canvas.toDataURL("image/jpeg", 0.72);
        } catch {
          // Ignore undecodable frames.
        }
      }
      if (!cancelled && Object.keys(next).length > 0) {
        setExtractedThumbs(next);
      }
    };

    void captureFrames();
    return () => {
      cancelled = true;
      probe.removeAttribute("src");
      probe.load();
    };
  }, [previewVideoUrl]);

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
    mode: "move" | ResizeHandle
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

    const slotAspect = cameraSlotAspectRatio(aspectRatio, framingTemplate.layout);
    const normAspect = slotAspect / Math.max(0.1, sourceAspect);
    updateRegion(
      drag.cameraId,
      resizeRegionFromHandle(drag.origin, drag.mode, dx, dy, normAspect)
    );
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
        updateRegion(cameraId, resizeRegionFromHandle(region, "se", step, step, normAspect));
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault();
        updateRegion(cameraId, resizeRegionFromHandle(region, "se", -step, -step, normAspect));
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
        // Ignore seek before metadata loaded.
      }
    }
  };

  const previewMedia = previewVideoUrl ? videoRef.current : fallbackImgRef.current;
  const drawRevision = `${mediaVersion}-${seekSec}-${aspectRatio}-${framingTemplate.layout}-${cam1.x}-${cam1.y}-${cam1.width}-${cam1.height}-${cam2?.x ?? 0}-${cam2?.y ?? 0}-${cam2?.width ?? 0}-${cam2?.height ?? 0}`;
  const bannerLines = isStacked && bannerEnabled ? truncateBannerToTwoLines(bannerSampleText) : [];
  const usesFixedPalette = hasFixedCaptionPalette(captionStyle);
  const maxSeekSec = Math.max(0, videoDuration || source?.durationSec || 287);
  const fallbackPoster = source?.thumbnailUrl || fallbackStudioPoster;

  return (
    <div className="sv-framing-studio">
      {/* Left column: Frame it */}
      <HardwareChassis as="section" className="sv-framing-card" aria-label="Frame it">
        <div className="sv-framing-card-head">
          <h2 className="sv-framing-title">Frame it</h2>
          <p className="sv-framing-copy">
            {isStacked
              ? "Drag the orange box (Cam 2) over what goes on top and the blue box (Cam 1) over what goes below. Pull any edge or corner to resize; each box keeps its shape."
              : "Drag the blue box (Cam 1) over your subject. Pull any edge or corner to resize; the box keeps its shape."}
          </p>
        </div>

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
              src={fallbackPoster}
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

        <div className="sv-framing-thumbs-block">
          <div className="sv-framing-seek-thumbs" role="group" aria-label="Source frame seek points">
            {SEEK_FRACTIONS.map((fraction, idx) => {
              const targetSec = Math.round(maxSeekSec * fraction);
              const isSelected =
                idx === 1 && seekSec === 0
                  ? true
                  : Math.abs(seekSec - targetSec) <= Math.max(1, Math.round(maxSeekSec * 0.06));
              const thumbSrc = extractedThumbs[fraction] ?? fallbackPoster;
              return (
                <button
                  key={fraction}
                  type="button"
                  className="sv-framing-seek-thumb"
                  aria-pressed={isSelected}
                  aria-label={`Jump to frame at ${formatDuration(targetSec)}`}
                  data-testid={`framing-seek-${Math.round(fraction * 100)}`}
                  onClick={() => handleSeek(targetSec)}
                >
                  <img
                    src={thumbSrc}
                    alt=""
                    style={
                      extractedThumbs[fraction]
                        ? undefined
                        : { objectPosition: `${25 + idx * 18}% 50%` }
                    }
                  />
                  <span className="sv-framing-thumb-time">{formatDuration(targetSec)}</span>
                </button>
              );
            })}
          </div>
          <p className="sv-framing-helper-note">Draw on the frame you like best</p>
        </div>

        <div className="sv-framing-toggle-row sv-framing-face-row">
          <div className="sv-framing-toggle-copy">
            <span className="sv-framing-toggle-title">Follow the faces</span>
            <span className="sv-framing-toggle-desc">
              When the video cuts or a cam moves, a box drawn around a face moves with it. Gameplay boxes stay put.
            </span>
          </div>
          <OrangeSwitch
            id="framing-tracking-input"
            ariaLabel="Follow the faces"
            checked={framingTemplate.tracking === "face"}
            testId="framing-tracking-toggle"
            onChange={(checked) =>
              onChangeFraming({
                ...framingTemplate,
                tracking: checked ? "face" : "off"
              })
            }
          />
        </div>
      </HardwareChassis>

      {/* Right column: Setup card + optional How many shorts card */}
      <div className="sv-framing-right-rail">
        <HardwareChassis
          as="section"
          className="sv-framing-card sv-framing-setup-stack"
          data-testid="configure-section-look"
          aria-label="Format, banner, captions, and preview"
        >
          <div>
            <h2 className="sv-framing-section-label">Format</h2>
            <div className="sv-framing-format-grid" role="group" aria-label="Camera layout format">
              <button
                type="button"
                className="sv-framing-format-card"
                aria-pressed={!isStacked}
                data-testid="framing-layout-single-btn"
                onClick={() => handleSetLayout("single")}
              >
                <svg width="24" height="28" viewBox="0 0 24 28" fill="none" aria-hidden="true">
                  <rect
                    x="3"
                    y="2"
                    width="18"
                    height="24"
                    rx="4"
                    fill="rgba(78,161,255,0.22)"
                    stroke="#4ea1ff"
                    strokeWidth="2"
                  />
                </svg>
                <span className="sv-framing-format-name">One cam</span>
                <span className="sv-framing-format-sub">Cam 1 + captions</span>
              </button>

              <button
                type="button"
                className="sv-framing-format-card"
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
                    stroke="#ff6b2b"
                    strokeWidth="2"
                  />
                  <rect x="5" y="4" width="14" height="9" rx="2" fill="#ff6b2b" fillOpacity="0.55" />
                  <rect x="5" y="15" width="14" height="9" rx="2" fill="#4ea1ff" fillOpacity="0.55" />
                </svg>
                <span className="sv-framing-format-name">Two cams</span>
                <span className="sv-framing-format-sub">Cam 2 on top, Cam 1 below</span>
              </button>
            </div>
          </div>

          <div className="sv-framing-toggle-row">
            <div className="sv-framing-toggle-copy">
              <span className="sv-framing-toggle-title">Banner</span>
              <span className="sv-framing-toggle-desc">
                {isStacked
                  ? "A headline card on the seam between the cams"
                  : "Available in Two cams mode"}
              </span>
            </div>
            <OrangeSwitch
              id="framing-banner-input"
              ariaLabel="Banner"
              checked={isStacked && bannerEnabled}
              disabled={!isStacked}
              testId="framing-banner-toggle"
              onChange={onChangeBannerEnabled}
            />
          </div>

          <div className="sv-stack-sm">
            <div className="sv-framing-toggle-row">
              <div className="sv-framing-toggle-copy">
                <span className="sv-framing-toggle-title">Captions</span>
                <span className="sv-framing-toggle-desc">
                  {captionEnabled
                    ? "Words pop up as they are said"
                    : "No burned-in captions on export"}
                </span>
              </div>
              <OrangeSwitch
                id="framing-caption-input"
                ariaLabel="Captions"
                checked={captionEnabled}
                testId="framing-caption-toggle"
                onChange={onChangeCaptionEnabled}
              />
            </div>

            <div
              className="sv-framing-caption-grid"
              role="group"
              aria-label="Visual caption styles"
            >
              {CAPTION_STYLES.map((style) => (
                <button
                  key={style.id}
                  type="button"
                  className="sv-framing-caption-tile"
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
                </button>
              ))}
            </div>
          </div>

          <div className="sv-framing-phone-wrap" data-testid="configure-look-preview">
            <div className="sv-framing-phone-bezel">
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
                      <SlotCanvas
                        key={`top-${drawRevision}`}
                        media={previewMedia}
                        region={cam2}
                        slotLabel="Cam 2"
                      />
                    </div>
                    <div className="sv-framing-slot" data-testid="preview-slot-bottom">
                      <SlotCanvas
                        key={`bot-${drawRevision}`}
                        media={previewMedia}
                        region={cam1}
                        slotLabel="Cam 1"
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
        </HardwareChassis>

        {rightFooter}
      </div>
    </div>
  );
}
