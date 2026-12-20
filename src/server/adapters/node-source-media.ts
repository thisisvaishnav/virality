import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, openAsBlob } from "node:fs";
import { lstat, mkdir, mkdtemp, opendir, rm, stat, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { MULTIPART_UPLOAD_MAX_BYTES } from "../../shared/media-limits.js";
import {
  createYouTubeSegmentFetcher, matchesResolution, MAX_WINDOW_SECONDS, RANGE_READ_BUFFER_BYTES, SegmentError,
  type IndexedWindow, type SegmentResolution, type TrackRange
} from "./node-youtube-segment.js";
import type { makeAuthorizedYouTubeSourceLookup } from "./node-source-resolver.js";
import type { SpeechToTextPort } from "./node-media-analysis.js";
import type {
  MediaUploadInput,
  MediaUploadPort,
  MediaUploadResult,
  TranscriptInterval,
  TranscriptCue,
  YouTubeAudioTranscriptionPort
} from "./ports.js";

const MEDIA_KEY = /^media:([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const DEFAULT_UPLOAD_BYTES = MULTIPART_UPLOAD_MAX_BYTES;
const MAX_ORIGINAL_BYTES = 16 * 1024 ** 3;
const MIN_FREE_AFTER_ORIGINAL = 1024 ** 3;
export const ORIGINAL_UPLOAD_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_PROBE_TIMEOUT_MS = 15_000;
const MAX_PROBE_STDOUT_BYTES = 16_384;
const MAX_DURATION_SEC = 24 * 60 * 60;

export type SourceContainer = "mov" | "matroska";


export function nativeOriginalUploadBytes(value: string | undefined): number | undefined {
  if (value === undefined || value === "") return undefined;
  const bytes = /^\d+$/u.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_ORIGINAL_BYTES) {
    throw new Error("VIRALITY_ORIGINAL_UPLOAD_MAX_BYTES must be a positive integer up to 17179869184.");
  }
  return bytes;
}

class InsufficientMediaStorageError extends Error {}
class UnsupportedSourceContainerError extends Error {}

export class FileSourceMediaStorage {
  private readonly root: string;

  constructor(rootDirectory: string) {
    if (!rootDirectory.trim()) throw new Error("A private source media directory is required.");
    this.root = resolve(rootDirectory);
  }

  pathFor(key: string): string {
    const id = MEDIA_KEY.exec(key)?.[1];
    if (!id) throw new Error("Invalid source media key.");
    return join(this.root, id);
  }

  private async ensurePrivateDirectory(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const entry = await lstat(this.root);
    if (!entry.isDirectory() || (entry.mode & 0o077) !== 0) {
      throw new Error("Source media directory must be a private directory (mode 0700).");
    }
  }

  async save(file: Blob, maxBytes = DEFAULT_UPLOAD_BYTES): Promise<string> {
    if (file.size <= 0 || file.size > maxBytes) throw new Error("Invalid source media size.");
    await this.ensurePrivateDirectory();
    return this.writePrivate(Readable.from(readBlob(file)), capBytes(maxBytes));
  }

  async saveOriginal(
    body: ReadableStream<Uint8Array>, sizeBytes: number, signal: AbortSignal
  ): Promise<string> {
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_ORIGINAL_BYTES) {
      throw new Error("Invalid source media size.");
    }
    signal.throwIfAborted();
    await this.ensurePrivateDirectory();
    const disk = await statfs(this.root, { bigint: true });
    if (disk.bavail * disk.bsize < BigInt(sizeBytes) + BigInt(MIN_FREE_AFTER_ORIGINAL)) {
      throw new InsufficientMediaStorageError();
    }
    const readable = Readable.fromWeb(body as NodeReadableStream<Uint8Array>);
    return this.writePrivate(readable, capBytes(sizeBytes, true), signal);
  }

  private async writePrivate(input: Readable, limiter: Transform, signal?: AbortSignal): Promise<string> {
    const key = `media:${randomUUID()}`;
    const destination = this.pathFor(key);
    const output = createWriteStream(destination, { flags: "wx", mode: 0o600 });
    let created = false;
    output.once("open", () => { created = true; });
    try {
      await pipeline(input, limiter, output, { signal });
      return key;
    } catch (err) {
      if (created) await rm(destination, { force: true });
      throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      const path = this.pathFor(key);
      const directory = await lstat(this.root);
      if (!directory.isDirectory() || (directory.mode & 0o077) !== 0) return false;
      const entry = await lstat(path);
      return entry.isFile() && entry.size > 0;
    } catch {
      return false;
    }
  }

  async inputFormatFor(key: string): Promise<SourceContainer | null> {
    if (!await this.exists(key)) return null;
    return detectSourceContainer(await openAsBlob(this.pathFor(key)));
  }

  async listOlderThan(cutoff: Date): Promise<string[]> {
    const threshold = cutoff.getTime();
    if (!Number.isFinite(threshold)) throw new Error("Invalid source media cutoff.");
    await this.ensurePrivateDirectory();
    const entries = await opendir(this.root);
    const keys: string[] = [];
    for await (const entry of entries) {
      const key = `media:${entry.name}`;
      if (!entry.isFile() || !MEDIA_KEY.test(key)) continue;
      const path = this.pathFor(key);
      let info;
      try {
        info = await lstat(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (info.isFile() && info.mtimeMs < threshold) keys.push(key);
    }
    return keys.sort();
  }

  async remove(key: string): Promise<void> {
    const path = this.pathFor(key);
    await this.ensurePrivateDirectory();
    await rm(path, { force: true });
  }
}

async function* readBlob(blob: Blob): AsyncGenerator<Uint8Array> {
  const reader = blob.stream().getReader();
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      yield chunk.value;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function capBytes(maxBytes: number, requireExact = false): Transform {
  let size = 0;
  let prefixLength = 0;
  let prefix = requireExact ? Buffer.alloc(Math.min(4096, maxBytes)) : undefined;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > maxBytes) return done(new Error("Media exceeds its byte limit."));
      if (!prefix) return done(null, chunk);
      const n = chunk.copy(prefix, prefixLength);
      prefixLength += n;
      if (prefixLength < prefix.length) return done();
      if (!detectSourceContainerHeader(prefix)) return done(new UnsupportedSourceContainerError());
      this.push(prefix);
      prefix = undefined;
      done(null, chunk.subarray(n));
    },
    flush(done) {
      done(requireExact && size !== maxBytes ? new Error("Media does not match its declared size.") : null);
    }
  });
}

function childExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  return new Promise((accept, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    timer.unref();
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error("Media process timed out."));
      else if (code === 0) accept();
      else reject(new Error("Media process exited unsuccessfully."));
    });
  });
}

function positiveLimit(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid ${label}.`);
  return value;
}

function readDocType(header: Uint8Array): string | null {
  // Read EBML IDs and sizes from the bounded header; do not follow absolute data offsets.
  function readVint(offset: number, stripFlag: boolean): { value: number; width: number } | null {
    const first = header[offset];
    if (!first) return null;
    let width = 1;
    let bit = 0x80;
    while ((first & bit) === 0 && width < 8) {
      width += 1;
      bit >>= 1;
    }
    if (width > 4 || offset + width > header.length) return null;
    let value = stripFlag ? first & (bit - 1) : first;
    for (let index = 1; index < width; index += 1) {
      value = value * 256 + (header[offset + index] ?? 0);
    }
    return { value, width };
  }
  const length = readVint(4, true);
  if (!length) return null;
  let offset = 4 + length.width;
  const end = Math.min(header.length, offset + length.value);
  while (offset < end) {
    const id = readVint(offset, false);
    if (!id) return null;
    offset += id.width;
    const size = readVint(offset, true);
    if (!size) return null;
    offset += size.width;
    if (offset + size.value > end) return null;
    if (id.value === 0x4282) {
      return Buffer.from(header.subarray(offset, offset + size.value)).toString("ascii");
    }
    offset += size.value;
  }
  return null;
}

export async function detectSourceContainer(blob: Blob): Promise<SourceContainer | null> {
  return detectSourceContainerHeader(Buffer.from(await blob.slice(0, 4096).arrayBuffer()));
}

function detectSourceContainerHeader(header: Buffer): SourceContainer | null {
  const atom = header.toString("ascii", 4, 8);
  if (atom === "ftyp" || atom === "moov" || atom === "mdat" || atom === "wide" || atom === "free") {
    return "mov";
  }
  if (header.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) &&
      readDocType(header) === "webm") {
    return "matroska";
  }
  return null;
}

async function probeDuration(
  executable: string,
  filePath: string,
  format: SourceContainer,
  timeoutMs: number
): Promise<number> {
  const child = spawn(executable, [
    "-v", "error", "-protocol_whitelist", "file", "-f", format,
    ...(format === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
    "-show_entries", "format=duration:stream=codec_type", "-of", "json", filePath
  ], { stdio: ["ignore", "pipe", "ignore"] });
  const done = childExit(child, timeoutMs);
  const chunks: Buffer[] = [];
  let stdoutBytes = 0;
  const collect = (async () => {
    for await (const chunk of child.stdout) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += bytes.length;
      if (stdoutBytes > MAX_PROBE_STDOUT_BYTES) {
        child.kill("SIGKILL");
        throw new Error("Media probe output limit exceeded.");
      }
      chunks.push(bytes);
    }
  })();
  await Promise.all([done, collect]);

  const result = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string }>;
  };
  const duration = Number(result.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_DURATION_SEC ||
      !result.streams?.some((stream) => stream.codec_type === "video")) {
    throw new Error("Invalid video duration or missing video stream.");
  }
  return Math.ceil(duration);
}

export interface NodeMediaUploadOptions {
  maxBytes?: number;
  probeTimeoutMs?: number;
  ffprobePath?: string;
  maxOriginalBytes?: number;
  shutdownSignal?: AbortSignal;
}

export class NodeMediaUploadAdapter implements MediaUploadPort {
  readonly maxBytes: number;
  readonly maxOriginalBytes?: number;
  private readonly shutdownSignal?: AbortSignal;
  private originalActive = false;
  private readonly timeoutMs: number;
  private readonly ffprobePath: string;

  constructor(private readonly storage: FileSourceMediaStorage, options: NodeMediaUploadOptions = {}) {
    this.maxBytes = positiveLimit(options.maxBytes ?? DEFAULT_UPLOAD_BYTES, "upload byte cap");
    this.maxOriginalBytes = nativeOriginalUploadBytes(options.maxOriginalBytes?.toString());
    this.shutdownSignal = options.shutdownSignal;
    this.timeoutMs = positiveLimit(options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS, "probe timeout");
    this.ffprobePath = options.ffprobePath ?? "ffprobe";
  }

  async inspectUpload(input: MediaUploadInput): Promise<MediaUploadResult> {
    if (input.original) return this.inspectOriginal(input, input.original);
    const file = input.file;
    if (!file || file.size !== input.sizeBytes || file.size <= 0 || file.size > this.maxBytes) {
      return {
        ok: false,
        code: "invalid_file",
        reason: `Upload a non-empty video no larger than ${Math.ceil(this.maxBytes / 1024 / 1024)} MB.`
      };
    }

    let key: string | null = null;
    try {
      const format = await detectSourceContainer(file);
      if (!format) {
        return { ok: false, code: "unsupported_format", reason: "Upload an MP4, MOV, or WebM video." };
      }
      key = await this.storage.save(file, this.maxBytes);
      return await this.inspectStored(key, format, input.fileName);
    } catch {
      if (key) await this.storage.remove(key);
      return { ok: false, code: "invalid_file", reason: "The uploaded video could not be read." };
    }
  }

  private async inspectOriginal(
    input: MediaUploadInput, original: NonNullable<MediaUploadInput["original"]>
  ): Promise<MediaUploadResult> {
    const invalid = { ok: false, code: "invalid_file", reason: "The uploaded original could not be read." } as const;
    if (!this.maxOriginalBytes || !Number.isSafeInteger(input.sizeBytes) ||
        input.sizeBytes <= 0 || input.sizeBytes > this.maxOriginalBytes) return invalid;
    if (this.originalActive) {
      return { ok: false, code: "original_busy", reason: "Another original is uploading. Try again shortly." };
    }
    this.originalActive = true;
    const signal = AbortSignal.any([
      original.signal, AbortSignal.timeout(ORIGINAL_UPLOAD_TIMEOUT_MS),
      ...(this.shutdownSignal ? [this.shutdownSignal] : [])
    ]);
    let key: string | undefined;
    let accepted = false;
    try {
      key = await this.storage.saveOriginal(original.body, input.sizeBytes, signal);
      const format = await this.storage.inputFormatFor(key);
      if (!format) return { ok: false, code: "unsupported_format", reason: "Upload an MP4, MOV, or WebM video." };
      const result = await this.inspectStored(key, format, input.fileName);
      signal.throwIfAborted();
      accepted = true;
      return result;
    } catch (err) {
      if (err instanceof UnsupportedSourceContainerError) {
        return { ok: false, code: "unsupported_format", reason: "Upload an MP4, MOV, or WebM video." };
      }
      if (err instanceof InsufficientMediaStorageError) {
        return { ok: false, code: "insufficient_storage", reason: "Not enough private media space for this original." };
      }
      return invalid;
    } finally {
      try {
        if (key && !accepted) await this.storage.remove(key);
      } finally {
        this.originalActive = false;
      }
    }
  }

  private async inspectStored(key: string, format: SourceContainer, fileName: string): Promise<MediaUploadResult> {
    const durationSec = await probeDuration(this.ffprobePath, this.storage.pathFor(key), format, this.timeoutMs);
    const title = fileName.split(/[\\/]/).pop()
      ?.replace(/\.[^.]+$/, "").replace(/[\p{Cc}]/gu, "").trim().slice(0, 255) || "Uploaded video";
    return { ok: true, title, durationSec, filePath: key };
  }

  exists(filePath: string): Promise<boolean> {
    return this.storage.exists(filePath);
  }

  remove(filePath: string): Promise<void> {
    return this.storage.remove(filePath);
  }

  async resolvePreviewPath(
    filePath: string
  ): Promise<{ path: string; sizeBytes: number; contentType: string } | null> {
    if (!(await this.storage.exists(filePath))) return null;
    const path = this.storage.pathFor(filePath);
    const info = await stat(path);
    if (!info.isFile() || info.size <= 0) return null;
    const format = await this.storage.inputFormatFor(filePath);
    return {
      path,
      sizeBytes: info.size,
      contentType: format === "matroska" ? "video/webm" : "video/mp4"
    };
  }
}

export interface YouTubeAudioRepresentation {
  id: string;
  kind: string;
  container: string;
  bitrateKbps: number;
  seekable: boolean;
  language?: string;
}

/** Internal authorized provider, not a client-supplied URL or executable. */
export interface YouTubeAudioProvider {
  listAudio(input: { videoId: string; language: string; signal: AbortSignal }): Promise<YouTubeAudioRepresentation[]>;
  /** Return an audio-only stream rebased to local zero; stop reading at maxBytes or abort. */
  openAudio(input: {
    videoId: string;
    representationId: string;
    startSec: number;
    endSec: number;
    maxBytes: number;
    signal: AbortSignal;
  }): Promise<{ body: ReadableStream<Uint8Array>; startSec: number; endSec: number }>;
}

const audioExec = promisify(execFile);
const maxAudioBytes = 64 * 1024 * 1024;
const maxAudioSeconds = 4 * 60 * 60;
const maxAudioWindows = 64;

export class NodeYouTubeAudioAdapter implements YouTubeAudioTranscriptionPort {
  constructor(
    private readonly provider: YouTubeAudioProvider,
    private readonly speech: Required<Pick<SpeechToTextPort, "transcribeExcerpt">>,
    private readonly options: { tempRoot?: string; shutdownSignal?: AbortSignal } = {}
  ) {}

  async transcribe(input: Parameters<YouTubeAudioTranscriptionPort["transcribe"]>[0]) {
    const { source, sourceId, language, windows } = input;
    const seconds = windows.reduce((sum, win) => sum + win.endSec - win.startSec, 0);
    if (windows.length === 0) return [];
    if (windows.length > maxAudioWindows || seconds > maxAudioSeconds ||
        windows.some(({ startSec, endSec }, i) =>
          !Number.isSafeInteger(startSec) || !Number.isSafeInteger(endSec) ||
          startSec < (windows[i - 1]?.endSec ?? 0) || endSec <= startSec || endSec > source.durationSec)) {
      throw new Error("Invalid audio-only analysis window.");
    }

    const signals = [AbortSignal.timeout(30 * 60_000), input.signal, this.options.shutdownSignal];
    const signal = AbortSignal.any(signals.filter((value): value is AbortSignal => value !== undefined));
    signal.throwIfAborted();
    const wholeSource = windows.length === 1 && seconds === source.durationSec;
    const representations = await this.provider.listAudio({ videoId: source.videoId, language, signal });
    signal.throwIfAborted();
    const representation = representations.filter(rep =>
      rep.kind === "audio" && (rep.container === "m4a" || rep.container === "webm") &&
      Number.isFinite(rep.bitrateKbps) && rep.bitrateKbps >= 16 && rep.bitrateKbps <= 128 &&
      seconds * rep.bitrateKbps * 125 <= maxAudioBytes &&
      (rep.seekable === true || wholeSource) &&
      (!rep.language || language === "auto" || rep.language === language)
    ).sort((a, b) => Number(b.language === language) - Number(a.language === language) ||
      Math.abs(a.bitrateKbps - 64) - Math.abs(b.bitrateKbps - 64) ||
      Number(b.container === "m4a") - Number(a.container === "m4a"))[0];
    if (!representation) throw new Error("No compatible audio-only representation is available.");

    const format = representation.container === "m4a" ? "mov" : "matroska";
    const results: TranscriptInterval[] = [];
    let remaining = maxAudioBytes;
    let elapsed = 0;
    for (const window of windows) {
      signal.throwIfAborted();
      const { startSec, endSec } = window;
      const duration = endSec - startSec;
      const budget = Math.min(remaining, Math.ceil(duration * representation.bitrateKbps * 125 * 1.5) + 256 * 1024);
      if (budget <= 0) throw new Error("Audio download exceeds its total byte budget.");
      const directory = await mkdtemp(join(this.options.tempRoot ?? tmpdir(), "virality-youtube-audio-"));
      const path = join(directory, "excerpt");
      try {
        const excerpt = await this.provider.openAudio({
          videoId: source.videoId, representationId: representation.id, startSec, endSec, maxBytes: budget, signal
        });
        if (excerpt.startSec !== startSec || excerpt.endSec !== endSec || signal.aborted) {
          await excerpt.body.cancel().catch(() => {});
          signal.throwIfAborted();
          throw new Error("Audio provider did not honor the requested time interval.");
        }
        await pipeline(
          Readable.fromWeb(excerpt.body as NodeReadableStream<Uint8Array>), capBytes(budget),
          createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal }
        );
        remaining -= (await stat(path)).size;
        await verifyAudioExcerpt(path, format, duration, signal);
        const raw = await this.speech.transcribeExcerpt({
          sourceId, path, inputFormat: format, language, sourceStartSec: startSec, sourceEndSec: endSec, signal,
          onProgress: input.onProgress ? (fraction) => input.onProgress!((elapsed + duration * fraction) / seconds) : undefined
        });
        signal.throwIfAborted();
        const sorted = raw.map(cue => {
          if (!Number.isFinite(cue.startSec) || !Number.isFinite(cue.endSec) || cue.endSec <= cue.startSec || !cue.text.trim() ||
              cue.startSec < startSec - 1 || cue.endSec > endSec + 1) throw new Error("Invalid timed speech from audio excerpt.");
          return { startSec: Math.max(startSec, cue.startSec), endSec: Math.min(endSec, cue.endSec), text: cue.text.trim() };
        }).filter(cue => cue.endSec > cue.startSec)
          .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
        const cues: TranscriptCue[] = [];
        for (const cue of sorted) {
          if (cue.startSec >= (cues.at(-1)?.endSec ?? startSec)) cues.push(cue);
        }
        results.push({ ...window, cues });
        elapsed += duration;
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
    return results;
  }
}

async function verifyAudioExcerpt(path: string, format: SourceContainer, duration: number, signal: AbortSignal) {
  const { stdout } = await audioExec("ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", "-f", format,
    ...(format === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
    "-show_entries", "format=start_time,duration:stream=codec_type,codec_name", "-of", "json", "-i", path
  ], { signal, timeout: DEFAULT_PROBE_TIMEOUT_MS, maxBuffer: MAX_PROBE_STDOUT_BYTES });
  const info = JSON.parse(stdout) as {
    format?: { start_time?: string; duration?: string }; streams?: Array<{ codec_type?: string; codec_name?: string }>
  };
  const start = Number(info.format?.start_time);
  const seconds = Number(info.format?.duration);
  const codec = info.streams?.[0]?.codec_name;
  if (info.streams?.length !== 1 || info.streams[0]?.codec_type !== "audio" ||
      (format === "mov" ? codec !== "aac" : codec !== "opus" && codec !== "vorbis") ||
      !Number.isFinite(start) || Math.abs(start) > 0.1 ||
      !Number.isFinite(seconds) || Math.abs(seconds - duration) > 0.25) {
    throw new Error("Expected a seekable, correctly timed audio-only excerpt.");
  }
}

interface MomentTrackWindow {
  startSec: number;
  endSec: number;
  range: TrackRange;
}

export type YouTubeMomentFormat = {
  id: string;
  windows: readonly MomentTrackWindow[];
  language?: string;
  isDefault?: boolean;
} & (
  { kind: "video" | "combined"; width: number; height: number } | { kind: "audio" }
);

export interface YouTubeMomentProvider {
  /** Resolve current formats and trustworthy range/timeline indexes; never fetch media here. */
  resolveFormats(input: {
    videoId: string;
    startSec: number;
    endSec: number;
    desiredResolution?: SegmentResolution;
    signal: AbortSignal;
  }): Promise<{ videoId: string; formats: readonly YouTubeMomentFormat[] } | null>;
}

const maxKeyframeContextSec = 6;
const maxMomentInputBytes = 64 * 1024 ** 2;

type MomentWindowRequest = { startSec: number; endSec: number; desiredResolution: SegmentResolution; language: string };

export function selectYouTubeMomentTracks(
  formats: readonly YouTubeMomentFormat[], input: MomentWindowRequest
): IndexedWindow {
  const videoFormats = formats.filter(format => format.kind !== "audio" &&
    matchesResolution(format.width, format.height, input.desiredResolution));
  if (!formats.length) throw new SegmentError("formats_unavailable", "Video formats are unavailable. Upload the source to continue.");
  if (!videoFormats.length) {
    throw new SegmentError("resolution_unavailable",
      input.desiredResolution === 2160
        ? "No 4K source format is available. Explicitly choose a lower quality or upload a 4K original."
        : "No source format meets this quality. Explicitly choose a lower quality or upload the source.");
  }

  const audios = formats.filter(format => format.kind === "audio");
  const validWindows = (format: YouTubeMomentFormat) => format.windows.filter(window =>
    Number.isFinite(window.startSec) && Number.isFinite(window.endSec) && window.startSec >= 0 &&
    window.startSec <= input.startSec && window.startSec >= input.startSec - maxKeyframeContextSec &&
    window.endSec >= input.endSec && window.endSec <= input.endSec + maxKeyframeContextSec &&
    window.endSec > window.startSec && window.endSec - window.startSec <= MAX_WINDOW_SECONDS
  );
  function languageRank(format: YouTubeMomentFormat) {
    const preferred = input.language.toLowerCase();
    const actual = format.language?.toLowerCase();
    if (actual && preferred !== "auto") {
      if (actual === preferred) return 4;
      if (actual.split("-")[0] === preferred.split("-")[0]) return 3;
    }
    return format.isDefault ? 2 : !actual ? 1 : 0;
  }

  const candidates: Array<{ window: IndexedWindow; languageRank: number; separate: boolean; pixels: number; bytes: number }> = [];
  for (const format of videoFormats) {
    if (format.kind === "audio") continue;
    for (const video of validWindows(format)) {
      const base = {
        startSec: video.startSec, endSec: video.endSec, resolution: input.desiredResolution,
        dimensions: { width: format.width, height: format.height }
      };
      const pixels = format.width * format.height;
      if (format.kind === "combined") {
        candidates.push({
          window: { ...base, combined: video.range, selection: { combinedFormatId: format.id } },
          separate: false, languageRank: languageRank(format), pixels, bytes: video.range.length
        });
      } else {
        for (const track of audios) {
          const audio = validWindows(track).find(audio => audio.startSec === video.startSec && audio.endSec === video.endSec);
          if (!audio) continue;
          candidates.push({
            window: {
              ...base, video: video.range, audio: audio.range,
              selection: { videoFormatId: format.id, audioFormatId: track.id }
            },
            separate: true, languageRank: languageRank(track), pixels, bytes: video.range.length + audio.range.length
          });
        }
      }
    }
  }
  const match = candidates.sort((a, b) =>
    b.languageRank - a.languageRank || Number(b.separate) - Number(a.separate) || a.pixels - b.pixels ||
    (a.window.endSec - a.window.startSec) - (b.window.endSec - b.window.startSec) || a.bytes - b.bytes
  )[0];
  if (match) return match.window;
  if (!audios.length && videoFormats.every(format => format.kind !== "combined")) {
    throw new SegmentError("audio_unavailable", "No audio track is available for this source. Upload the original instead.");
  }
  throw new SegmentError("window_unavailable",
    "No verified seek window aligns video and audio. Choose another interval, explicitly lower the quality, or upload the original.");
}

export function createNodeYouTubeMomentSource(options: {
  tempRoot?: string;
  provider: YouTubeMomentProvider;
  resolveAuthorizedSource: ReturnType<typeof makeAuthorizedYouTubeSourceLookup>;
  allowOrigin: (url: URL) => boolean;
  shutdownSignal?: AbortSignal;
  retryInterrupted?: boolean;
  maxConcurrentRequests?: 1 | 2;
}) {
  return async (input: {
    sourceId: string;
    accountId: string;
    workspaceId: string;
    videoId: string;
    startSec: number;
    endSec: number;
    desiredResolution?: SegmentResolution;
    language?: string;
    maxInputBytes?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    tempRoot?: string;
    lockFds?: readonly number[];
    onTransferRetry?: () => Promise<void>;
  }) => {
    const fetchSegment = createYouTubeSegmentFetcher({
      tempRoot: input.tempRoot ?? options.tempRoot ?? tmpdir(),
      maxConcurrentRequests: options.maxConcurrentRequests,
      allowOrigin: options.allowOrigin,
      lookupAuthorizedSource: async (request, signal) => {
        const source = await options.resolveAuthorizedSource({
          sourceId: input.sourceId, accountId: request.accountId, workspaceId: request.workspaceId
        });
        signal.throwIfAborted();
        if (!source || source.videoId !== request.videoId) return null;
        if (!Number.isFinite(source.durationSec) || request.endSec > source.durationSec) {
          throw new SegmentError("invalid_request", "The selected moment is outside the source video.");
        }
        const startSec = Math.max(0, request.startSec - 3);
        const endSec = Math.min(source.durationSec, request.endSec + 3);
        if (endSec - startSec > MAX_WINDOW_SECONDS) {
          throw new SegmentError("window_unavailable", "The padded interval is too long. Pick a shorter clip or upload the source.");
        }
        let current = null;
        try {
          current = await options.provider.resolveFormats({ videoId: source.videoId, startSec, endSec, desiredResolution: request.desiredResolution, signal });
        } catch {
          signal.throwIfAborted();
        }
        signal.throwIfAborted();
        if (!current || current.videoId !== source.videoId || !Array.isArray(current.formats)) {
          throw new SegmentError("formats_unavailable", "Current source formats could not be verified. Upload the original to continue.");
        }
        const formats = current.formats.map((format: YouTubeMomentFormat) => ({
          ...format,
          windows: format.windows.filter(window =>
            window.endSec <= source.durationSec && (window.startSec > 0 || window.endSec < source.durationSec) &&
            (window.range.parts !== undefined || window.range.offset > 0 || window.range.length < window.range.objectLength))
        }));
        const selected = selectYouTubeMomentTracks(formats, {
          startSec, endSec, desiredResolution: request.desiredResolution, language: request.language ?? "auto"
        });
        const stillAuthorized = await options.resolveAuthorizedSource({
          sourceId: input.sourceId, accountId: request.accountId, workspaceId: request.workspaceId
        });
        signal.throwIfAborted();
        if (stillAuthorized?.videoId !== source.videoId || stillAuthorized.durationSec !== source.durationSec) return null;
        return { videoId: source.videoId, durationSec: source.durationSec, windows: [selected] };
      }
    });
    const maxInputBytes = Math.min(input.maxInputBytes ?? maxMomentInputBytes, maxMomentInputBytes);
    const timeoutMs = Math.min(input.timeoutMs ?? 30_000, 60_000);
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 ||
        !Number.isSafeInteger(maxInputBytes) || maxInputBytes <= 0) {
      throw new SegmentError("invalid_request", "Invalid segment budget.");
    }
    const deadline = performance.now() + timeoutMs;
    const jobTimeout = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([input.signal, options.shutdownSignal, jobTimeout]
      .filter((value): value is AbortSignal => value !== undefined));
    const attemptLimit = options.retryInterrupted ? 2 : 1;
    let incomingBytes = 0;
    let socketBytes = 0;
    // Reserve the range reader's documented socket buffer allowance inside
    // each attempt. Subsequent attempts spend only the original remainder.
    const margin = options.retryInterrupted ? RANGE_READ_BUFFER_BYTES : 0;
    for (let attempt = 0; attempt < attemptLimit; attempt++) {
      const remaining = maxInputBytes - socketBytes - margin;
      const remainingMs = Math.ceil(deadline - performance.now());
      if (remaining <= 0) throw new SegmentError("budget_exceeded", "Segment exhausted its original byte budget. Upload the source.", { incomingBytes, socketBytes });
      if (remainingMs <= 0) throw new SegmentError("timed_out", "Segment exhausted its original deadline.", { incomingBytes, socketBytes });
      try {
        const fetched = await fetchSegment({
          ...input, desiredResolution: input.desiredResolution ?? 1080, signal,
          maxInputBytes: remaining, timeoutMs: remainingMs
        });
        return { ...fetched, incomingBytes: incomingBytes + fetched.incomingBytes, socketBytes: socketBytes + fetched.socketBytes };
      } catch (error) {
        if (!(error instanceof SegmentError)) throw error;
        incomingBytes += error.incomingBytes;
        socketBytes += error.socketBytes;
        if (jobTimeout.aborted && signal.reason === jobTimeout.reason) {
          throw new SegmentError("timed_out", "Segment exhausted its original deadline.", { incomingBytes, socketBytes });
        }
        if (error.code !== "transfer_failed" || attempt + 1 >= attemptLimit ||
            signal.aborted || maxInputBytes - socketBytes <= margin || performance.now() >= deadline) {
          throw new SegmentError(error.code, error.message, { incomingBytes, socketBytes });
        }
        await input.onTransferRetry?.();
      }
    }
    throw new SegmentError("transfer_failed", "Segment transfer failed.", { incomingBytes, socketBytes });
  };
}
