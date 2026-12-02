import type { CaptionCue, CaptionTimeline } from "../../caption/types.ts";
import { NOOP_TELEMETRY_SCOPE } from "../../telemetry/collector.ts";
import type { TelemetryScope } from "../../telemetry/types.ts";
import type { ClipSegmenter } from "../ports.ts";
import { createClipId, type ClipOptions, type ClipProposal } from "../types.ts";

interface ThoughtUnit {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly endsWithPunctuation: boolean;
}

const DEFAULT_PAUSE_THRESHOLD_MS = 400;
const SENTENCE_END_REGEX = /[.!?]["')\]]*$/;

function groupIntoThoughtUnits(
  cues: readonly CaptionCue[],
  pauseThresholdMs: number,
): ThoughtUnit[] {
  if (cues.length === 0) return [];

  const units: ThoughtUnit[] = [];
  let currentStart = cues[0]!.startMs;
  let currentEnd = cues[0]!.endMs;
  let parts: string[] = [cues[0]!.text];

  for (let i = 1; i < cues.length; i++) {
    const prev = cues[i - 1]!;
    const curr = cues[i]!;
    const gapMs = curr.startMs - prev.endMs;
    const prevEndedSentence = SENTENCE_END_REGEX.test(prev.text.trim());

    if (prevEndedSentence || gapMs >= pauseThresholdMs) {
      const text = parts.join(" ").trim();
      units.push({
        startMs: currentStart,
        endMs: currentEnd,
        text,
        endsWithPunctuation: SENTENCE_END_REGEX.test(text),
      });
      currentStart = curr.startMs;
      currentEnd = curr.endMs;
      parts = [curr.text];
    } else {
      currentEnd = Math.max(currentEnd, curr.endMs);
      parts.push(curr.text);
    }
  }

  const finalText = parts.join(" ").trim();
  units.push({
    startMs: currentStart,
    endMs: currentEnd,
    text: finalText,
    endsWithPunctuation: SENTENCE_END_REGEX.test(finalText),
  });

  return units;
}

function scoreSpan(
  startUnit: ThoughtUnit,
  endUnit: ThoughtUnit,
  durationMs: number,
  targetDurationMs: number,
  wordCount: number,
): number {
  const durationDiff = Math.abs(durationMs - targetDurationMs);
  const durationScore = Math.max(0, 1 - durationDiff / Math.max(targetDurationMs, 1));
  const punctuationBonus = endUnit.endsWithPunctuation ? 0.2 : 0;
  const densityScore = Math.min(0.2, (wordCount / Math.max(durationMs / 1000, 1)) * 0.06);
  const hookBonus = startUnit.text.includes("?") ? 0.1 : 0;
  return Number((durationScore * 0.6 + punctuationBonus + densityScore + hookBonus).toFixed(4));
}

export class PauseSemanticSegmenter implements ClipSegmenter {
  private readonly pauseThresholdMs: number;

  constructor(pauseThresholdMs = DEFAULT_PAUSE_THRESHOLD_MS) {
    this.pauseThresholdMs = pauseThresholdMs;
  }

  async propose(
    timeline: CaptionTimeline,
    opts: ClipOptions,
    telemetry?: TelemetryScope,
  ): Promise<ClipProposal[]> {
    const scope = telemetry ?? NOOP_TELEMETRY_SCOPE;
    const units = scope.measureSync(
      "clip.segment",
      "pause.groupThoughtUnits",
      () => groupIntoThoughtUnits(timeline.cues, this.pauseThresholdMs),
      { cueCount: timeline.cues.length },
    );
    if (units.length === 0) return [];

    const targetDurationMs = Math.round((opts.minDurationMs + opts.maxDurationMs) / 2);
    const candidates = scope.measureSync(
      "clip.segment",
      "pause.scoreSpans",
      () => {
        const spans: Array<{
          startMs: number;
          endMs: number;
          score: number;
          reason: string;
        }> = [];

        for (let i = 0; i < units.length; i++) {
          const startUnit = units[i]!;
          let wordCount = 0;

          for (let j = i; j < units.length; j++) {
            const endUnit = units[j]!;
            wordCount += endUnit.text.split(/\s+/).filter(Boolean).length;
            const durationMs = endUnit.endMs - startUnit.startMs;

            if (durationMs < opts.minDurationMs) continue;
            if (durationMs > opts.maxDurationMs) break;

            spans.push({
              startMs: startUnit.startMs,
              endMs: endUnit.endMs,
              score: scoreSpan(startUnit, endUnit, durationMs, targetDurationMs, wordCount),
              reason: `Thought span (${j - i + 1} units, ${wordCount} words)`,
            });
          }
        }

        return spans;
      },
      { unitCount: units.length },
    );

    // Greedy non-overlapping selection by highest score, then sort chronologically.
    const selected = scope.measureSync(
      "clip.segment",
      "pause.selectNonOverlapping",
      () => {
        candidates.sort((a, b) => b.score - a.score);
        const chosenSpans: typeof candidates = [];

        for (const candidate of candidates) {
          if (chosenSpans.length >= opts.maxClips) break;
          const overlaps = chosenSpans.some(
            (chosen) => candidate.startMs < chosen.endMs && candidate.endMs > chosen.startMs,
          );
          if (!overlaps) {
            chosenSpans.push(candidate);
          }
        }

        chosenSpans.sort((a, b) => a.startMs - b.startMs);
        return chosenSpans;
      },
      { candidateCount: candidates.length, maxClips: opts.maxClips },
    );

    return selected.map((item, idx) => ({
      id: createClipId(timeline.videoId, idx),
      startMs: item.startMs,
      endMs: item.endMs,
      score: item.score,
      reason: item.reason,
    }));
  }
}
