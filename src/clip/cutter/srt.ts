import type { CaptionCue } from "../../caption/types.ts";

function formatTimestamp(ms: number, decimalSeparator: "," | "."): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const minutes = Math.floor((clamped % 3_600_000) / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1_000);
  const millis = clamped % 1_000;

  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${decimalSeparator}${String(millis).padStart(3, "0")}`;
}

/**
 * Slices cues overlapping [clipStartMs, clipEndMs], shifts timestamps into clip-relative
 * [0, clipDurationMs], and clamps start times so emitted cues never overlap.
 */
export function sliceClipCues(
  cues: readonly CaptionCue[],
  clipStartMs: number,
  clipEndMs: number,
): CaptionCue[] {
  const clipDurationMs = Math.max(0, clipEndMs - clipStartMs);
  if (clipDurationMs === 0 || cues.length === 0) {
    return [];
  }

  const ordered = [...cues].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const sliced: CaptionCue[] = [];
  let prevEndMs = 0;

  for (const cue of ordered) {
    if (cue.endMs <= clipStartMs || cue.startMs >= clipEndMs) {
      continue;
    }

    const shiftedStartMs = Math.max(0, Math.round(cue.startMs - clipStartMs));
    const relStartMs = Math.max(shiftedStartMs, prevEndMs);
    const relEndMs = Math.min(Math.round(clipDurationMs), Math.round(cue.endMs - clipStartMs));
    if (relEndMs <= relStartMs) {
      continue;
    }

    sliced.push({
      text: cue.text,
      startMs: relStartMs,
      endMs: relEndMs,
    });
    prevEndMs = relEndMs;
  }

  return sliced;
}

/**
 * Slices cues overlapping [clipStartMs, clipEndMs], shifts timestamps to clip-relative [0, durationMs],
 * and formats as SRT.
 */
export function buildClipSrt(
  cues: readonly CaptionCue[],
  clipStartMs: number,
  clipEndMs: number,
): string {
  const sliced = sliceClipCues(cues, clipStartMs, clipEndMs);
  const lines: string[] = [];

  for (let i = 0; i < sliced.length; i++) {
    const cue = sliced[i]!;
    lines.push(String(i + 1));
    lines.push(`${formatTimestamp(cue.startMs, ",")} --> ${formatTimestamp(cue.endMs, ",")}`);
    lines.push(cue.text);
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Slices cues overlapping [clipStartMs, clipEndMs], shifts timestamps to clip-relative [0, durationMs],
 * and formats as WebVTT for HTML5 <track kind="subtitles">.
 */
export function buildClipVtt(
  cues: readonly CaptionCue[],
  clipStartMs: number,
  clipEndMs: number,
): string {
  const sliced = sliceClipCues(cues, clipStartMs, clipEndMs);
  if (sliced.length === 0) {
    return "WEBVTT\n\n";
  }

  const blocks = sliced.map(
    (cue) => `${formatTimestamp(cue.startMs, ".")} --> ${formatTimestamp(cue.endMs, ".")}\n${cue.text}`,
  );
  return `WEBVTT\n\n${blocks.join("\n\n")}\n`;
}
