import type { CaptionTimeline } from "./caption/types.ts";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function extractTranscriptForSpan(
  timeline: CaptionTimeline,
  startMs: number,
  endMs: number,
): string {
  return timeline.cues
    .filter((cue) => cue.endMs > startMs && cue.startMs < endMs)
    .map((cue) => cue.text)
    .join(" ")
    .trim();
}
