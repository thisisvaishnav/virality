import type { CaptionCue } from "../../caption/types.ts";

function formatSrtTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const minutes = Math.floor((clamped % 3_600_000) / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1_000);
  const millis = clamped % 1_000;

  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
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
  const clipDurationMs = Math.max(0, clipEndMs - clipStartMs);
  const lines: string[] = [];
  let index = 1;

  for (const cue of cues) {
    if (cue.endMs <= clipStartMs || cue.startMs >= clipEndMs) {
      continue;
    }

    const relStartMs = Math.max(0, cue.startMs - clipStartMs);
    const relEndMs = Math.min(clipDurationMs, cue.endMs - clipStartMs);
    if (relEndMs <= relStartMs) continue;

    lines.push(String(index++));
    lines.push(`${formatSrtTimestamp(relStartMs)} --> ${formatSrtTimestamp(relEndMs)}`);
    lines.push(cue.text);
    lines.push("");
  }

  return lines.join("\n");
}
