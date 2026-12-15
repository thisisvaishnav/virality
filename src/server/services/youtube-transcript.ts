import { z } from "zod";
import type { AuthorizedYouTubeSource, TranscriptInterval, YouTubeCaptionsPort } from "../adapters/ports.js";

type Window = Pick<TranscriptInterval, "startSec" | "endSec">;
const windowSchema = z.object({ startSec: z.number().int().nonnegative(), endSec: z.number().int().positive() });
const cueSchema = z.object({ startSec: z.number().finite().nonnegative(), endSec: z.number().finite().positive(), text: z.string().trim().min(1) });
const intervalSchema = windowSchema.extend({ cues: z.array(cueSchema) }).refine(
  ({ startSec, endSec, cues }) => startSec < endSec &&
    cues.every(cue => cue.startSec < endSec && cue.endSec > startSec && cue.endSec > cue.startSec)
);
const trackSchema = z.object({ language: z.string(), intervals: z.array(intervalSchema) });

function missingWindows(window: Window, coverage: readonly Window[]): Window[] {
  const gaps: Window[] = [];
  let cursor = window.startSec;
  for (const interval of [...coverage].sort((a, b) => a.startSec - b.startSec)) {
    if (interval.endSec <= cursor) continue;
    if (interval.startSec >= window.endSec) break;
    if (interval.startSec > cursor) gaps.push({ startSec: cursor, endSec: interval.startSec });
    cursor = Math.max(cursor, interval.endSec);
    if (cursor >= window.endSec) break;
  }
  if (cursor < window.endSec) gaps.push({ startSec: cursor, endSec: window.endSec });
  return gaps;
}

function intersect(interval: TranscriptInterval, window: Window): TranscriptInterval | null {
  const startSec = Math.max(interval.startSec, window.startSec);
  const endSec = Math.min(interval.endSec, window.endSec);
  if (endSec <= startSec) return null;
  return {
    startSec, endSec,
    // Keep the original cue boundaries even when coverage is clipped to a gap.
    cues: interval.cues.filter(cue => cue.startSec < endSec && cue.endSec > startSec)
  };
}

/** The caller resolves current ownership and permission before cache or provider I/O. */
export async function loadYouTubeTranscript(input: {
  source: AuthorizedYouTubeSource;
  window: Window;
  language: string;
  cachedIntervals: readonly unknown[];
  captions: YouTubeCaptionsPort;
  signal?: AbortSignal;
}) {
  const { source, window, language, cachedIntervals, captions, signal } = input;
  signal?.throwIfAborted();
  const inSource = (interval: TranscriptInterval) =>
    interval.endSec <= source.durationSec && interval.cues.every(cue => cue.endSec <= source.durationSec);
  const coverage = cachedIntervals.flatMap(raw => {
    const interval = intervalSchema.safeParse(raw);
    return interval.success && inSource(interval.data) ? [interval.data] : [];
  });
  const additions: TranscriptInterval[] = [];
  let missingIntervals = missingWindows(window, coverage);

  if (missingIntervals.length) {
    let provided = null;
    try {
      provided = await captions.getCaptions({ videoId: source.videoId, language, signal });
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof Error && error.name === "AbortError") throw error;
    }
    signal?.throwIfAborted();
    const track = trackSchema.safeParse(provided);
    if (track.success && track.data.language === language &&
        track.data.intervals.every(inSource)) {
      for (const interval of track.data.intervals) {
        for (const gap of missingIntervals) {
          const addition = intersect(interval, gap);
          if (addition) additions.push(addition);
        }
        missingIntervals = missingWindows(window, [...coverage, ...additions]);
      }
    }
  }

  // Keep new and cached cues identical on repeat. Do not synthesize sentence
  // boundaries by clipping a cue at the selection edge on the scoring path.
  const cues = [...coverage, ...additions].flatMap(interval => interval.cues)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  return { cues, additions, missingIntervals };
}
