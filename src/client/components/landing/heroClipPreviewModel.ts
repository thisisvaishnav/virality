export type CaptionStylePreset = "minimal" | "lime" | "karaoke";

export const DEFAULT_CAPTION_STYLE: CaptionStylePreset = "minimal";

export interface PreviewClipPreset {
  id: string;
  label: string;
  title: string;
  hookScore: number;
  startSec: number;
  endSec: number;
  cropXPct: number;
  captions: readonly [string, string];
  imageObjectPosition: string;
}

export interface ClipEditState {
  startSec: number;
  endSec: number;
  cropXPct: number;
  captionStyle: CaptionStylePreset;
}

export const TIMELINE_RANGE_START_SEC = 90; // 01:30
export const TIMELINE_RANGE_END_SEC = 270; // 04:30
export const TIMELINE_RANGE_SPAN_SEC = TIMELINE_RANGE_END_SEC - TIMELINE_RANGE_START_SEC;

export const MIN_CLIP_DURATION_SEC = 10;
export const MAX_CLIP_DURATION_SEC = 60;

/**
 * Exact 9:16 portrait width percentage inside a 16:9 viewport: (9/16)/(16/9) = 31.64%.
 * Kept at 31.6% with 2% edge inset so corner handles stay unclipped inside the viewport well.
 */
export const CROP_WIDTH_PCT = 31.6;
export const CROP_MIN_X_PCT = 2;
export const CROP_MAX_X_PCT = 100 - CROP_WIDTH_PCT - 2; // 66.4%

export const PREVIEW_CLIP_PRESETS: readonly PreviewClipPreset[] = [
  {
    id: "chat-lit-up",
    label: "Clip 01",
    title: "The moment chat lit up",
    hookScore: 96,
    startSec: 194, // 03:14
    endSec: 222, // 03:42
    cropXPct: 57,
    captions: ["That's when", "chat lit up."],
    imageObjectPosition: "62% 45%"
  },
  {
    id: "unexpected-take",
    label: "Clip 02",
    title: "The take nobody expected",
    hookScore: 92,
    startSec: 112, // 01:52
    endSec: 134, // 02:14
    cropXPct: 35,
    captions: ["I did not", "see that coming."],
    imageObjectPosition: "46% 50%"
  },
  {
    id: "one-question",
    label: "Clip 03",
    title: "One question changed the room",
    hookScore: 89,
    startSec: 230, // 03:50
    endSec: 262, // 04:22
    cropXPct: 16,
    captions: ["Then she", "asked this."],
    imageObjectPosition: "28% 44%"
  }
] as const;

export const CAPTION_STYLE_OPTIONS: readonly {
  value: CaptionStylePreset;
  label: string;
}[] = [
  { value: "minimal", label: "Minimal" },
  { value: "lime", label: "Lime" },
  { value: "karaoke", label: "Karaoke" }
] as const;

export function createDefaultClipEdit(preset: PreviewClipPreset): ClipEditState {
  return {
    startSec: preset.startSec,
    endSec: preset.endSec,
    cropXPct: preset.cropXPct,
    captionStyle: DEFAULT_CAPTION_STYLE
  };
}

export function createInitialClipEdits(): Record<string, ClipEditState> {
  const edits: Record<string, ClipEditState> = {};
  for (const preset of PREVIEW_CLIP_PRESETS) {
    edits[preset.id] = createDefaultClipEdit(preset);
  }
  return edits;
}

export function formatTimecode(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampCropXPct(xPct: number): number {
  return Number(clamp(xPct, CROP_MIN_X_PCT, CROP_MAX_X_PCT).toFixed(1));
}

export function moveClipWindow(
  startSec: number,
  endSec: number,
  deltaSec: number
): { startSec: number; endSec: number } {
  const duration = clamp(endSec - startSec, MIN_CLIP_DURATION_SEC, MAX_CLIP_DURATION_SEC);
  const maxStart = TIMELINE_RANGE_END_SEC - duration;
  const nextStart = Math.round(clamp(startSec + deltaSec, TIMELINE_RANGE_START_SEC, maxStart));
  return {
    startSec: nextStart,
    endSec: nextStart + duration
  };
}

export function trimClipStart(endSec: number, nextStartSec: number): number {
  const minStart = Math.max(TIMELINE_RANGE_START_SEC, endSec - MAX_CLIP_DURATION_SEC);
  const maxStart = endSec - MIN_CLIP_DURATION_SEC;
  return Math.round(clamp(nextStartSec, minStart, maxStart));
}

export function trimClipEnd(startSec: number, nextEndSec: number): number {
  const minEnd = startSec + MIN_CLIP_DURATION_SEC;
  const maxEnd = Math.min(TIMELINE_RANGE_END_SEC, startSec + MAX_CLIP_DURATION_SEC);
  return Math.round(clamp(nextEndSec, minEnd, maxEnd));
}

export function timelineSecToPct(sec: number): number {
  return clamp(
    ((sec - TIMELINE_RANGE_START_SEC) / TIMELINE_RANGE_SPAN_SEC) * 100,
    0,
    100
  );
}

export function timelinePctToSec(pct: number): number {
  return TIMELINE_RANGE_START_SEC + (clamp(pct, 0, 100) / 100) * TIMELINE_RANGE_SPAN_SEC;
}

export function isClipModified(preset: PreviewClipPreset, edit: ClipEditState): boolean {
  return (
    edit.startSec !== preset.startSec ||
    edit.endSec !== preset.endSec ||
    Math.abs(edit.cropXPct - preset.cropXPct) >= 0.2 ||
    edit.captionStyle !== DEFAULT_CAPTION_STYLE
  );
}
