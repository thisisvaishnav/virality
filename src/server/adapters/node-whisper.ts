import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { NoopSpeechToTextAdapter, type SpeechToTextPort, type AudioSpeechExcerpt } from "./node-media-analysis.js";
import type { TranscriptCue } from "./ports.js";

const exec = promisify(execFile);
const maxJsonBytes = 1024 * 1024;
const sampleBytesPerSecond = 32_000;
const maxWindowSec = 4 * 60 * 60;
const chunkSec = 60;
const haloSec = 3;
const maxCues = 20_000;
const whisperJson = z.object({
  model: z.object({ multilingual: z.boolean() }).partial().optional(),
  transcription: z.array(z.object({
    offsets: z.object({ from: z.number().int(), to: z.number().int() }),
    text: z.string()
  })).max(10_000)
});

type Request = Parameters<SpeechToTextPort["transcribe"]>[0];
interface Options {
  binary: string;
  model: string;
  tempRoot?: string;
  timeoutMs?: number;
  threads?: number;
  shutdownSignal?: AbortSignal;
}

export function localWhisperThreads(configured?: string, available = availableParallelism()): number {
  const value = configured?.trim();
  if (value && !/^[1-4]$/u.test(value)) {
    throw new Error("WHISPER_THREADS must be an integer from 1 to 4.");
  }
  return Math.min(value ? Number(value) : 4, available);
}

async function usableFile(path: string, mode: number): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, mode);
    return true;
  } catch {
    return false;
  }
}

export async function createLocalSpeechToText(
  env: NodeJS.ProcessEnv,
  report: (message: string) => void = console.info,
  shutdownSignal?: AbortSignal
): Promise<SpeechToTextPort> {
  const disabled = (reason: string) => {
    report(reason);
    return new NoopSpeechToTextAdapter();
  };
  const model = env.WHISPER_MODEL_PATH?.trim();
  if (!model) return disabled("Local speech-to-text disabled: WHISPER_MODEL_PATH is not set.");
  if (!isAbsolute(model) || !(await usableFile(model, constants.R_OK))) {
    return disabled("Local speech-to-text unavailable: WHISPER_MODEL_PATH must name a readable local model.");
  }
  const name = env.WHISPER_BIN?.trim() || "whisper-cli";
  const candidates = isAbsolute(name) ? [name]
    : name.includes("/") ? []
    : (env.PATH ?? "").split(delimiter).filter(isAbsolute).map((dir) => join(dir, name));
  for (const binary of candidates) {
    if (await usableFile(binary, constants.X_OK)) {
      const threads = localWhisperThreads(env.WHISPER_THREADS);
      report("Local speech-to-text enabled.");
      return new LocalWhisperAdapter({ binary, model, threads, shutdownSignal });
    }
  }
  return disabled("Local speech-to-text unavailable: executable WHISPER_BIN not found.");
}

export function parseWhisperCues(json: string, start: number, end: number, language = "auto"): TranscriptCue[] {
  const { transcription, model } = whisperJson.parse(JSON.parse(json));
  if (model?.multilingual === false && language !== "en" && language !== "auto") return [];
  const cues: TranscriptCue[] = [];
  for (const { offsets, text: raw } of transcription) {
    const text = raw.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim();
    if (!text || !/[\p{L}\p{N}]/u.test(text) || /^(?:\[[^\]]+\]|\([^)]+\)|\*[^*]+\*)$/u.test(text)) continue;
    const startSec = start + offsets.from / 1000;
    const endSec = Math.min(end, start + offsets.to / 1000);
    if (offsets.from < 0 || endSec <= startSec) continue;
    cues.push({ startSec, endSec, text: text.slice(0, 1_000) });
  }
  return cues.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
}

function inspectPcm(wav: Buffer): { bytes: number; audible: boolean } {
  // This WAV is written by our own PCM FFmpeg command. Skip its optional metadata chunks.
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Invalid extracted WAV.");
  }
  for (let offset = 12; offset + 8 <= wav.length;) {
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > wav.length) throw new Error("Truncated extracted WAV.");
    if (wav.toString("ascii", offset, offset + 4) === "data") {
      for (let i = start; i + 1 < start + size; i += 2) {
        if (Math.abs(wav.readInt16LE(i)) > 16) return { bytes: size, audible: true };
      }
      return { bytes: size, audible: false };
    }
    offset = start + size + (size % 2);
  }
  return { bytes: 0, audible: false };
}

export class LocalWhisperAdapter implements SpeechToTextPort {
  private active = 0;

  private readonly threads: number;

  constructor(private readonly options: Options) {
    this.threads = localWhisperThreads(options.threads?.toString());
  }

  async transcribeExcerpt(input: AudioSpeechExcerpt): Promise<TranscriptCue[]> {
    const { sourceStartSec, sourceEndSec } = input;
    if (!Number.isSafeInteger(sourceStartSec) || !Number.isSafeInteger(sourceEndSec) ||
        sourceStartSec < 0 || sourceEndSec <= sourceStartSec) {
      throw new Error("Invalid source bounds for the audio excerpt.");
    }
    const cues = await this.transcribePath({
      ...input, timeframeStartSec: 0, timeframeEndSec: sourceEndSec - sourceStartSec
    }, true);
    return cues.map(cue => ({
      ...cue, startSec: sourceStartSec + cue.startSec, endSec: sourceStartSec + cue.endSec
    }));
  }

  async transcribe(input: Request): Promise<TranscriptCue[]> {
    return this.transcribePath(input, false);
  }

  private async transcribePath(input: Request, audioExcerpt: boolean): Promise<TranscriptCue[]> {
    const { path, inputFormat, timeframeStartSec: start, timeframeEndSec: end } = input;
    if (!isAbsolute(path) || (inputFormat !== "mov" && inputFormat !== "matroska")) {
      throw new Error("Local speech-to-text requires an available source video.");
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= end || end - start > maxWindowSec) {
      throw new Error("The speech-to-text window is outside the supported range.");
    }
    if (this.active >= 2) throw new Error("Local speech-to-text is busy.");
    this.active += 1;
    const deadline = AbortSignal.timeout(30 * 60_000);
    const signal = AbortSignal.any([deadline, ...(input.signal ? [input.signal] : []),
      ...(this.options.shutdownSignal ? [this.options.shutdownSignal] : [])]);
    try {
      const cues: TranscriptCue[] = [];
      for (let cursor = start; cursor < end; cursor += chunkSec) {
        signal.throwIfAborted();
        const next = Math.min(end, cursor + chunkSec);
        const batch = await this.transcribeChunk(
          input, Math.max(start, cursor - haloSec), Math.min(end, next + haloSec), signal, audioExcerpt
        );
        for (const cue of batch) {
          const center = (cue.startSec + cue.endSec) / 2;
          if (center < cursor || center >= next) continue;
          if (cue.startSec < (cues.at(-1)?.endSec ?? 0)) continue;
          cues.push(cue);
          if (cues.length > maxCues) throw new Error("Transcript exceeded the local cue limit.");
        }
        await input.onProgress?.((next - start) / (end - start));
      }
      return cues;
    } catch {
      if (input.signal?.aborted || this.options.shutdownSignal?.aborted) throw new Error("Local speech-to-text was cancelled.");
      if (deadline.aborted) throw new Error("Local speech-to-text exceeded the job time limit.");
      throw new Error("Local speech-to-text could not process this source.");
    } finally {
      this.active -= 1;
    }
  }

  private async transcribeChunk(input: Request, start: number, end: number, signal: AbortSignal, audioExcerpt: boolean): Promise<TranscriptCue[]> {
    const { path, inputFormat } = input;
    if (!inputFormat) throw new Error("Source input format is missing.");
    const directory = await mkdtemp(join(this.options.tempRoot ?? tmpdir(), "virality-whisper-"));
    try {
      const wav = join(directory, "input.wav");
      const output = join(directory, "segments");
      const byteLimit = Math.ceil((end - start) * sampleBytesPerSecond) + 4096;
      const opts = { timeout: this.options.timeoutMs ?? 120_000, maxBuffer: maxJsonBytes, killSignal: "SIGKILL", signal } as const;
      await exec("ffmpeg", [
        "-nostdin", "-v", "error", "-n", "-threads", "2",
        "-protocol_whitelist", "file", "-f", inputFormat,
        ...(inputFormat === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
        "-ss", String(start), "-i", path, "-t", String(end - start),
        "-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "-1",
        "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le",
        "-fs", String(byteLimit), "-f", "wav", wav
      ], opts);
      const wavSize = (await stat(wav)).size;
      if (wavSize <= 100 && !audioExcerpt) return [];
      if (wavSize > byteLimit) throw new Error("Audio exceeded the local processing limit.");
      const pcm = inspectPcm(await readFile(wav));
      if (audioExcerpt && (pcm.bytes === 0 || pcm.bytes / sampleBytesPerSecond < end - start - 0.25)) {
        throw new Error("Decoded audio does not cover the requested interval.");
      }
      if (!pcm.audible) return [];
      const requested = input.language.toLowerCase().split("-")[0] ?? "auto";
      const language = /^[a-z]{2,3}$/u.test(requested) && requested !== "all" ? requested : "auto";
      await exec(this.options.binary, [
        "-m", this.options.model, "-f", wav, "-l", language, "-t", String(this.threads),
        "--no-prints", "--no-fallback", "--output-json", "--output-file", output
      ], opts);
      const jsonPath = output + ".json";
      if ((await stat(jsonPath)).size > maxJsonBytes) throw new Error("Transcript exceeded the local processing limit.");
      const json = await readFile(jsonPath, "utf8");
      if (audioExcerpt && language !== "en" && language !== "auto" &&
          whisperJson.parse(JSON.parse(json)).model?.multilingual === false) {
        throw new Error("Local model does not support the requested language.");
      }
      return parseWhisperCues(json, start, end, language);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
