import { execFile, spawn } from "node:child_process";
import { createWriteStream, openAsBlob } from "node:fs";
import { mkdtemp, rm, stat, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { extractYouTubeVideoId } from "../../shared/youtube.js";
import { classifyDiscoveryFailure } from "./media-provider-failure.js";
import { NativeJobLimiter } from "./native-job-limiter.js";
import { runLockedMediaCommand } from "./native-render-files.js";
import { FileSourceMediaStorage, NodeMediaUploadAdapter } from "./node-source-media.js";
import type { MediaUploadResult, YouTubeMetadataPort, YouTubeMetadataResult } from "./ports.js";

const exec = promisify(execFile);
export const YOUTUBE_IMPORT_MAX_BYTES = 1024 ** 3;
export const YOUTUBE_IMPORT_TIMEOUT_MS = 10 * 60_000;
const formatSelector = "bv[ext=mp4][height<=1080]+ba[ext=m4a]/b[ext=mp4][height<=1080]";
const trackSchema = z.object({
  format_id: z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/u),
  ext: z.enum(["mp4", "m4a"]), vcodec: z.string(), acodec: z.string(),
  height: z.number().int().positive().max(1080).nullable().optional(),
  has_drm: z.boolean().nullable().optional(), filesize: z.number().nonnegative().nullable().optional()
});
const metadataSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{11}$/u), title: z.string().trim().min(1),
  duration: z.number().positive().max(14_400),
  availability: z.enum(["public", "unlisted"]).optional(),
  live_status: z.enum(["not_live", "was_live"]).optional(),
  is_live: z.literal(false).optional(), has_drm: z.literal(false).nullable().optional(),
  requested_formats: z.array(trackSchema).min(1).max(2).optional()
}).passthrough();
type Metadata = z.infer<typeof metadataSchema>;
type Track = z.infer<typeof trackSchema>;

function canonicalUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    const id = extractYouTubeVideoId(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        !id || !/^[a-zA-Z0-9_-]{11}$/u.test(id)) return null;
    return `https://www.youtube.com/watch?v=${id}`;
  } catch { return null; }
}

export interface NodeYouTubeImportOptions {
  binary: string;
  denoPath?: string;
  storage: FileSourceMediaStorage;
  tempRoot?: string;
  maxBytes?: number;
  timeoutMs?: number;
  shutdownSignal?: AbortSignal;
}

/** yt-dlp owns provider interoperability; FFmpeg only ever sees bounded local files. */
export class NodeYouTubeMetadataAdapter implements YouTubeMetadataPort {
  private active = false;
  private readonly metadataBudget = new NativeJobLimiter(4);
  private readonly maxBytes: number;
  private readonly timeoutMs: number;

  constructor(private readonly options: NodeYouTubeImportOptions) {
    if (!isAbsolute(options.binary) || (options.denoPath && !isAbsolute(options.denoPath))) {
      throw new Error("YouTube acquisition executable paths must be absolute.");
    }
    this.maxBytes = options.maxBytes ?? YOUTUBE_IMPORT_MAX_BYTES;
    this.timeoutMs = options.timeoutMs ?? YOUTUBE_IMPORT_TIMEOUT_MS;
    if (!Number.isSafeInteger(this.maxBytes) || this.maxBytes <= 0 || this.maxBytes > YOUTUBE_IMPORT_MAX_BYTES ||
        !Number.isSafeInteger(this.timeoutMs) || this.timeoutMs <= 0 || this.timeoutMs > YOUTUBE_IMPORT_TIMEOUT_MS) {
      throw new Error("Invalid YouTube acquisition limits.");
    }
  }

  private signal(request?: AbortSignal, timeoutMs = this.timeoutMs) {
    return AbortSignal.any([AbortSignal.timeout(timeoutMs),
      ...(request ? [request] : []), ...(this.options.shutdownSignal ? [this.options.shutdownSignal] : [])]);
  }

  private args() {
    return ["--ignore-config", "--no-plugin-dirs", "--no-remote-components", "--no-playlist", "--no-cache-dir", "--no-progress",
      "--no-js-runtimes", ...(this.options.denoPath ? ["--js-runtimes", `deno:${this.options.denoPath}`] : []),
      "--socket-timeout", "10", "--retries", "1", "--fragment-retries", "1", "--extractor-retries", "1"];
  }

  private async discover(url: string, signal: AbortSignal): Promise<{ metadata: Metadata; tracks: Track[] }> {
    return this.metadataBudget.run(async () => {
      const { stdout } = await exec(this.options.binary, [...this.args(), "--skip-download",
        "--print", "%(.{id,title,duration,availability,live_status,is_live,has_drm,format_id,ext,vcodec,acodec,height,filesize})j",
        "--print", "%(requested_formats.:.{format_id,ext,vcodec,acodec,height,filesize,has_drm})j",
        "--format", formatSelector, "--", url], { signal, maxBuffer: 2 * 1024 ** 2 });
      const lines = stdout.trim().split("\n");
      if (lines.length !== 2) throw new Error("Invalid provider metadata response.");
      const selected = lines[1] === "NA" ? undefined : JSON.parse(lines[1]!);
      const metadata = metadataSchema.parse({ ...JSON.parse(lines[0]!),
        ...(selected ? { requested_formats: selected } : {}) });
      if (metadata.id !== extractYouTubeVideoId(url)) throw new Error("Mismatched source identity.");
      const tracks = metadata.requested_formats ?? [trackSchema.parse(metadata)];
      if (tracks.some(t => t.has_drm) || !tracks.some(t => t.vcodec !== "none") ||
          !tracks.some(t => t.acodec !== "none") ||
          tracks.reduce((bytes, t) => bytes + (t.filesize ?? 0), 0) > this.maxBytes) {
        throw new Error("Unsupported public media tracks.");
      }
      return { metadata, tracks };
    }, signal);
  }

  async inspectUrl(raw: string): Promise<YouTubeMetadataResult> {
    const url = canonicalUrl(raw);
    if (!url) return { ok: false, code: "invalid_url", reason: "Enter a valid HTTPS YouTube video link." };
    try {
      const { metadata } = await this.discover(url, this.signal(undefined, 30_000));
      return { ok: true, videoId: metadata.id, title: metadata.title.slice(0, 255),
        durationSec: Math.ceil(metadata.duration), thumbnailUrl: `https://i.ytimg.com/vi/${metadata.id}/hqdefault.jpg` };
    } catch (error) {
      const failure = classifyDiscoveryFailure(error);
      return { ok: false, code: failure.code, reason: failure.message };
    }
  }

  private async download(url: string, track: Track, destination: string, budget: { bytes: number; max: number }, signal: AbortSignal) {
    signal.throwIfAborted();
    const child = spawn(this.options.binary, [...this.args(), "--downloader", "native", "--no-part",
      "--format", track.format_id, "--output", "-", "--", url], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-16_384); });
    const stop = () => { child.kill("SIGKILL"); };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    const exited = new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", code => code === 0 ? resolve() : reject({ stderr }));
    });
    const output = createWriteStream(destination, { flags: "wx", mode: 0o600 });
    const limit = new Transform({ transform(chunk: Buffer, _encoding, done) {
      budget.bytes += chunk.length;
      done(budget.bytes > budget.max ? new Error("YouTube video exceeds the import size limit.") : null, chunk);
    } });
    const streamed = pipeline(child.stdout, limit, output, { signal }).catch(error => { stop(); throw error; });
    try {
      const results = await Promise.allSettled([streamed, exited]);
      for (const result of results) if (result.status === "rejected") throw result.reason;
    } finally { signal.removeEventListener("abort", stop); stop(); }
  }

  async acquireMedia(videoId: string, requestSignal?: AbortSignal): Promise<MediaUploadResult> {
    const invalid = { ok: false, code: "invalid_file", reason: "The YouTube video could not be imported. Try again or upload the original." } as const;
    if (!/^[a-zA-Z0-9_-]{11}$/u.test(videoId)) return invalid;
    if (this.active) return { ok: false, code: "original_busy", reason: "Another YouTube video is importing. Try again shortly." };
    this.active = true;
    let scratch: string | undefined;
    try {
      const signal = this.signal(requestSignal);
      const url = `https://www.youtube.com/watch?v=${videoId}`;
      const { metadata, tracks } = await this.discover(url, signal);
      const disk = await statfs(this.options.tempRoot ?? tmpdir(), { bigint: true });
      if (disk.bavail * disk.bsize < BigInt(3 * this.maxBytes + 1024 ** 3)) {
        return { ok: false, code: "insufficient_storage", reason: "The media worker needs more disk space for this import." };
      }
      scratch = await mkdtemp(join(this.options.tempRoot ?? tmpdir(), "virality-youtube-"));
      const budget = { bytes: 0, max: this.maxBytes };
      const paths: string[] = [];
      for (const [index, track] of tracks.entries()) {
        const path = join(scratch, `track-${index}.mp4`);
        await this.download(url, track, path, budget, signal);
        if (!(await stat(path)).size) throw new Error("Empty media track.");
        paths.push(path);
      }
      const output = join(scratch, "source.mp4");
      const videoIndex = tracks.findIndex(t => t.vcodec !== "none");
      const audioIndex = tracks.findIndex(t => t.acodec !== "none");
      await runLockedMediaCommand("ffmpeg", ["-v", "error", "-nostdin", "-n",
        ...paths.flatMap(path => ["-protocol_whitelist", "file", "-f", "mov", "-enable_drefs", "0", "-use_absolute_path", "0", "-i", path]),
        "-map", `${videoIndex}:v:0`, "-map", `${audioIndex}:a:0`, "-c", "copy", "-map_metadata", "-1",
        "-fs", String(this.maxBytes + 1), "-movflags", "+faststart", output
      ], { signal, timeoutMs: 60_000, maxBuffer: 4096 });
      const file = await openAsBlob(output);
      if (file.size > this.maxBytes) return { ...invalid, reason: "This YouTube video exceeds the 1 GiB import limit. Upload a smaller original." };
      signal.throwIfAborted();
      const upload = new NodeMediaUploadAdapter(this.options.storage, { maxOriginalBytes: this.maxBytes });
      const stored = await upload.inspectUpload({ sizeBytes: file.size, mimeType: "video/mp4", fileName: metadata.title + ".mp4",
        original: { body: file.stream(), signal } });
      if (stored.ok && (signal.aborted || Math.abs(stored.durationSec - Math.ceil(metadata.duration)) > 2)) {
        await this.options.storage.remove(stored.filePath);
        return invalid;
      }
      return stored;
    } catch (error) {
      if ((error as Error)?.message?.includes("import size limit")) {
        return { ...invalid, reason: "This YouTube video exceeds the 1 GiB import limit. Upload a smaller original." };
      }
      return invalid;
    } finally {
      try { if (scratch) await rm(scratch, { recursive: true, force: true }); }
      finally { this.active = false; }
    }
  }
}
