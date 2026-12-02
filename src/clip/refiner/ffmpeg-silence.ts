import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { BoundaryRefiner } from "../ports.ts";
import type { ClipProposal, RefinedClip } from "../types.ts";

const execFileAsync = promisify(execFile);

export interface SilenceIntervalMs {
  readonly startMs: number;
  readonly endMs: number;
}

const DEFAULT_SEARCH_WINDOW_MS = 1_000;
const DEFAULT_PRE_ROLL_PAD_MS = 120;
const DEFAULT_POST_ROLL_PAD_MS = 150;
const DEFAULT_FADE_MS = 20;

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

async function detectSilenceInWindow(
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

export class FfmpegSilenceBoundaryRefiner implements BoundaryRefiner {
  private readonly searchWindowMs: number;

  constructor(searchWindowMs = DEFAULT_SEARCH_WINDOW_MS) {
    this.searchWindowMs = searchWindowMs;
  }

  async refine(
    mediaPath: string,
    mediaDurationMs: number,
    proposals: readonly ClipProposal[],
  ): Promise<RefinedClip[]> {
    const refined: RefinedClip[] = [];

    for (const proposal of proposals) {
      const startWinBegin = Math.max(0, proposal.startMs - this.searchWindowMs);
      const startWinEnd = Math.min(mediaDurationMs, proposal.startMs + this.searchWindowMs);

      const endWinBegin = Math.max(0, proposal.endMs - this.searchWindowMs);
      const endWinEnd = Math.min(mediaDurationMs, proposal.endMs + this.searchWindowMs);

      const [startSilences, endSilences] = await Promise.all([
        detectSilenceInWindow(mediaPath, startWinBegin, startWinEnd),
        detectSilenceInWindow(mediaPath, endWinBegin, endWinEnd),
      ]);

      const snappedStart = pickNearestSilenceMidpoint(proposal.startMs, startSilences);
      const snappedEnd = pickNearestSilenceMidpoint(proposal.endMs, endSilences);

      const startMs = Math.max(
        0,
        snappedStart ?? Math.max(0, proposal.startMs - DEFAULT_PRE_ROLL_PAD_MS),
      );
      const rawEndMs = Math.min(
        mediaDurationMs,
        snappedEnd ?? Math.min(mediaDurationMs, proposal.endMs + DEFAULT_POST_ROLL_PAD_MS),
      );
      const endMs = rawEndMs > startMs + 500 ? rawEndMs : Math.min(mediaDurationMs, proposal.endMs);

      refined.push({
        id: proposal.id,
        startMs,
        endMs,
        preRollFadeMs: DEFAULT_FADE_MS,
        postRollFadeMs: DEFAULT_FADE_MS,
      });
    }

    return refined;
  }
}
