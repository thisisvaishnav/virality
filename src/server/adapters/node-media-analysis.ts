import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { generateYouTubeHooks } from "../../../engine/src/hook-generator.js";
import { selectSentenceCandidates } from "./sentence-candidates.js";
import type { ScoredCandidate, TranscriptCue, TranscriptionScoringInput, TranscriptionScoringPort, TranscriptionScoringResult } from "./ports.js";

type SourceLookup = { sourceId: string; accountId?: string; workspaceId?: string };
type ResolvedSource = { path: string; durationSec: number; inputFormat?: "mov" | "matroska"; cues?: TranscriptCue[] };
export interface SpeechToTextPort {
  /** Return timestamped captions with source-relative (not clip-relative) offsets. */
  transcribe(input: SourceLookup & {
    path: string;
    youtubeVideoId?: string | null;
    language: string;
    inputFormat?: ResolvedSource["inputFormat"];
    signal?: AbortSignal;
    onProgress?: TranscriptionScoringInput["onProgress"];
    timeframeStartSec: number;
    timeframeEndSec: number;
  }): Promise<TranscriptCue[]>;
}
interface NodeMediaAnalysisOptions {
  resolveSource(input: SourceLookup): Promise<ResolvedSource>;
  speechToText?: SpeechToTextPort;
  selectCandidates?: (selection: Parameters<typeof selectSentenceCandidates>[0]) => ScoredCandidate[] | Promise<ScoredCandidate[]>;
}
type Window = { startSec: number; endSec: number };
const exec = promisify(execFile);
const maxCandidates = 20;
const empty = (): TranscriptionScoringResult => ({ cues: [], candidates: [] });
// Restrict nested network protocols and playlist/image/concat demuxers. Never accept a client path.
const inputOptions = ["-protocol_whitelist", "file", "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,flv,mpegts,mpeg,ogg"];

function sourceArgs(format?: ResolvedSource["inputFormat"]): string[] {
  if (format === "mov") return [...inputOptions, "-f", format, "-enable_drefs", "0", "-use_absolute_path", "0"];
  return format ? [...inputOptions, "-f", format] : inputOptions;
}

async function probe(path: string, format?: ResolvedSource["inputFormat"]) {
  if (!isAbsolute(path) || !(await stat(path)).isFile()) throw new Error("Local source video is unavailable.");
  const { stdout } = await exec("ffprobe", [
    "-v", "error", ...sourceArgs(format), "-show_entries", "format=duration:stream=codec_type",
    "-of", "json", "-i", path
  ], { timeout: 15_000, maxBuffer: 1024 * 1024 });
  const info = JSON.parse(stdout) as { format?: { duration?: string }; streams?: Array<{ codec_type?: string }> };
  const duration = Number(info.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || !info.streams?.some((s) => s.codec_type === "video")) {
    throw new Error("Source has no readable video duration.");
  }
  return { duration, hasAudio: info.streams.some((s) => s.codec_type === "audio") };
}

function clipCues(cues: TranscriptCue[], start: number, end: number): TranscriptCue[] {
  const seen = new Set<string>();
  return cues.flatMap((cue) => {
    if (!Number.isFinite(cue.startSec) || !Number.isFinite(cue.endSec) || !cue.text.trim()) return [];
    const clipped = { startSec: Math.max(start, cue.startSec), endSec: Math.min(end, cue.endSec), text: cue.text.trim() };
    if (clipped.endSec <= clipped.startSec) return [];
    const key = JSON.stringify(clipped);
    if (seen.has(key)) return [];
    seen.add(key);
    return [clipped];
  }).sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
}

async function audioWindows(path: string, start: number, end: number, format?: ResolvedSource["inputFormat"]): Promise<Window[]> {
  const length = end - start;
  const { stdout, stderr } = await exec("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "info",
    ...sourceArgs(format), "-ss", String(start), "-t", String(length), "-i", path,
    "-map", "0:a:0", "-vn", "-sn", "-dn",
    "-af", "asetpts=PTS-STARTPTS,silencedetect=noise=-32dB:d=0.45",
    "-nostats", "-progress", "pipe:1", "-f", "null", "-"
  ], { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
  const measuredEnd = Math.min(length, Math.max(0, ...Array.from(stdout.matchAll(/^out_time_us=(\d+)$/gm), (match) => Number(match[1]) / 1e6)));
  let cursor = 0;
  let endedInSilence = false;
  const windows: Window[] = [];
  const push = (from: number, to: number) => {
    const startSec = Math.max(start, Math.min(end, start + from));
    const endSec = Math.min(end, start + measuredEnd, start + to);
    if (endSec > startSec) windows.push({ startSec, endSec });
  };
  for (const match of stderr.matchAll(/silence_(start|end):\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/gi)) {
    const seconds = Number(match[2]);
    if (match[1] === "start") {
      push(cursor, seconds);
      endedInSilence = true;
    } else {
      cursor = Math.max(cursor, seconds);
      endedInSilence = false;
    }
  }
  if (!endedInSilence) push(cursor, measuredEnd);
  return windows;
}

function durationFits(start: number, end: number, min: number, max: number): boolean {
  const duration = end - start;
  return duration > 0 && duration + 1e-6 >= min && duration - 1e-6 <= max;
}

const noBoundaryChange = {
  suggestedStartSec: null, suggestedEndSec: null, autoFixed: false, fixConfidence: "none", fixNote: null
} as const;

function audioCandidates(windows: Window[], min: number, max: number): ScoredCandidate[] {
  return windows.flatMap((win) => {
    // Do not pad silence or adjacent, unrelated chunks to force a minimum length.
    const end = Math.min(win.endSec, win.startSec + max);
    if (!durationFits(win.startSec, end, min, max)) return [];
    return [{
      ...noBoundaryChange, startSec: win.startSec, endSec: end,
      summary: "Audio activity between detected pauses",
      oneLineReason: "Suggested from audio levels only; speech and meaning were not verified.",
      weakTraitWarning: "No transcript available. Check this segment manually.",
      overallScore: 0, strengthLabel: "weak" as const, hookScore: 0, retentionScore: 0,
      emotionScore: 0, clarityScore: 0, trendScore: 0, isWeakerCandidate: true,
      transcriptExcerpt: ""
    }];
  }).slice(0, maxCandidates);
}

export class NodeMediaAnalysisAdapter implements TranscriptionScoringPort {
  constructor(private readonly options: NodeMediaAnalysisOptions) {}

  async analyze(input: TranscriptionScoringInput & Partial<SourceLookup>): Promise<TranscriptionScoringResult> {
    const lookup = { sourceId: input.sourceId, accountId: input.accountId, workspaceId: input.workspaceId };
    // The authorized resolver can supply provider captions for this same source. No direct provider fetch.
    const source = await this.options.resolveSource(lookup);
    const media = await probe(source.path, source.inputFormat);
    if (!Number.isFinite(source.durationSec) || source.durationSec <= 0) {
      throw new Error("Source duration is unavailable.");
    }
    if (![input.timeframeStartSec, input.timeframeEndSec, input.durationMinSec, input.durationMaxSec].every(Number.isFinite)) return empty();
    const start = Math.max(0, input.timeframeStartSec);
    const end = Math.min(input.timeframeEndSec, source.durationSec, media.duration);
    const min = Math.max(0.5, input.durationMinSec);
    const max = input.durationMaxSec;
    if (max < min || !durationFits(start, end, min, Infinity)) return empty();

    const localUpload = !input.youtubeVideoId && !source.cues?.length;
    let rawCues = [...(input.cachedCues ?? []), ...(source.cues ?? [])];
    let cues = clipCues(rawCues, start, end);
    let firstCueMayStartSentence = start === 0;
    if (cues.length === 0 && media.hasAudio && this.options.speechToText) {
      const extractionStart = localUpload ? Math.max(0, start - 3) : start;
      // Small context margins avoid turning an artificial selection edge into
      // a sentence boundary. Only in-range cues are returned and cached.
      const extractionEnd = localUpload ? Math.min(source.durationSec, media.duration, end + 3) : end;
      firstCueMayStartSentence = extractionStart === 0;
      rawCues = await this.options.speechToText.transcribe({
        ...lookup, signal: input.signal, onProgress: input.onProgress, path: source.path, inputFormat: source.inputFormat,
        youtubeVideoId: input.youtubeVideoId, language: input.language,
        timeframeStartSec: extractionStart, timeframeEndSec: extractionEnd
      });
      cues = clipCues(rawCues, start, end);
    }
    if (cues.length === 0) {
      return { cues: [], candidates: media.hasAudio ? audioCandidates(await audioWindows(source.path, start, end, source.inputFormat), min, max) : [] };
    }

    if (localUpload) {
      return { cues, candidates: await (this.options.selectCandidates ?? selectSentenceCandidates)({
        cues: rawCues, timeframeStartSec: start, timeframeEndSec: end,
        durationMinSec: min, durationMaxSec: max, firstCueMayStartSentence
      }) };
    }

    const result = await generateYouTubeHooks({
      title: input.title, cues: cues.map((cue) => ({ ...cue, startSec: cue.startSec - start, endSec: cue.endSec - start })),
      durationSec: end - start, minDurationSec: min, maxDurationSec: max, maxClips: maxCandidates,
      hookStyle: "auto", env: {}
    });
    const candidates = result.hooks.flatMap((hook): ScoredCandidate[] => {
      const startSec = Math.max(start, start + hook.startSec);
      const endSec = Math.min(end, startSec + max, start + hook.endSec);
      if (!durationFits(startSec, endSec, min, max)) return [];
      const excerpt = clipCues(cues, startSec, endSec).map((cue) => cue.text).join(" ");
      // The engine can return uniform windows when no transcript window fits.
      // Do not promote those into clips or infer transcript text from the generated hook.
      if (!excerpt || /^Video highlight window #\d+$/.test(hook.transcriptExcerpt)) return [];
      const { curiosity, retention, emotion, clarity, trend } = hook.subScores;
      return [{
        ...noBoundaryChange, startSec, endSec,
        summary: excerpt.slice(0, 180),
        oneLineReason: hook.whyItWorks,
        weakTraitWarning: null,
        overallScore: hook.score,
        strengthLabel: hook.score >= 80 ? "strong" : hook.score >= 65 ? "medium" : "weak",
        hookScore: curiosity, retentionScore: retention, emotionScore: emotion, clarityScore: clarity, trendScore: trend,
        isWeakerCandidate: false, transcriptExcerpt: excerpt
      }];
    });
    return { cues, candidates };
  }
}

export class NoopSpeechToTextAdapter implements SpeechToTextPort {
  async transcribe(): Promise<TranscriptCue[]> {
    return [];
  }
}
