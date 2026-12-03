import type { CaptionCue, CaptionTimeline } from "./caption/types.ts";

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

export function distributeSpanByWeight(
  segments: readonly string[],
  startMs: number,
  endMs: number,
): CaptionCue[] {
  const cueStart = Math.round(startMs);
  const cueEnd = Math.round(endMs);
  const duration = cueEnd - cueStart;
  if (segments.length === 0 || duration <= 0) {
    return [];
  }
  if (segments.length === 1) {
    return [{ text: segments[0]!, startMs: cueStart, endMs: cueEnd }];
  }

  const weights = segments.map((segment) => Math.max(1, segment.length));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const distributed: CaptionCue[] = [];
  let cursor = cueStart;
  let accWeight = 0;

  for (let i = 0; i < segments.length; i++) {
    accWeight += weights[i]!;
    const segStart = cursor;
    let segEnd: number;

    if (i === segments.length - 1) {
      segEnd = cueEnd;
    } else {
      const idealEnd = cueStart + Math.round((duration * accWeight) / totalWeight);
      if (duration >= segments.length) {
        const remaining = segments.length - 1 - i;
        segEnd = Math.min(cueEnd - remaining, Math.max(segStart + 1, idealEnd));
      } else {
        segEnd = Math.min(cueEnd, Math.max(segStart, idealEnd));
      }
    }

    if (segEnd > segStart) {
      distributed.push({ text: segments[i]!, startMs: segStart, endMs: segEnd });
    }
    cursor = segEnd;
  }

  return distributed;
}
