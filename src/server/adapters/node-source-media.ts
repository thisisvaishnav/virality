import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, openAsBlob } from "node:fs";
import { lstat, mkdir, mkdtemp, opendir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { extractYouTubeVideoId } from "../../shared/youtube.js";
import { fetchYouTubeVideoInfo } from "../../../engine/src/youtube.js";
import type {
  MediaUploadInput,
  MediaUploadPort,
  MediaUploadResult,
  TranscriptCue,
  YouTubeMetadataPort,
  YouTubeMetadataResult
} from "./ports.js";

const MEDIA_KEY = /^media:([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]);
const DEFAULT_UPLOAD_BYTES = 50 * 1024 * 1024;
const DEFAULT_PROBE_TIMEOUT_MS = 15_000;
const DEFAULT_METADATA_TIMEOUT_MS = 10_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 90_000;
const MAX_PROBE_STDOUT_BYTES = 16_384;
const MAX_DURATION_SEC = 24 * 60 * 60;

export type SourceContainer = "mov" | "matroska";

const MANUAL_UPLOAD = "Upload a copy you are authorized to use instead.";
const YOUTUBE_UNAVAILABLE = "YouTube metadata is unavailable. " + MANUAL_UPLOAD;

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
    const key = `media:${randomUUID()}`;
    const destination = this.pathFor(key);
    const output = createWriteStream(destination, { flags: "wx", mode: 0o600 });
    let created = false;
    output.once("open", () => { created = true; });
    try {
      await pipeline(Readable.from(readBlob(file)), capBytes(maxBytes), output);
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

function capBytes(maxBytes: number): Transform {
  let size = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > maxBytes) {
        done(new Error("Media exceeds its byte limit."));
      } else {
        done(null, chunk);
      }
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
  const header = Buffer.from(await blob.slice(0, 4096).arrayBuffer());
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
}

export class NodeMediaUploadAdapter implements MediaUploadPort {
  readonly maxBytes: number;
  private readonly timeoutMs: number;
  private readonly ffprobePath: string;

  constructor(private readonly storage: FileSourceMediaStorage, options: NodeMediaUploadOptions = {}) {
    this.maxBytes = positiveLimit(options.maxBytes ?? DEFAULT_UPLOAD_BYTES, "upload byte cap");
    this.timeoutMs = positiveLimit(options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS, "probe timeout");
    this.ffprobePath = options.ffprobePath ?? "ffprobe";
  }

  async inspectUpload(input: MediaUploadInput): Promise<MediaUploadResult> {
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
      const durationSec = await probeDuration(this.ffprobePath, this.storage.pathFor(key), format, this.timeoutMs);
      const title = input.fileName.split(/[\\/]/).pop()
        ?.replace(/\.[^.]+$/, "").replace(/[\p{Cc}]/gu, "").trim().slice(0, 255) || "Uploaded video";
      return { ok: true, title, durationSec, filePath: key };
    } catch {
      if (key) await this.storage.remove(key);
      return { ok: false, code: "invalid_file", reason: "The uploaded video could not be read." };
    }
  }

  exists(filePath: string): Promise<boolean> {
    return this.storage.exists(filePath);
  }

  remove(filePath: string): Promise<void> {
    return this.storage.remove(filePath);
  }
}

function parseYouTubeId(input: string): string | null {
  const trimmed = input.trim();
  if (VIDEO_ID.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" || !YOUTUBE_HOSTS.has(url.hostname) ||
        url.username || url.password || url.port) return null;
    const id = extractYouTubeVideoId(trimmed);
    return id && VIDEO_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

function durationFromIso(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parts = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value);
  if (!parts) return null;
  const elapsed = Number(parts[1] ?? 0) * 86_400 + Number(parts[2] ?? 0) * 3600 +
    Number(parts[3] ?? 0) * 60 + Number(parts[4] ?? 0);
  return Number.isFinite(elapsed) && elapsed > 0 && elapsed <= MAX_DURATION_SEC ? Math.ceil(elapsed) : null;
}

interface DownloadedVideo {
  blob: Blob;
  dispose?(): Promise<void>;
}

type YouTubeDownloader = (
  videoId: string,
  limits: { maxBytes: number; timeoutMs: number }
) => Promise<Blob | DownloadedVideo>;

export interface NodeYouTubeMetadataOptions {
  apiKey?: string;
  fetcher?: typeof fetch;
  captionFetcher?: typeof fetch;
  enableCaptionLookup?: boolean;
  enableYtdlp?: boolean;
  youtubeDownloadPermission?: boolean;
  permittedVideoIds?: ReadonlySet<string>;
  mediaUpload?: MediaUploadPort;
  downloader?: YouTubeDownloader;
  ytdlpPath?: string;
  timeoutMs?: number;
  downloadTimeoutMs?: number;
}

async function downloadWithYtDlp(
  videoId: string,
  limits: { maxBytes: number; timeoutMs: number },
  executable: string
): Promise<DownloadedVideo> {
  const dir = await mkdtemp(join(tmpdir(), "virality-yt-"));
  const outputPath = join(dir, "source.mp4");
  try {
    const child = spawn(executable, [
      "--ignore-config", "--no-cookies", "--no-cookies-from-browser",
      "--no-playlist", "--no-cache-dir", "--xff", "never", "--no-progress",
      "--no-part", "--retries", "0", "--socket-timeout", "15",
      "--max-filesize", String(limits.maxBytes),
      "--format", "best[ext=mp4][protocol=https][vcodec!=none][acodec!=none]",
      "--output", "-", "--", `https://www.youtube.com/watch?v=${videoId}`
    ], {
      cwd: dir,
      env: { PATH: process.env.PATH, HOME: dir, LANG: "C", XDG_CONFIG_HOME: dir },
      stdio: ["ignore", "pipe", "ignore"]
    });
    const done = childExit(child, limits.timeoutMs);
    const copy = pipeline(
      child.stdout,
      capBytes(limits.maxBytes),
      createWriteStream(outputPath, { flags: "wx", mode: 0o600 })
    ).catch((error: unknown) => {
      child.kill("SIGKILL");
      throw error;
    });
    // Settle the stream and subprocess before inspecting or removing the temporary path.
    const results = await Promise.allSettled([done, copy]);
    if (results.some((result) => result.status === "rejected")) {
      throw new Error("YouTube download failed.");
    }
    const info = await stat(outputPath);
    if (!info.isFile() || info.size <= 0 || info.size > limits.maxBytes) {
      throw new Error("Downloaded video is empty or too large.");
    }
    return {
      blob: await openAsBlob(outputPath, { type: "video/mp4" }),
      dispose: async () => { await rm(dir, { recursive: true, force: true }); }
    };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

export class NodeYouTubeMetadataAdapter implements YouTubeMetadataPort {
  private readonly timeoutMs: number;
  private readonly downloadTimeoutMs: number;

  constructor(private readonly options: NodeYouTubeMetadataOptions = {}) {
    this.timeoutMs = positiveLimit(options.timeoutMs ?? DEFAULT_METADATA_TIMEOUT_MS, "metadata timeout");
    this.downloadTimeoutMs = positiveLimit(options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS, "download timeout");
  }

  async inspectUrl(input: string): Promise<YouTubeMetadataResult> {
    const videoId = parseYouTubeId(input);
    if (!videoId) return { ok: false, code: "invalid_url", reason: "Enter a valid HTTPS YouTube URL." };
    const apiKey = this.options.apiKey?.trim();
    const unavailable = { ok: false, code: "metadata_unavailable", reason: YOUTUBE_UNAVAILABLE } as const;
    if (!apiKey) return unavailable;
    try {
      const url = new URL("https://youtube.googleapis.com/youtube/v3/videos");
      url.searchParams.set("part", "snippet,contentDetails");
      url.searchParams.set("id", videoId);
      url.searchParams.set("key", apiKey);
      const response = await (this.options.fetcher ?? fetch)(url, {
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs)
      });
      if (!response.ok) return unavailable;
      const data = await response.json() as {
        items?: Array<{ id?: string; snippet?: { title?: string }; contentDetails?: { duration?: string } }>;
      };
      const video = data.items?.find((candidate) => candidate.id === videoId);
      const title = typeof video?.snippet?.title === "string" ? video.snippet.title.trim().slice(0, 512) : "";
      const durationSec = durationFromIso(video?.contentDetails?.duration);
      if (!title || durationSec === null) return unavailable;
      return { ok: true, videoId, title, durationSec, thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` };
    } catch {
      return unavailable;
    }
  }

  async captions(videoId: string, language: string): Promise<TranscriptCue[]> {
    const o = this.options;
    if (!o.enableCaptionLookup || !o.youtubeDownloadPermission ||
        !VIDEO_ID.test(videoId) || !o.permittedVideoIds?.has(videoId)) return [];

    // The prototype's parser is reused. Only a fixed origin and this approved
    // video are reachable; no redirects, cookies, auth or browser impersonation.
    const guardedFetch: typeof fetch = async (target, init) => {
      const url = new URL(target instanceof Request ? target.url : String(target));
      const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
      const requestedVideo =
        (url.pathname === "/watch" || url.pathname === "/api/timedtext")
          ? url.searchParams.get("v") === videoId
          : url.pathname === "/oembed" && url.searchParams.get("url") === watchUrl;
      if (url.origin !== "https://www.youtube.com" || url.username || url.password || !requestedVideo) {
        return new Response(null, { status: 403 });
      }
      const response = await (o.captionFetcher ?? fetch)(url, { redirect: "error", signal: init?.signal });
      if (!response.ok || !response.body) return new Response(null, { status: response.status });
      const reader = response.body.getReader();
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let size = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 4 * 1024 * 1024) {
          await reader.cancel();
          return new Response(null, { status: 413 });
        }
        chunks.push(new Uint8Array(value));
      }
      return new Response(new Blob(chunks));
    };
    const result = await fetchYouTubeVideoInfo(videoId, { language, fetchImpl: guardedFetch, timeoutMs: this.timeoutMs });
    return result.ok ? result.cues.slice(0, 10_000) : [];
  }

  async acquire(videoId: string): Promise<MediaUploadResult> {
    const { enableYtdlp, youtubeDownloadPermission, permittedVideoIds, mediaUpload, downloader, ytdlpPath } = this.options;
    const rejected = { ok: false, code: "invalid_file", reason: MANUAL_UPLOAD } as const;
    if (!enableYtdlp || !youtubeDownloadPermission || !mediaUpload ||
        !VIDEO_ID.test(videoId) || !permittedVideoIds?.has(videoId)) {
      return rejected;
    }

    const limits = {
      maxBytes: mediaUpload.maxBytes ?? DEFAULT_UPLOAD_BYTES,
      timeoutMs: this.downloadTimeoutMs
    };
    let downloaded: DownloadedVideo | undefined;
    let stored: MediaUploadResult = rejected;
    try {
      const result = downloader
        ? await downloader(videoId, limits)
        : await downloadWithYtDlp(videoId, limits, ytdlpPath ?? "yt-dlp");
      downloaded = result instanceof Blob ? { blob: result } : result;
      const { blob } = downloaded;
      if (blob.size > 0 && blob.size <= limits.maxBytes) {
        stored = await mediaUpload.inspectUpload({
          file: blob, fileName: `${videoId}.mp4`, mimeType: blob.type || "video/mp4", sizeBytes: blob.size
        });
      }
    } catch {
      stored = rejected;
    }

    try {
      await downloaded?.dispose?.();
    } catch {
      if (stored.ok) await mediaUpload.remove?.(stored.filePath).catch(() => {});
      return rejected;
    }
    return stored.ok ? stored : rejected;
  }
}
