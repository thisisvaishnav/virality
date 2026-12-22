import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { mkdtemp, open, readFile, rm, stat, statfs, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { createYouTubeTransferProxy } from "./youtube-transfer-proxy.js";
import { extractYouTubeVideoId } from "../../shared/youtube.js";
import { NativeJobLimiter } from "./native-job-limiter.js";
import { classifyDiscoveryFailure, MediaProviderFailure } from "./media-provider-failure.js";
import type { SpeechToTextPort } from "./node-media-analysis.js";
import type { TranscriptInterval, YouTubeAudioTranscriptionPort, YouTubeMetadataPort, YouTubeRenderSegment } from "./ports.js";

const idPattern = /^[A-Za-z0-9_-]{11}$/u;
const metadataSchema = z.object({
  id: z.string().regex(idPattern), title: z.string().trim().min(1).max(500),
  duration: z.number().positive().max(14_400), availability: z.enum(["public", "unlisted"]),
  is_live: z.literal(false).optional(), live_status: z.enum(["not_live", "was_live"]).optional(),
  formats: z.array(z.object({ width: z.number().nullish(), height: z.number().nullish(),
    vcodec: z.string().nullish(), has_drm: z.boolean().nullish() })).max(1000)
});
type Metadata = z.infer<typeof metadataSchema>;
export interface YouTubeSectionRequest {
  videoId: string; startSec: number; endSec: number; quality: 480 | 720 | 1080 | 2160;
  signal?: AbortSignal; audioOnly?: boolean; maxBytes?: number; maxInputBytes?: number; timeoutMs?: number;
}
interface Options { binary: string; cookieFile: string; denoPath?: string; tempRoot?: string;
  shutdownSignal?: AbortSignal; speech?: SpeechToTextPort; }

/** Standard yt-dlp interoperability; neither cookies nor provider URLs leave the native process. */
export class AuthenticatedYouTubeSections implements YouTubeMetadataPort, YouTubeAudioTranscriptionPort {
  private readonly metadataBudget = new NativeJobLimiter(2);
  private readonly mediaBudget = new NativeJobLimiter(1);
  private readonly cache = new Map<string, { value: Metadata; until: number; sessionVersion: string }>();
  private readonly discoveries = new Map<string, Promise<Metadata>>();
  private accessFailure?: { failure: MediaProviderFailure; until: number; sessionVersion: string };
  constructor(private readonly options: Options) {
    if (![options.binary, options.cookieFile, ...(options.denoPath ? [options.denoPath] : [])].every(isAbsolute)) {
      throw new Error("YouTube section configuration requires absolute private paths.");
    }
  }
  private signal(request?: AbortSignal, timeout = 300_000) {
    return AbortSignal.any([AbortSignal.timeout(timeout), ...(request ? [request] : []),
      ...(this.options.shutdownSignal ? [this.options.shutdownSignal] : [])]);
  }
  private async session() {
    const file = await open(this.options.cookieFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let bytes: Buffer;
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size < 20 || info.size > 128 * 1024 || (info.mode & 0o077) !== 0 ||
          (process.getuid && ![0, process.getuid()].includes(info.uid))) throw new Error("Invalid private YouTube session file.");
      bytes = await file.readFile();
      if (bytes.length > 128 * 1024 || !bytes.toString().startsWith("# Netscape HTTP Cookie File")) throw new Error("Invalid private YouTube session file.");
      const rows = bytes.toString().split("\n").filter(line => line && (!line.startsWith("#") || line.startsWith("#HttpOnly_")));
      if (!rows.length || rows.some(line => {
        const fields = line.split("\t"); const domain = fields[0]?.replace(/^#HttpOnly_/u, "").replace(/^\./u, "").toLowerCase();
        return fields.length !== 7 || !(domain === "youtube.com" || domain?.endsWith(".youtube.com"));
      })) throw new Error("The private session must contain only YouTube cookies.");
    } finally { await file.close(); }
    const directory = await mkdtemp(join(this.options.tempRoot ?? tmpdir(), "youtube-section-"));
    const cookie = join(directory, "cookies.txt");
    try { await writeFile(cookie, bytes, { mode: 0o600, flag: "wx" }); }
    catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
    return { directory, cookie, dispose: () => rm(directory, { recursive: true, force: true }) };
  }
  async verifySessionFile(): Promise<void> { const session = await this.session(); await session.dispose(); }
  private args(cookie: string) {
    return ["--ignore-config", "--no-plugin-dirs", "--no-remote-components", "--no-cache-dir", "--no-playlist", "--no-progress",
      "--no-js-runtimes", ...(this.options.denoPath ? ["--js-runtimes", `deno:${this.options.denoPath}`] : []),
      "--socket-timeout", "15", "--retries", "0", "--fragment-retries", "0", "--cookies", cookie];
  }
  private command(binary: string, args: string[], signal: AbortSignal, maxBuffer = 1024 * 1024): Promise<string> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const child = spawn(binary, args, { shell: false, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      const parts: Buffer[] = []; let bytes = 0; let stopped = false; let stderr = "";
      const kill = () => { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* Already exited. */ } };
      const stop = () => { stopped = true; kill(); };
      signal.addEventListener("abort", stop, { once: true }); if (signal.aborted) stop();
      const cleanup = () => { signal.removeEventListener("abort", stop); kill(); };
      child.stdout.on("data", (part: Buffer) => { bytes += part.length; if (bytes > maxBuffer) stop(); else parts.push(part); });
      child.stderr.on("data", (part: Buffer) => { stderr = (stderr + part.toString("utf8")).slice(-16_384); });
      child.once("error", error => { cleanup(); reject(classifyDiscoveryFailure(error)); });
      child.once("close", code => { cleanup(); if (code !== 0 || stopped) reject(signal.aborted
        ? signal.reason : stopped ? new MediaProviderFailure("metadata_unavailable") : classifyDiscoveryFailure({ stderr }));
        else resolve(Buffer.concat(parts).toString("utf8")); });
    });
  }
  private async metadata(id: string, request?: AbortSignal, fresh = false): Promise<Metadata> {
    if (!idPattern.test(id)) throw new Error("Invalid YouTube video identifier.");
    const file = await stat(this.options.cookieFile, { bigint: true });
    const sessionVersion = `${file.dev}:${file.ino}:${file.mtimeNs}:${file.ctimeNs}:${file.size}`;
    const checkAccess = () => {
      if (this.accessFailure?.sessionVersion === sessionVersion && this.accessFailure.until > Date.now()) {
        throw this.accessFailure.failure;
      }
    };
    checkAccess();
    const cached = this.cache.get(id);
    if (!fresh && cached?.sessionVersion === sessionVersion && cached.until > Date.now()) return cached.value;
    const discoveryKey = `${sessionVersion}:${id}`;
    const existing = !fresh && this.discoveries.get(discoveryKey);
    if (existing) return existing;
    const signal = this.signal(request, 45_000);
    const discovery = this.metadataBudget.run(async () => {
      checkAccess();
      const session = await this.session();
      let proxy: Awaited<ReturnType<typeof createYouTubeTransferProxy>> | undefined;
      try {
        proxy = await createYouTubeTransferProxy({ maxBytes: 4 * 1024 ** 2, signal });
        const output = await this.command(this.options.binary, [...this.args(session.cookie), "--proxy", proxy.url, "--skip-download", "--format", "bv+ba/b",
          "--print", "%(.{id,title,duration,availability,is_live,live_status})j",
          "--print", "%(formats.:.{width,height,vcodec,has_drm})j", "--", `https://www.youtube.com/watch?v=${id}`], signal);
        const lines = output.trim().split("\n"); const raw = JSON.parse(lines[0] ?? "null");
        const value = metadataSchema.parse({ ...raw, formats: raw.formats ?? JSON.parse(lines[1] ?? "[]") });
        if (value.id !== id) throw new Error("Provider returned another video.");
        if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(id, { value, until: Date.now() + 60_000, sessionVersion }); return value;
      } catch (error) {
        this.cache.delete(id);
        const failure = classifyDiscoveryFailure(error);
        if (failure.code === "provider_access_rejected" && failure.scope === "session") {
          this.accessFailure = { failure, until: Date.now() + 30_000, sessionVersion };
        }
        throw failure;
      } finally { await proxy?.close(); await session.dispose(); }
    }, signal);
    if (!fresh) this.discoveries.set(discoveryKey, discovery);
    try { return await discovery; }
    finally { if (this.discoveries.get(discoveryKey) === discovery) this.discoveries.delete(discoveryKey); }
  }
  async inspectUrl(raw: string) {
    let id: string | null;
    try { const url = new URL(raw); id = extractYouTubeVideoId(raw);
      if (url.protocol !== "https:" || url.username || url.password || url.port || !id || !idPattern.test(id)) throw new Error(); }
    catch { return { ok: false, code: "invalid_url", reason: "Enter a valid HTTPS YouTube link." } as const; }
    try { const value = await this.metadata(id); return { ok: true, videoId: id, title: value.title,
      durationSec: Math.ceil(value.duration), thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` } as const; }
    catch (error) {
      const failure = classifyDiscoveryFailure(error);
      return { ok: false, code: failure.code, reason: failure.message } as const;
    }
  }
  async isVideoPermitted(id: string) { try { await this.metadata(id); return true; } catch { return false; } }
  async supports4k(id: string) {
    const value = await this.metadata(id);
    return value.formats.some(f => !f.has_drm && f.vcodec !== "none" && f.width && f.height &&
      Math.min(f.width, f.height) >= 2160 && Math.max(f.width, f.height) >= 3840);
  }
  async fetchSection(input: YouTubeSectionRequest): Promise<YouTubeRenderSegment> {
    const { startSec, endSec, videoId } = input;
    if (!idPattern.test(videoId) || !Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec ||
        endSec - startSec > (input.audioOnly ? 180 : 60) || ![480, 720, 1080, 2160].includes(input.quality)) throw new Error("Invalid bounded YouTube section.");
    if (input.timeoutMs !== undefined && (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs <= 0 || input.timeoutMs > 300_000)) throw new Error("Invalid section timeout.");
    const signal = this.signal(input.signal, input.timeoutMs ?? 300_000); signal.throwIfAborted();
    return this.mediaBudget.run(async () => {
      const metadata = await this.metadata(videoId, signal, true);
      if (endSec > Math.ceil(metadata.duration)) throw new Error("The section is outside the source.");
      if (input.quality === 2160 && !await this.supports4k(videoId)) throw new Error("4K requires an original 4K source.");
      const maxBytes = Math.min(input.maxBytes ?? (input.audioOnly ? 32 : 256) * 1024 ** 2, 256 * 1024 ** 2);
      if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error("Invalid section byte limit.");
      const inputLimit = input.maxInputBytes ?? (input.audioOnly ? 64 : 256) * 1024 ** 2;
      if (!Number.isSafeInteger(inputLimit) || inputLimit <= 0 || inputLimit > 512 * 1024 ** 2) throw new Error("Invalid incoming transfer limit.");
      const session = await this.session(); const path = join(session.directory, "section.mkv");
      let proxy: Awaited<ReturnType<typeof createYouTubeTransferProxy>> | undefined;
      try {
        proxy = await createYouTubeTransferProxy({ maxBytes: inputLimit, signal });
        const disk = await statfs(session.directory); if (disk.bavail * disk.bsize < maxBytes + 512 * 1024 ** 2) throw new Error("Insufficient section scratch storage.");
        const format = input.audioOnly ? "ba[ext=m4a]/ba" : input.quality === 2160
          ? "bv[width>=2160][height>=2160][width<=4096][height<=4096]+ba"
          : `bv[width<=${input.quality * 2}][height<=${input.quality * 2}]+ba/b[height<=${input.quality}]`;
        await this.command(this.options.binary, [...this.args(session.cookie), "--proxy", proxy.url,
          "--match-filters", "!is_live & !has_drm & availability=public",
          "--match-filters", "!is_live & !has_drm & availability=unlisted", "--download-sections", `*${startSec}-${endSec}`,
          "--force-keyframes-at-cuts", "--format", format, "--format-sort", `res:${input.quality}`,
          "--merge-output-format", "mkv", "--downloader-args", `ffmpeg_o:-threads 2 -filter_threads 1 -c:v libx264 -preset ultrafast -b:v ${input.quality === 2160 ? "16000k" : "6000k"} -maxrate ${input.quality === 2160 ? "20000k" : "8000k"} -bufsize ${input.quality === 2160 ? "20000k" : "8000k"} -c:a aac -fs ${maxBytes}`,
          "-o", path, "--", `https://www.youtube.com/watch?v=${videoId}`], signal);
        if (proxy.exceeded()) throw new Error("YouTube section exceeded the incoming transfer limit.");
        const size = (await stat(path)).size; if (size <= 0 || size >= maxBytes) throw new Error("Section exceeded its output budget.");
        const raw = await this.command("ffprobe", ["-v", "error", "-protocol_whitelist", "file", "-show_entries", "stream=codec_type,width,height:format=duration,format_name", "-of", "json", path], signal, 8192);
        const probe = JSON.parse(raw) as { streams?: Array<{ codec_type: string; width?: number; height?: number }>; format?: { duration: string; format_name?: string } };
        const formats = probe.format?.format_name?.split(",") ?? [];
        const inputFormat: YouTubeRenderSegment["inputFormat"] = formats.includes("matroska") ? "matroska" : "mov";
        if (!formats.includes("matroska") && !formats.includes("mov")) throw new Error("Unsupported section container.");
        const duration = Number(probe.format?.duration); const video = probe.streams?.find(s => s.codec_type === "video");
        if (!Number.isFinite(duration) || Math.abs(duration - (endSec - startSec)) > 0.35 ||
            !probe.streams?.some(s => s.codec_type === "audio") || (input.audioOnly ? Boolean(video) : !video)) throw new Error("The media does not cover the requested section.");
        if (input.quality === 2160 && (!video?.width || !video.height || Math.min(video.width, video.height) < 2160 || Math.max(video.width, video.height) < 3840)) throw new Error("4K source detail was not delivered.");
        await this.metadata(videoId, signal, true);
        return { path, inputFormat, sourceTimeAtLocalZeroSec: startSec, durationSec: duration, dispose: session.dispose };
      } catch (error) { await session.dispose(); throw error; }
      finally { await proxy?.close(); }
    }, signal);
  }
  async transcribe(input: Parameters<YouTubeAudioTranscriptionPort["transcribe"]>[0]): Promise<TranscriptInterval[]> {
    if (!this.options.speech?.transcribeExcerpt) throw new Error("Audio excerpt transcription is unavailable.");
    const signal = this.signal(input.signal, 30 * 60_000); const result: TranscriptInterval[] = [];
    if (input.windows.length > 64 || input.windows.some((w, i) => !Number.isSafeInteger(w.startSec) || !Number.isSafeInteger(w.endSec) ||
        w.startSec < (input.windows[i - 1]?.endSec ?? 0) || w.endSec <= w.startSec || w.endSec > input.source.durationSec)) throw new Error("Invalid audio analysis windows.");
    const total = input.windows.reduce((sum, w) => sum + w.endSec - w.startSec, 0); let done = 0;
    for (const window of input.windows) {
      const windowCues: TranscriptInterval["cues"] = [];
      for (let start = window.startSec; start < window.endSec; start += 180) {
        const end = Math.min(window.endSec, start + 180);
        const segment = await this.fetchSection({ videoId: input.source.videoId, startSec: start, endSec: end, quality: 480, audioOnly: true, signal });
        try {
          const cues = await this.options.speech.transcribeExcerpt({ sourceId: input.sourceId, path: segment.path, inputFormat: segment.inputFormat,
            sourceStartSec: start, sourceEndSec: end, language: input.language, signal,
            onProgress: input.onProgress ? fraction => input.onProgress!((done + (end - start) * fraction) / total) : undefined });
          windowCues.push(...cues); done += end - start;
        } finally { await segment.dispose(); }
      }
      result.push({ ...window, cues: windowCues });
    }
    return result;
  }
}
