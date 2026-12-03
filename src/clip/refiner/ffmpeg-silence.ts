import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NOOP_TELEMETRY_SCOPE } from "../../telemetry/collector.ts";
import type { TelemetryScope } from "../../telemetry/types.ts";
import type { BoundaryRefiner } from "../ports.ts";
import type { ClipProposal, RefinedClip } from "../types.ts";

const execFileAsync = promisify(execFile);

export interface SilenceIntervalMs {
  readonly startMs: number;
  readonly endMs: number;
}

export type SilenceWindowDetector = (
  mediaPath: string,
  windowStartMs: number,
  windowEndMs: number,
) => Promise<SilenceIntervalMs[]>;

const DEFAULT_SEARCH_WINDOW_MS = 1_000;
const DEFAULT_PRE_ROLL_PAD_MS = 120;
const DEFAULT_POST_ROLL_PAD_MS = 150;
const DEFAULT_FADE_MS = 20;
const MIN_REFINED_SPAN_MS = 500;

export function parseSilenceDetectOutput(stderr: string, windowOffsetMs: number): SilenceIntervalMs[] {
  const intervals: SilenceIntervalMs[] = [];
  let pendingStartMs: number | null = null;

  for (const line of stderr.split(/\r?\n/)) {
    const startMatch = /silence_start:\s*([\d.]+)/.exec(line);
    if (startMatch) {
      pendingStartMs = windowOffsetMs + Math.round(Number.parseFloat(startMatch[1] ?? "0") * 1000);
      continue;
    }

    const endMatch = /silence_end:\s*([\d.]+)/.exec(line);
    if (endMatch && pendingStartMs !== null) {
      const endMs = windowOffsetMs + Math.round(Number.parseFloat(endMatch[1] ?? "0") * 1000);
      intervals.push({ startMs: pendingStartMs, endMs });
      pendingStartMs = null;
    }
  }

  return intervals;
}

async function defaultSilenceWindowDetector(
  mediaPath: string,
  windowStartMs: number,
  windowEndMs: number,
): Promise<SilenceIntervalMs[]> {
  const startSec = (windowStartMs / 1000).toFixed(3);
  const durationSec = Math.max(0.05, (windowEndMs - windowStartMs) / 1000).toFixed(3);

  try {
    const { stderr } = await execFileAsync("ffmpeg", [
      "-hide_banner",
      "-ss",
      startSec,
      "-t",
      durationSec,
      "-i",
      mediaPath,
      "-vn",
      "-af",
      "silencedetect=noise=-35dB:d=0.12",
      "-f",
      "null",
      "-",
    ]);
    return parseSilenceDetectOutput(stderr, windowStartMs);
  } catch {
    return [];
  }
}

function pickNearestSilenceMidpoint(
  targetMs: number,
  intervals: readonly SilenceIntervalMs[],
): number | null {
  let bestMidpoint: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const interval of intervals) {
    const midpoint = Math.round((interval.startMs + interval.endMs) / 2);
    const distance = Math.abs(midpoint - targetMs);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestMidpoint = midpoint;
    }
  }
  return bestMidpoint;
}

function resolveClipSpan(
  proposal: ClipProposal,
  mediaDurationMs: number,
  startSilences: readonly SilenceIntervalMs[],
  endSilences: readonly SilenceIntervalMs[],
  minAllowedStartMs: number,
): { readonly startMs: number; readonly endMs: number } | null {
  const snappedStart = pickNearestSilenceMidpoint(proposal.startMs, startSilences);
  const snappedEnd = pickNearestSilenceMidpoint(proposal.endMs, endSilences);

  const paddedStartMs = Math.max(minAllowedStartMs, Math.max(0, proposal.startMs - DEFAULT_PRE_ROLL_PAD_MS));
  let startMs = Math.min(
    mediaDurationMs,
    Math.max(minAllowedStartMs, snappedStart ?? paddedStartMs),
  );

  const proposalEndMs = Math.min(mediaDurationMs, proposal.endMs);
  const paddedEndMs = Math.min(mediaDurationMs, proposal.endMs + DEFAULT_POST_ROLL_PAD_MS);
  const rawEndMs = Math.min(mediaDurationMs, snappedEnd ?? paddedEndMs);

  const pickValidEnd = (candidateStartMs: number): number | null => {
    for (const candidateEnd of [rawEndMs, proposalEndMs, paddedEndMs]) {
      if (candidateEnd > candidateStartMs + MIN_REFINED_SPAN_MS) {
        return candidateEnd;
      }
    }
    return null;
  };

  let endMs = pickValidEnd(startMs);
  if (endMs === null && startMs > paddedStartMs) {
    const relaxedEndMs = pickValidEnd(paddedStartMs);
    if (relaxedEndMs !== null) {
      startMs = paddedStartMs;
      endMs = relaxedEndMs;
    }
  }

  if (endMs === null) {
    const fallbackEndMs = Math.max(rawEndMs, proposalEndMs, paddedEndMs);
    if (fallbackEndMs <= startMs) {
      return null;
    }
    endMs = fallbackEndMs;
  }

  return { startMs, endMs };
}

export class FfmpegSilenceBoundaryRefiner implements BoundaryRefiner {
  private readonly searchWindowMs: number;
  private readonly detectWindow: SilenceWindowDetector;

  constructor(
    searchWindowMs = DEFAULT_SEARCH_WINDOW_MS,
    detectWindow: SilenceWindowDetector = defaultSilenceWindowDetector,
  ) {
    this.searchWindowMs = searchWindowMs;
    this.detectWindow = detectWindow;
  }

  async refine(
    mediaPath: string,
    mediaDurationMs: number,
    proposals: readonly ClipProposal[],
    telemetry?: TelemetryScope,
  ): Promise<RefinedClip[]> {
    const scope = telemetry ?? NOOP_TELEMETRY_SCOPE;
    const refined: RefinedClip[] = [];

    for (let i = 0; i < proposals.length; i++) {
      const proposal = proposals[i]!;
      const prevProposal = i > 0 ? proposals[i - 1] : undefined;
      const prevRefined = refined.length > 0 ? refined[refined.length - 1] : undefined;

      const startWinBegin = Math.max(0, proposal.startMs - this.searchWindowMs);
      const startWinEnd = Math.min(mediaDurationMs, proposal.startMs + this.searchWindowMs);
      const endWinBegin = Math.max(0, proposal.endMs - this.searchWindowMs);
      const endWinEnd = Math.min(mediaDurationMs, proposal.endMs + this.searchWindowMs);

      const [startSilences, endSilences] = await Promise.all([
        scope.measure(
          "clip.refine",
          "refine.detectSilenceWindow",
          () => this.detectWindow(mediaPath, startWinBegin, startWinEnd),
          { edge: "start", windowStartMs: startWinBegin, windowEndMs: startWinEnd },
          proposal.id,
        ),
        scope.measure(
          "clip.refine",
          "refine.detectSilenceWindow",
          () => this.detectWindow(mediaPath, endWinBegin, endWinEnd),
          { edge: "end", windowStartMs: endWinBegin, windowEndMs: endWinEnd },
          proposal.id,
        ),
      ]);

      const incomingNonOverlapping =
        prevProposal !== undefined && proposal.startMs >= prevProposal.endMs;
      const minAllowedStartMs =
        prevRefined !== undefined && incomingNonOverlapping ? prevRefined.endMs : 0;

      const snapped = scope.measureSync(
        "clip.refine",
        "refine.snapBoundaries",
        () =>
          resolveClipSpan(proposal, mediaDurationMs, startSilences, endSilences, minAllowedStartMs),
        { startMatches: startSilences.length, endMatches: endSilences.length },
        proposal.id,
      );

      if (!snapped) {
        continue;
      }

      refined.push({
        id: proposal.id,
        startMs: snapped.startMs,
        endMs: snapped.endMs,
        preRollFadeMs: DEFAULT_FADE_MS,
        postRollFadeMs: DEFAULT_FADE_MS,
      });
    }

    return refined;
  }
}
