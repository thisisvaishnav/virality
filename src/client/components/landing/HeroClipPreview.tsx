import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from "react";
import heroPodcastImg from "../../assets/hero-podcast.jpg";
import {
  DitheredCanvas,
  GlassSheen,
  HardwareChassis,
  Icon,
  RecessedWell,
  SegmentedTabs,
  SkeuoBadge,
  StatusLed,
  Typography,
  studioAccentGradient
} from "../ui/index.js";
import { prefersReducedMotion, queryReducedMotionMedia } from "../ui/pixelSweep.js";
import {
  CAPTION_STYLE_OPTIONS,
  CROP_MAX_X_PCT,
  CROP_MIN_X_PCT,
  CROP_WIDTH_PCT,
  PREVIEW_CLIP_PRESETS,
  TIMELINE_RANGE_END_SEC,
  TIMELINE_RANGE_SPAN_SEC,
  TIMELINE_RANGE_START_SEC,
  clamp,
  clampCropXPct,
  createDefaultClipEdit,
  createInitialClipEdits,
  formatTimecode,
  isClipModified,
  moveClipWindow,
  timelinePctToSec,
  timelineSecToPct,
  trimClipEnd,
  trimClipStart,
  type ClipEditState
} from "./heroClipPreviewModel.js";

const FILMSTRIP_POSITIONS = [
  "14% 48%",
  "24% 46%",
  "34% 44%",
  "44% 46%",
  "54% 45%",
  "64% 44%",
  "74% 46%",
  "84% 48%"
] as const;

type DragMode =
  | { kind: "crop"; startClientX: number; initialCropX: number }
  | { kind: "move-window"; startClientX: number; initialStartSec: number; initialEndSec: number }
  | { kind: "trim-start"; startClientX: number; initialStartSec: number; initialEndSec: number }
  | { kind: "trim-end"; startClientX: number; initialStartSec: number; initialEndSec: number };

function PauseGlyph({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <rect x="3" y="2.5" width="3.5" height="11" rx="0.75" />
      <rect x="9.5" y="2.5" width="3.5" height="11" rx="0.75" />
    </svg>
  );
}

/**
 * Interactive front-page showcase of Virality's clip editor monitor:
 * draggable 9:16 crop frame, draggable/trimmable moment range, selectable
 * candidate clips, caption style switcher, and live playback scrubbing.
 */
export function HeroClipPreview() {
  const [selectedClipId, setSelectedClipId] = useState<string>(PREVIEW_CLIP_PRESETS[0]!.id);
  const [clipEdits, setClipEdits] = useState<Record<string, ClipEditState>>(createInitialClipEdits);
  const [playheadSec, setPlayheadSec] = useState<number>(PREVIEW_CLIP_PRESETS[0]!.startSec + 4);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [showGuides, setShowGuides] = useState<boolean>(true);
  const [isDraggingCrop, setIsDraggingCrop] = useState<boolean>(false);
  const [isDraggingTimeline, setIsDraggingTimeline] = useState<boolean>(false);
  const [reducedMotion, setReducedMotion] = useState<boolean>(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragMode | null>(null);

  const activePreset =
    PREVIEW_CLIP_PRESETS.find((preset) => preset.id === selectedClipId) ?? PREVIEW_CLIP_PRESETS[0]!;
  const activeEdit = clipEdits[activePreset.id] ?? createDefaultClipEdit(activePreset);

  const clipDurationSec = Math.max(1, activeEdit.endSec - activeEdit.startSec);
  const clampedPlayheadSec = clamp(playheadSec, activeEdit.startSec, activeEdit.endSec);
  const elapsedClipSec = clampedPlayheadSec - activeEdit.startSec;
  const clipProgress = clamp(elapsedClipSec / clipDurationSec, 0, 1);
  const modified = isClipModified(activePreset, activeEdit);

  useEffect(() => {
    setReducedMotion(prefersReducedMotion());
    const media = queryReducedMotionMedia();
    if (!media || typeof media.addEventListener !== "function") {
      return;
    }
    const handleChange = () => setReducedMotion(media.matches);
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, []);

  useEffect(() => {
    if (!isPlaying) {
      return;
    }
    const stepMs = reducedMotion ? 500 : 120;
    const stepSec = stepMs / 1000;
    const timer = window.setInterval(() => {
      setPlayheadSec((prev) => {
        const next = prev + stepSec;
        if (next >= activeEdit.endSec) {
          return activeEdit.startSec;
        }
        return next;
      });
    }, stepMs);
    return () => window.clearInterval(timer);
  }, [isPlaying, reducedMotion, activeEdit.startSec, activeEdit.endSec]);

  const updateActiveEdit = (updater: (prev: ClipEditState) => ClipEditState) => {
    setClipEdits((prev) => {
      const current = prev[activePreset.id] ?? activeEdit;
      return {
        ...prev,
        [activePreset.id]: updater(current)
      };
    });
  };

  const handleSelectClip = (clipId: string) => {
    const targetPreset = PREVIEW_CLIP_PRESETS.find((preset) => preset.id === clipId);
    if (!targetPreset) {
      return;
    }
    const targetEdit = clipEdits[targetPreset.id] ?? createDefaultClipEdit(targetPreset);
    setSelectedClipId(targetPreset.id);
    setPlayheadSec(targetEdit.startSec + Math.min(4, Math.floor((targetEdit.endSec - targetEdit.startSec) / 3)));
  };

  const handleResetActiveClip = () => {
    setIsPlaying(false);
    updateActiveEdit(() => createDefaultClipEdit(activePreset));
    setPlayheadSec(activePreset.startSec + 4);
  };

  // --- Crop Frame Dragging ---
  const handleCropPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      kind: "crop",
      startClientX: event.clientX,
      initialCropX: activeEdit.cropXPct
    };
    setIsDraggingCrop(true);
  };

  const handleCropPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const viewport = viewportRef.current;
    if (!drag || drag.kind !== "crop" || !viewport) {
      return;
    }
    const rect = viewport.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }
    const deltaPct = ((event.clientX - drag.startClientX) / rect.width) * 100;
    const nextCropX = clampCropXPct(drag.initialCropX + deltaPct);
    updateActiveEdit((prev) => ({ ...prev, cropXPct: nextCropX }));
  };

  const handleCropPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.kind === "crop") {
      dragRef.current = null;
      setIsDraggingCrop(false);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  const handleCropKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 6 : 2;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      updateActiveEdit((prev) => ({ ...prev, cropXPct: clampCropXPct(prev.cropXPct - step) }));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      updateActiveEdit((prev) => ({ ...prev, cropXPct: clampCropXPct(prev.cropXPct + step) }));
    } else if (event.key === "Home") {
      event.preventDefault();
      updateActiveEdit((prev) => ({ ...prev, cropXPct: CROP_MIN_X_PCT }));
    } else if (event.key === "End") {
      event.preventDefault();
      updateActiveEdit((prev) => ({ ...prev, cropXPct: CROP_MAX_X_PCT }));
    }
  };

  // --- Timeline Selection Dragging & Trimming ---
  const startTimelineDrag = (
    event: ReactPointerEvent<HTMLElement>,
    kind: "move-window" | "trim-start" | "trim-end"
  ) => {
    if (event.button !== 0 && event.pointerType === "mouse") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      kind,
      startClientX: event.clientX,
      initialStartSec: activeEdit.startSec,
      initialEndSec: activeEdit.endSec
    };
    setIsDraggingTimeline(true);
  };

  const handleTimelinePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    const timeline = timelineRef.current;
    if (!drag || drag.kind === "crop" || !timeline) {
      return;
    }
    const rect = timeline.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }
    const deltaSec = ((event.clientX - drag.startClientX) / rect.width) * TIMELINE_RANGE_SPAN_SEC;

    if (drag.kind === "move-window") {
      const moved = moveClipWindow(drag.initialStartSec, drag.initialEndSec, deltaSec);
      updateActiveEdit((prev) => ({
        ...prev,
        startSec: moved.startSec,
        endSec: moved.endSec
      }));
      setPlayheadSec((prev) => clamp(prev, moved.startSec, moved.endSec));
    } else if (drag.kind === "trim-start") {
      const nextStart = trimClipStart(drag.initialEndSec, drag.initialStartSec + deltaSec);
      updateActiveEdit((prev) => ({ ...prev, startSec: nextStart }));
      setPlayheadSec((prev) => clamp(prev, nextStart, drag.initialEndSec));
    } else if (drag.kind === "trim-end") {
      const nextEnd = trimClipEnd(drag.initialStartSec, drag.initialEndSec + deltaSec);
      updateActiveEdit((prev) => ({ ...prev, endSec: nextEnd }));
      setPlayheadSec((prev) => clamp(prev, drag.initialStartSec, nextEnd));
    }
  };

  const handleTimelinePointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    if (dragRef.current && dragRef.current.kind !== "crop") {
      dragRef.current = null;
      setIsDraggingTimeline(false);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  const handleTimelineKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 5 : 2;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const delta = event.key === "ArrowRight" ? step : -step;
      const moved = moveClipWindow(activeEdit.startSec, activeEdit.endSec, delta);
      updateActiveEdit((prev) => ({
        ...prev,
        startSec: moved.startSec,
        endSec: moved.endSec
      }));
      setPlayheadSec((prev) => clamp(prev, moved.startSec, moved.endSec));
    }
  };

  const handleTimelineTrackClick = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (isDraggingTimeline) {
      return;
    }
    const timeline = timelineRef.current;
    if (!timeline) {
      return;
    }
    const rect = timeline.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }
    const clickPct = ((event.clientX - rect.left) / rect.width) * 100;
    const targetSec = Math.round(timelinePctToSec(clickPct));
    if (targetSec >= activeEdit.startSec && targetSec <= activeEdit.endSec) {
      setPlayheadSec(targetSec);
      return;
    }
    // Clicked outside current selection: shift selection window to center near click
    const halfDur = Math.floor(clipDurationSec / 2);
    const delta = targetSec - halfDur - activeEdit.startSec;
    const moved = moveClipWindow(activeEdit.startSec, activeEdit.endSec, delta);
    updateActiveEdit((prev) => ({
      ...prev,
      startSec: moved.startSec,
      endSec: moved.endSec
    }));
    setPlayheadSec(clamp(targetSec, moved.startSec, moved.endSec));
  };

  const selectionLeftPct = timelineSecToPct(activeEdit.startSec);
  const selectionWidthPct = Math.max(
    4,
    timelineSecToPct(activeEdit.endSec) - selectionLeftPct
  );
  const playheadPct = timelineSecToPct(clampedPlayheadSec);
  const activeCaptionLine = clipProgress >= 0.45 ? 1 : 0;

  return (
    <div className="sv-hero-preview" data-testid="hero-studio-preview">
      <HardwareChassis showScrews screwSize="sm" className="sv-hero-monitor">
        <DitheredCanvas
          id="studio-pixel-accent"
          pixelSize={5}
          gap={1}
          gradient={studioAccentGradient}
          revealTrigger="immediate"
          className="sv-studio-pixel-accent"
        />

        {/* Studio Top Bar */}
        <div className="sv-monitor-topbar">
          <div className="sv-monitor-topbar-left">
            <StatusLed size={10} tone="lime" pulse={isPlaying && !reducedMotion} />
            <Typography
              variant="label-md"
              tone="default"
              style={{ letterSpacing: "0.05em" }}
            >
              CLIP PREVIEW
            </Typography>
            <span className="sv-monitor-tc-pill sv-tabular" data-testid="clip-preview-playhead-tc">
              {formatTimecode(clampedPlayheadSec)}
            </span>
          </div>

          <div className="sv-monitor-topbar-right">
            {modified ? (
              <button
                type="button"
                className="sv-monitor-reset-btn"
                onClick={handleResetActiveClip}
                data-testid="clip-preview-reset"
              >
                Reset
              </button>
            ) : null}
            <SkeuoBadge
              variant="well"
              rounded="sm"
              style={{
                padding: "2px 8px",
                borderColor: "rgba(48, 48, 48, 0.8)"
              }}
            >
              <Typography variant="label-sm" tone="muted" tabularNums>
                1080×1920
              </Typography>
            </SkeuoBadge>
          </div>
        </div>

        {/* Interactive 16:9 Source Viewport with Draggable 9:16 Crop Frame */}
        <RecessedWell className="sv-monitor-viewport-well">
          <div ref={viewportRef} className="sv-monitor-viewport-inner">
            <img
              src={heroPodcastImg}
              alt="Five creators recording a podcast inside the Virality 9:16 portrait crop editor"
              draggable={false}
              className="sv-monitor-source-img"
              style={{
                objectPosition: activePreset.imageObjectPosition,
                transform:
                  isPlaying && !reducedMotion
                    ? `scale(${(1 + clipProgress * 0.04).toFixed(3)})`
                    : "scale(1)"
              }}
            />
            <GlassSheen />

            <HardwareChassis className="sv-monitor-badge-tl">
              <Typography variant="label-sm" tone="default" tabularNums>
                Source · 16:9
              </Typography>
            </HardwareChassis>

            <HardwareChassis className="sv-monitor-badge-bl">
              <span data-testid="clip-preview-crop-readout">
                <Typography variant="label-sm" tone="lime" tabularNums>
                  9:16 crop · X {Math.round(activeEdit.cropXPct)}%
                </Typography>
              </span>
            </HardwareChassis>

            <div
              role="slider"
              tabIndex={0}
              aria-label="9:16 crop frame horizontal position"
              aria-valuemin={CROP_MIN_X_PCT}
              aria-valuemax={Math.round(CROP_MAX_X_PCT)}
              aria-valuenow={Math.round(activeEdit.cropXPct)}
              aria-valuetext={`X ${Math.round(activeEdit.cropXPct)}%`}
              data-testid="clip-preview-crop-frame"
              className={[
                "sv-crop-frame",
                isDraggingCrop ? "is-dragging" : "",
                showGuides ? "has-guides" : ""
              ]
                .filter(Boolean)
                .join(" ")}
              style={{
                left: `${activeEdit.cropXPct}%`,
                width: `${CROP_WIDTH_PCT}%`
              }}
              onPointerDown={handleCropPointerDown}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              onKeyDown={handleCropKeyDown}
            >
              {/* Top center tactile grip pill */}
              <span className="sv-crop-drag-pill" aria-hidden="true">
                9:16
              </span>

              {/* Rule-of-thirds / safe-zone guides */}
              {showGuides ? (
                <div className="sv-crop-guides" aria-hidden="true">
                  <span className="sv-crop-guide-v sv-crop-guide-v1" />
                  <span className="sv-crop-guide-v sv-crop-guide-v2" />
                  <span className="sv-crop-guide-h sv-crop-guide-h1" />
                  <span className="sv-crop-guide-h sv-crop-guide-h2" />
                  <span className="sv-crop-reticle" />
                </div>
              ) : null}

              {/* Corner crop handles */}
              <span aria-hidden="true" className="sv-crop-handle" style={{ top: -5, left: -5 }} />
              <span aria-hidden="true" className="sv-crop-handle" style={{ top: -5, right: -5 }} />
              <span aria-hidden="true" className="sv-crop-handle" style={{ bottom: -5, left: -5 }} />
              <span aria-hidden="true" className="sv-crop-handle" style={{ bottom: -5, right: -5 }} />

              {/* Live stylized caption overlay */}
              <div
                className={`sv-monitor-caption-stack sv-caption-style-${activeEdit.captionStyle}`}
                data-testid="clip-preview-captions"
              >
                {activeEdit.captionStyle === "lime" ? (
                  <>
                    <Typography
                      variant="label-lg"
                      tone="default"
                      className="sv-monitor-caption-top"
                      style={{ fontFamily: "var(--sv-font-headline)" }}
                    >
                      {activePreset.captions[0]}
                    </Typography>
                    <Typography
                      variant="label-lg"
                      tone="inverse"
                      className="skeuo-btn-lime sv-monitor-caption-bottom"
                      style={{ fontFamily: "var(--sv-font-headline)" }}
                    >
                      {activePreset.captions[1]}
                    </Typography>
                  </>
                ) : null}

                {activeEdit.captionStyle === "karaoke" ? (
                  <div className="sv-caption-karaoke-pill">
                    {activePreset.captions.map((line, index) => (
                      <span
                        key={line}
                        className={
                          index === activeCaptionLine
                            ? "sv-caption-karaoke-word is-active"
                            : "sv-caption-karaoke-word"
                        }
                      >
                        {line}
                      </span>
                    ))}
                  </div>
                ) : null}

                {activeEdit.captionStyle === "minimal" ? (
                  <div className="sv-caption-minimal-stack">
                    <span>{activePreset.captions[0]}</span>
                    <span>{activePreset.captions[1]}</span>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </RecessedWell>

        {/* Transport & Quick Editor Toolbar */}
        <RecessedWell className="sv-monitor-toolbar" data-testid="clip-preview-toolbar">
          <div className="sv-monitor-toolbar-group">
            <button
              type="button"
              className={`sv-monitor-icon-btn ${isPlaying ? "is-active" : ""}`}
              aria-label={isPlaying ? "Pause clip preview" : "Play clip preview"}
              aria-pressed={isPlaying}
              data-testid="clip-preview-play-toggle"
              onClick={() => setIsPlaying((prev) => !prev)}
            >
              {isPlaying ? <PauseGlyph size={13} /> : <Icon name="play_arrow" size={16} />}
            </button>

            <Typography variant="label-sm" tone="muted" tabularNums>
              {formatTimecode(elapsedClipSec)} / {formatTimecode(clipDurationSec)}
            </Typography>

            <button
              type="button"
              className={`sv-monitor-chip-btn ${showGuides ? "is-active" : ""}`}
              aria-label="Toggle 9:16 safe guides"
              aria-pressed={showGuides}
              data-testid="clip-preview-guides-toggle"
              onClick={() => setShowGuides((prev) => !prev)}
            >
              Guides
            </button>
          </div>

          <SegmentedTabs
            items={CAPTION_STYLE_OPTIONS.map((opt) => ({
              value: opt.value,
              label: opt.label,
              testId: `clip-preview-caption-${opt.value}`
            }))}
            value={activeEdit.captionStyle}
            onChange={(style) => updateActiveEdit((prev) => ({ ...prev, captionStyle: style }))}
            ariaLabel="Caption style preset"
            size="sm"
            className="sv-monitor-caption-tabs"
          />
        </RecessedWell>

        {/* Draggable Moment Timeline Strip */}
        <div className="sv-monitor-timeline-wrap">
          <div className="sv-row-between">
            <Typography
              variant="label-sm"
              tone="muted"
              style={{ letterSpacing: "0.05em" }}
            >
              SELECTED MOMENT
            </Typography>
            <SkeuoBadge
              variant="well"
              rounded="sm"
              style={{
                padding: "2px 8px",
                borderColor: "rgba(48, 48, 48, 0.8)"
              }}
            >
              <span data-testid="clip-preview-duration">
                <Typography variant="label-md" tone="lime" tabularNums>
                  {formatTimecode(clipDurationSec)}
                </Typography>
              </span>
            </SkeuoBadge>
          </div>

          <RecessedWell
            className="sv-timeline-strip-interactive"
            data-testid="clip-preview-timeline"
          >
            <div
              ref={timelineRef}
              className="sv-timeline-track-inner"
              onPointerDown={handleTimelineTrackClick}
            >
              <div className="sv-timeline-frames" aria-hidden="true">
                {FILMSTRIP_POSITIONS.map((pos, index) => (
                  <img
                    key={`frame-${index}`}
                    src={heroPodcastImg}
                    alt=""
                    draggable={false}
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit: "cover",
                      objectPosition: pos,
                      opacity: 0.42
                    }}
                  />
                ))}
              </div>

              {/* Inactive preset markers for quick jump */}
              {PREVIEW_CLIP_PRESETS.filter((preset) => preset.id !== activePreset.id).map((preset) => {
                const edit = clipEdits[preset.id] ?? preset;
                const leftPct = timelineSecToPct(edit.startSec);
                const widthPct = Math.max(4, timelineSecToPct(edit.endSec) - leftPct);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className="sv-timeline-ghost-marker"
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    aria-label={`Select ${preset.title}`}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => handleSelectClip(preset.id)}
                  />
                );
              })}

              {/* Active Draggable & Trimmable Selection Range */}
              <div
                role="slider"
                tabIndex={0}
                aria-label="Selected moment window on timeline"
                aria-valuemin={TIMELINE_RANGE_START_SEC}
                aria-valuemax={TIMELINE_RANGE_END_SEC}
                aria-valuenow={activeEdit.startSec}
                aria-valuetext={`${formatTimecode(activeEdit.startSec)} to ${formatTimecode(activeEdit.endSec)}`}
                data-testid="clip-preview-timeline-selection"
                className={[
                  "sv-timeline-selection-box",
                  isDraggingTimeline ? "is-dragging" : ""
                ]
                  .filter(Boolean)
                  .join(" ")}
                style={{
                  left: `${selectionLeftPct}%`,
                  width: `${selectionWidthPct}%`
                }}
                onPointerDown={(event) => startTimelineDrag(event, "move-window")}
                onPointerMove={handleTimelinePointerMove}
                onPointerUp={handleTimelinePointerUp}
                onPointerCancel={handleTimelinePointerUp}
                onKeyDown={handleTimelineKeyDown}
              >
                <span
                  role="presentation"
                  className="sv-timeline-trim-handle is-start"
                  data-testid="clip-preview-trim-start"
                  onPointerDown={(event) => startTimelineDrag(event, "trim-start")}
                  onPointerMove={handleTimelinePointerMove}
                  onPointerUp={handleTimelinePointerUp}
                  onPointerCancel={handleTimelinePointerUp}
                />
                <span
                  role="presentation"
                  className="sv-timeline-trim-handle is-end"
                  data-testid="clip-preview-trim-end"
                  onPointerDown={(event) => startTimelineDrag(event, "trim-end")}
                  onPointerMove={handleTimelinePointerMove}
                  onPointerUp={handleTimelinePointerUp}
                  onPointerCancel={handleTimelinePointerUp}
                />
              </div>

              {/* Playhead Needle */}
              <span
                aria-hidden="true"
                className="sv-timeline-playhead"
                style={{ left: `${playheadPct}%` }}
              />
            </div>
          </RecessedWell>

          <div className="sv-row-between">
            <Typography variant="label-sm" tone="muted" tabularNums>
              {formatTimecode(TIMELINE_RANGE_START_SEC)}
            </Typography>
            <span data-testid="clip-preview-time-range">
              <Typography variant="label-sm" tone="default" tabularNums>
                {formatTimecode(activeEdit.startSec)} — {formatTimecode(activeEdit.endSec)}
              </Typography>
            </span>
            <Typography variant="label-sm" tone="muted" tabularNums>
              {formatTimecode(TIMELINE_RANGE_END_SEC)}
            </Typography>
          </div>
        </div>

        {/* Selectable Detected Clips Strip */}
        <div
          className="sv-clip-selector-grid"
          role="group"
          aria-label="Select detected clip"
          data-testid="clip-preview-selector"
        >
          {PREVIEW_CLIP_PRESETS.map((preset) => {
            const edit = clipEdits[preset.id] ?? preset;
            const isSelected = preset.id === activePreset.id;
            const dur = Math.max(1, edit.endSec - edit.startSec);
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={isSelected}
                data-testid={`clip-preview-option-${preset.id}`}
                className={`sv-clip-option-btn ${isSelected ? "is-selected" : ""}`}
                onClick={() => handleSelectClip(preset.id)}
              >
                <div className="sv-clip-option-top">
                  <span className="sv-clip-option-label">{preset.label}</span>
                  <span className="sv-clip-option-score sv-tabular">
                    {preset.hookScore}
                  </span>
                </div>
                <span className="sv-clip-option-title">{preset.title}</span>
                <span className="sv-clip-option-dur sv-tabular">
                  {formatTimecode(dur)}
                </span>
              </button>
            );
          })}
        </div>

        {/* Studio Footer Metadata */}
        <div className="sv-monitor-footer">
          <div className="sv-monitor-footer-left">
            <span data-testid="clip-preview-active-title">
              <Typography variant="label-lg" tone="default">
                {activePreset.title}
              </Typography>
            </span>
            <span className="sv-monitor-hook-chip sv-tabular">
              Hook {activePreset.hookScore}
            </span>
          </div>
          <Typography variant="label-sm" tone="muted">
            Portrait clip · MP4
          </Typography>
        </div>
      </HardwareChassis>
    </div>
  );
}
