import { spawn } from "node:child_process";
import { readFile, stat, writeFile, type FileHandle } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import { backgroundLayoutSchema } from "./background-layout.js";

import {
  framingTemplateSchema,
  getCameraRegion,
  truncateBannerToTwoLines,
  type CameraRegion
} from "../../shared/framing.js";
import { buildSceneCutWarnings, detectClipSceneCuts } from "./framing-tracker.js";
import { acquireNative4kSlot, createRenderScratch, defaultRenderScratchRoot, runLockedMediaCommand } from "./native-render-files.js";
import { NativeJobLimiter } from "./native-job-limiter.js";
import { SegmentError } from "./node-youtube-segment.js";
import type { RenderClipInput, RenderClipOutput, RenderPort, YouTubeRenderSegment, YouTubeSegmentRenderPort } from "./ports.js";

export interface NodeClipRenderOptions {
  resolveSource(input: {
    sourceId: string;
    accountId?: string;
    workspaceId?: string;
  }): Promise<{ path: string; durationSec: number; inputFormat: "mov" | "matroska" }>;
  youtube?: YouTubeSegmentRenderPort;
  shutdownSignal?: AbortSignal;
  scratchRoot?: string;
  host4kRoot?: string;
  maxConcurrent4k?: number;
  ffmpegPath?: string;
  ffmpegThreads?: number;
  maxOutputBytes?: number;
  timeoutMs?: number;
  maxConcurrent?: number;
  allow8k?: boolean;
  allow4kExport?: boolean;
}

export function nativeFfmpegThreads(value: string | undefined): number {
  if (value === undefined || value === "") return 2;
  if (!/^[1-4]$/u.test(value)) throw new Error("VIRALITY_FFMPEG_THREADS must be an integer from 1 to 4.");
  return Number(value);
}

const MAX_CUE_COUNT = 500;
const MAX_CUE_TEXT = 1_000;
const MAX_CLIP_SECONDS = 180;
const MAX_WAITING = 32;
const MAX_8K_INPUT_PIXELS = 36_000_000;
const MAX_8K_INPUT_EDGE = 8192;
const DCI_4K_PIXELS = 4096 * 2160;

interface OriginalVideoTrack {
  index: number;
  width: number;
  height: number;
  disposition?: { default?: number };
  avg_frame_rate?: string;
  r_frame_rate?: string;
  sample_aspect_ratio?: string;
  side_data_list?: Array<{ rotation?: number }>;
}

export function selectOriginalVideoTrack(streams: readonly OriginalVideoTrack[], maxPixels = MAX_8K_INPUT_PIXELS): OriginalVideoTrack | undefined {
  return streams.filter(({ index, width, height }) =>
    Number.isSafeInteger(index) && index >= 0 &&
    [width, height].every(edge => Number.isSafeInteger(edge) && edge > 0 && edge <= MAX_8K_INPUT_EDGE) &&
    width * height <= maxPixels
  ).sort((a, b) => b.width * b.height - a.width * a.height ||
    Number(b.disposition?.default === 1) - Number(a.disposition?.default === 1) || a.index - b.index)[0];
}

function downsampleFramesBeforeResize(track: OriginalVideoTrack | undefined): boolean {
  // Avoid scaling frames that a straight high-frame-rate downsample will discard.
  // Keep the old order when the rate hints disagree, or the output needs extra frames.
  if (!track || track.avg_frame_rate !== track.r_frame_rate) return false;
  const rate = /^(\d+)\/(\d+)$/.exec(track.avg_frame_rate ?? "");
  return Boolean(rate && Number(rate[2]) > 0 && Number(rate[1]) / Number(rate[2]) >= 48);
}

async function probeOriginalVideoTrack(path: string, format: "mov" | "matroska", maxPixels: number, signal: AbortSignal, lockFds: readonly number[]): Promise<OriginalVideoTrack> {
  // Uppercase V excludes attached artwork. Select the original track without remuxing or rescaling the source.
  const { stdout } = await runLockedMediaCommand("ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", "-f", format,
    ...(format === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
    "-select_streams", "V", "-show_entries", "stream=index,width,height,avg_frame_rate,r_frame_rate,sample_aspect_ratio:stream_side_data=rotation:stream_disposition=default", "-of", "json", path
  ], { timeoutMs: 10_000, maxBuffer: 16_384, signal, lockFds });
  const { streams = [] } = JSON.parse(stdout) as { streams?: OriginalVideoTrack[] };
  const track = selectOriginalVideoTrack(streams, maxPixels);
  if (!track) throw new Error("No original track fits the renderer limits.");
  return track;
}
type Appearance = RenderClipInput["appearance"];
type Cue = RenderClipInput["captionCues"][number];

function dimensions(aspect: string, resolution: string): [number, number] {
  if (resolution !== "720p" && resolution !== "1080p" && resolution !== "2160p") throw new Error("Invalid resolution.");
  const short = resolution === "2160p" ? 2160 : resolution === "1080p" ? 1080 : 720;
  const long = (short * 16) / 9;
  switch (aspect) {
    case "9:16": return [short, long];
    case "16:9": return [long, short];
    case "1:1": return [short, short];
    default: throw new Error("Invalid aspect.");
  }
}

function relativeCues(cues: Cue[], start: number, end: number): Cue[] {
  if (cues.length > MAX_CUE_COUNT) throw new Error("Too many captions.");
  return cues.flatMap((cue) => {
    const text = cue.text.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim().slice(0, MAX_CUE_TEXT);
    if (!text || !Number.isFinite(cue.startSec) || !Number.isFinite(cue.endSec)) return [];
    const startSec = Math.max(cue.startSec, start) - start;
    const endSec = Math.min(cue.endSec, end) - start;
    return endSec > startSec ? [{ startSec, endSec, text }] : [];
  }).sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
}

function timeStamp(seconds: number, centiseconds: boolean): string {
  const scale = centiseconds ? 100 : 1000;
  const ticks = Math.round(seconds * scale);
  const whole = Math.floor(ticks / scale);
  const pad = (n: number, width: number) => String(n).padStart(width, "0");
  return [
    pad(Math.floor(whole / 3600), centiseconds ? 1 : 2),
    pad(Math.floor(whole / 60) % 60, 2),
    pad(whole % 60, 2)
  ].join(":") + "." + pad(ticks % scale, centiseconds ? 2 : 3);
}

function asVtt(cues: Cue[]): string {
  return "WEBVTT\n\n" + cues
    .filter((cue) => Math.round(cue.endSec * 1000) > Math.round(cue.startSec * 1000))
    .map((cue) => [
      `${timeStamp(cue.startSec, false)} --> ${timeStamp(cue.endSec, false)}`,
      cue.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
      ""
    ].join("\n")).join("\n");
}

function toAssColor(value: string | undefined, fallback: string): string {
  const rgb = value && /^#[\da-f]{6}$/iu.test(value) ? value.slice(1) : fallback;
  return "&H00" + rgb.slice(4, 6) + rgb.slice(2, 4) + rgb.slice(0, 2);
}

function sanitizeAssText(raw: string): string {
  // Do not pass through ASS override syntax, line breaks or escape sequences.
  return raw.replace(/[{}\\]/gu, (char) => ({ "{": "｛", "}": "｝", "\\": "＼" })[char] ?? "");
}

export function asAss(
  cues: Cue[], width: number, height: number, duration: number, watermark: boolean,
  appearance: Appearance,
  options?: {
    captionEnabled?: boolean;
    bannerLines?: readonly string[];
    isStacked?: boolean;
    seamY?: number;
    speakerPaneHeight?: number;
  }
): string {
  const captionEnabled = options?.captionEnabled !== false;
  const bannerLines = options?.bannerLines ?? [];
  const isStacked = Boolean(options?.isStacked);
  const seamY = options?.seamY ?? Math.round(height / 2);
  const style = appearance?.captionStyle;
  const boxed = style === "boxed_word" || style === "high_contrast";
  const minimal = style === "clean_minimal";
  const editorial = style === "editorial_serif";
  const cyanOutline = style === "cyan_outline";
  const primary = editorial
    ? "&H00DFF1FF"
    : cyanOutline
      ? "&H00FFF9C2"
      : toAssColor(appearance?.primaryColor, "ffffff");
  const accent = toAssColor(appearance?.accentColor, "bef264");
  const outlineColour = editorial
    ? "&H00252230"
    : cyanOutline
      ? "&H00181005"
      : style === "bold_lime"
        ? accent
        : "&H00000000";
  const fonts = new Set(["Geist", "Inter", "Space Grotesk", "Plus Jakarta Sans"]);
  const font = editorial
    ? "DejaVu Serif"
    : appearance?.fontFamily && fonts.has(appearance.fontFamily)
      ? appearance.fontFamily
      : "DejaVu Sans";
  const uppercaseCues = cyanOutline || style === "high_contrast";
  const shortEdge = Math.min(width, height);
  const fontSize = Math.round(shortEdge * (minimal ? 0.043 : 0.055));
  const bannerFontSize = Math.round(shortEdge * 0.044);
  const margin = Math.round(shortEdge * 0.065);
  const captionMarginV = options?.speakerPaneHeight !== undefined
    ? height - options.speakerPaneHeight + Math.round(height * 0.04)
    : isStacked ? Math.round(height * 0.08) : margin;
  const watermarkSize = Math.round(shortEdge * 0.037);
  const lines = [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${width}`, `PlayResY: ${height}`,
    "WrapStyle: 0", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Captions,${font},${fontSize},${primary},${primary},${outlineColour},&H80000000,${minimal ? 0 : -1},0,0,0,100,100,0,0,${boxed ? 3 : 1},${boxed ? 5 : cyanOutline ? 3 : 2},${minimal ? 0 : 1},2,${margin},${margin},${captionMarginV},1`,
    `Style: Banner,${font},${bannerFontSize},&H00FFFFFF,&H00FFFFFF,&H00141414,&H20141414,-1,0,0,0,100,100,0,0,3,8,0,5,${margin},${margin},0,1`,
    `Style: Watermark,DejaVu Sans,${watermarkSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,1,9,${margin},${margin},${margin},1`,
    "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
  ];
  if (captionEnabled) {
    for (const cue of cues) {
      if (Math.round(cue.endSec * 100) <= Math.round(cue.startSec * 100)) continue;
      const text = sanitizeAssText(uppercaseCues ? cue.text.toUpperCase() : cue.text);
      lines.push(`Dialogue: 0,${timeStamp(cue.startSec, true)},${timeStamp(cue.endSec, true)},Captions,,0,0,0,,${text}`);
    }
  }
  if (isStacked && bannerLines.length > 0) {
    const escapedBanner = bannerLines.map(sanitizeAssText).join("\\N");
    lines.push(
      `Dialogue: 2,0:00:00.00,${timeStamp(duration, true)},Banner,,0,0,0,,{\\pos(${Math.round(width / 2)},${Math.round(seamY)})}${escapedBanner}`
    );
  }
  if (watermark) {
    lines.push(`Dialogue: 1,0:00:00.00,${timeStamp(duration, true)},Watermark,,0,0,0,,VIRALITY`);
  }
  return lines.join("\n") + "\n";
}

export function cropPreservesDetail(sourceWidth: number, sourceHeight: number, width: number, height: number, region?: CameraRegion, rotation = 0): boolean {
  if (rotation !== 0) return false;
  const even = (value: number) => Math.max(2, 2 * Math.trunc(value / 2));
  const cropW = even(sourceWidth * Number((region?.width ?? 1).toFixed(6)));
  const cropH = even(sourceHeight * Number((region?.height ?? 1).toFixed(6)));
  if (region?.fit === "free") {
    const outW = even(Math.min(width, height * cropW / cropH));
    const outH = even(Math.min(height, width * cropH / cropW));
    return outW <= cropW && outH <= cropH;
  }
  return even(Math.min(cropW, cropH * width / height)) >= width &&
    even(Math.min(cropH, cropW * height / width)) >= height;
}

function regionSlotFilter(region: CameraRegion, width: number, height: number): string {
  const crop = regionCropFilter(region);
  if (region.fit === undefined) {
    return `${crop},scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1`;
  }
  if (region.fit === "slot") {
    // Crop in source pixels first so extreme display aspects cannot inflate the intermediate frame.
    const cover = `crop=w='max(2,2*trunc(min(iw,ih*${width}/${height}/sar)/2))':h='max(2,2*trunc(min(ih,iw*sar*${height}/${width})/2))'`;
    return `${crop},${cover},scale=${width}:${height},setsar=1`;
  }
  // Use display aspect (including non-square source pixels), then center without a second crop.
  const scale = `scale=w='max(2,2*trunc(min(${width},${height}*dar)/2))':h='max(2,2*trunc(min(${height},${width}/dar)/2))'`;
  return `${crop},${scale},setsar=1,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`;
}

function regionCropFilter(region: CameraRegion): string {
  // Crop strictly inside source pixel bounds with even dimensions using normalized coordinates.
  const x = region.x.toFixed(6);
  const y = region.y.toFixed(6);
  const w = region.width.toFixed(6);
  const h = region.height.toFixed(6);
  return `crop=w='max(2,2*trunc(min(iw,iw*${w})/2))':h='max(2,2*trunc(min(ih,ih*${h})/2))':x='max(0,min(iw-ow,trunc(iw*${x})))':y='max(0,min(ih-oh,trunc(ih*${y})))'`;
}

function encode(executable: string, args: string[], directory: string, timeoutMs: number, signal: AbortSignal | undefined, lockFds: number[]): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(executable, args, {
      cwd: directory, shell: false, stdio: ["ignore", "ignore", "ignore", ...lockFds],
      env: { ...process.env, XDG_CACHE_HOME: directory }
    });
    let timedOut = false;
    const stop = () => { child.kill("SIGKILL"); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    timer.unref();
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    };
    child.once("error", (error) => { cleanup(); reject(error); });
    child.once("close", (status) => {
      cleanup();
      if (status !== 0 || timedOut || signal?.aborted) reject(new Error("FFmpeg did not finish."));
      else resolve();
    });
  });
}

/** Requires FFmpeg with libx264, AAC, libass, and local fonts. Captions use
 * static styles; per-word animation, decorations and brand assets are not rendered. */
export class NodeClipRenderAdapter implements RenderPort {
  readonly authorizeYouTubeSource?: YouTubeSegmentRenderPort["authorize"];
  get supports4k(): boolean { return this.options.allow4kExport === true; }
  private active = 0;
  private highResJobs = 0;
  private readonly nonLinux4k = new NativeJobLimiter();
  private readonly waiting: Array<() => void> = [];
  private readonly parallelism: number;
  private readonly maxBytes: number;
  private readonly timeoutMs: number;

  constructor(private readonly options: NodeClipRenderOptions) {
    this.authorizeYouTubeSource = options.youtube?.authorize.bind(options.youtube);
    this.maxBytes = options.maxOutputBytes ?? 64 * 1024 * 1024;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.parallelism = options.maxConcurrent ?? 2;
    if (![this.parallelism, this.maxBytes, this.timeoutMs].every((n) => Number.isSafeInteger(n) && n > 0)) {
      throw new Error("Invalid renderer limits.");
    }
  }

  async renderClip(input: RenderClipInput): Promise<RenderClipOutput> {
    const is4k = input.resolution === "2160p";
    if (is4k) {
      if (this.highResJobs >= MAX_WAITING) return { ok: false, reason: "The 4K render queue is busy." };
      this.highResJobs++;
      try {
        if (process.platform !== "linux") return await this.nonLinux4k.run(() => this.renderNative(input), input.signal);
        return await this.renderNative(input);
      } catch { return { ok: false, reason: "4K rendering was cancelled while waiting." }; }
      finally { this.highResJobs--; }
    }
    if (this.active >= this.parallelism) {
      if (this.waiting.length >= MAX_WAITING) return { ok: false, reason: "The renderer is busy." };
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active += 1;
    }
    try { return await this.renderNative(input); }
    finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    }
  }

  private async renderNative(input: RenderClipInput): Promise<RenderClipOutput> {
    let scratch: Awaited<ReturnType<typeof createRenderScratch>> | undefined;
    let slot: FileHandle | undefined;
    let segment: YouTubeRenderSegment | undefined;
    const signal = AbortSignal.any([input.signal, this.options.shutdownSignal, AbortSignal.timeout(this.timeoutMs)]
      .filter((value): value is AbortSignal => value !== undefined));
    try {
      signal?.throwIfAborted();
      const duration = input.endSec - input.startSec;
      if (!Number.isFinite(input.startSec) || input.startSec < 0 || !Number.isFinite(duration) ||
        duration < 0.1 || duration > MAX_CLIP_SECONDS) {
        return { ok: false, retryable: false, reason: "The clip boundaries are outside the supported range." };
      }
      const is4k = input.resolution === "2160p";
      if (is4k && (!this.supports4k || input.watermarked || duration > 60)) {
        return { ok: false, retryable: false, reason: "4K is available for clean exports up to 60 seconds on an enabled native worker." };
      }
      const background = input.background === undefined ? undefined : backgroundLayoutSchema.safeParse(input.background);
      if (background && !background.success) {
        return { ok: false, retryable: false, reason: "Invalid background loop or split ratio." };
      }
      const layout = background?.data;
      const backgroundPath = layout
        ? fileURLToPath(new URL(`../../client/assets/backgrounds/${layout.preset}.mp4`, import.meta.url))
        : undefined;
      const [width, height] = dimensions(layout ? "9:16" : input.aspectRatio, input.resolution);
      if (is4k && process.platform === "linux") {
        slot = await acquireNative4kSlot(this.options.maxConcurrent4k ?? 1, signal, this.options.host4kRoot);
      }
      scratch = await createRenderScratch(this.options.scratchRoot ?? defaultRenderScratchRoot);
      const directory = scratch.path;
      const lockFds = [scratch.fd, slot?.fd].filter((fd): fd is number => fd !== undefined);
      // Only the footage seek is relative to a temporary segment. The clip and
      // subtitle positions remain on the original source timeline.
      const { sourceId, accountId, workspaceId, youtubeSource } = input;
      let source: Awaited<ReturnType<NodeClipRenderOptions["resolveSource"]>>;
      let localSeekSec = input.startSec;
      if (youtubeSource) {
        if (!accountId || !workspaceId || !this.options.youtube) {
          return { ok: false, retryable: false, reason: "YouTube footage is unavailable. Upload the original to continue." };
        }
        segment = await this.options.youtube.fetch({
          sourceId, accountId, workspaceId, videoId: youtubeSource.videoId, language: youtubeSource.language,
          startSec: input.startSec, endSec: input.endSec, resolution: input.resolution, signal,
          tempRoot: scratch.path, lockFds, onTransferRetry: input.onTransferRetry
        });
        source = segment;
        localSeekSec -= segment.sourceTimeAtLocalZeroSec;
        if (!Number.isFinite(segment.sourceTimeAtLocalZeroSec) || segment.sourceTimeAtLocalZeroSec < 0) {
          return { ok: false, retryable: false, reason: "The segment timeline could not be verified. Upload the original to continue." };
        }
      } else {
        source = await this.options.resolveSource({ sourceId, accountId, workspaceId });
      }
      signal?.throwIfAborted();
      if (!isAbsolute(source.path) || !Number.isFinite(source.durationSec) || !Number.isFinite(localSeekSec) ||
        localSeekSec < 0 || localSeekSec + duration > source.durationSec + (segment ? 1e-6 : 0) ||
        (source.inputFormat !== "mov" && source.inputFormat !== "matroska")) {
        return { ok: false, retryable: false, reason: "Source media is unavailable or does not cover the selected clip." };
      }
      const maxPixels = this.options.allow8k ? MAX_8K_INPUT_PIXELS : 20_000_000;
      const videoTrack = this.options.allow8k || is4k
        ? await probeOriginalVideoTrack(source.path, source.inputFormat, maxPixels, signal, lockFds)
        : undefined;
      if (is4k && (!videoTrack || Math.min(videoTrack.width, videoTrack.height) < 2160 ||
          Math.max(videoTrack.width, videoTrack.height) < 3840)) {
        return { ok: false, retryable: false, reason: "4K export requires a 4K or higher original." };
      }
      const threads = String(nativeFfmpegThreads(this.options.ffmpegThreads?.toString()));
      const decoderThreads = videoTrack && videoTrack.width * videoTrack.height > DCI_4K_PIXELS ? "1" : threads;
      const cues = relativeCues(input.captionCues, input.startSec, input.endSec);
      const captionEnabled = input.captionEnabled !== false;
      let validatedFraming: ReturnType<typeof framingTemplateSchema.parse> | undefined;
      if (input.framing !== undefined) {
        const parsedFraming = framingTemplateSchema.safeParse(input.framing);
        if (!parsedFraming.success) {
          return { ok: false, retryable: false, reason: "The framing template is invalid or out of bounds." };
        }
        validatedFraming = parsedFraming.data;
      }
      const isStacked = !layout && validatedFraming?.layout === "stacked";
      const topShare = layout?.ratio === "70:30" ? 0.7 : layout?.ratio === "60:40" ? 0.6 : 0.5;
      const topH = Math.round(height * topShare / 2) * 2;
      const bottomH = height - topH;
      if (is4k && videoTrack) {
        const squarePixels = !videoTrack.sample_aspect_ratio || videoTrack.sample_aspect_ratio === "1:1";
        const panes = isStacked && validatedFraming
          ? [[getCameraRegion(validatedFraming, "cam2"), topH], [getCameraRegion(validatedFraming, "cam1"), bottomH]] as const
          : [[validatedFraming && getCameraRegion(validatedFraming, "cam1"), height]] as const;
        if (layout || !squarePixels || panes.some(([region, paneHeight]) =>
          !cropPreservesDetail(videoTrack.width, videoTrack.height, width, paneHeight, region || undefined, videoTrack.side_data_list?.find(data => data.rotation)?.rotation ?? 0))) {
          return { ok: false, retryable: false, reason: "This framing would upscale source detail. Use a wider crop, a matching aspect ratio, or 1080p." };
        }
      }
      const bannerLines = isStacked && input.bannerEnabled
        ? truncateBannerToTwoLines(input.bannerText)
        : [];
      const output = join(directory, "clip.mp4");
      const useAss = (captionEnabled && cues.length > 0) || input.watermarked || bannerLines.length > 0;
      if (useAss) {
        await writeFile(join(directory, "captions.ass"),
          asAss(cues, width, height, duration, input.watermarked, input.appearance, {
            captionEnabled,
            bannerLines,
            isStacked,
            seamY: topH,
            speakerPaneHeight: layout ? topH : undefined
          }), { mode: 0o600 });
      }
      const offset = Number.isFinite(input.cropOffsetX) ? Math.max(-50, Math.min(50, input.cropOffsetX)) : 0;
      // Positive editor offset moves the video right, so the crop window moves left.
      const xRatio = ((50 - offset) / 100).toFixed(4);
      const earlyFps = downsampleFramesBeforeResize(videoTrack);
      const videoStreamIndex = videoTrack ? `0:${videoTrack.index}` : "0:V:0";
      const ffmpegExe = this.options.ffmpegPath ?? "ffmpeg";

      const filterArgs: string[] = [];
      if (layout) {
        const cam1 = validatedFraming && getCameraRegion(validatedFraming, "cam1");
        const wholeFrame: CameraRegion = { id: "cam1", x: 0, y: 0, width: 1, height: 1, fit: "slot" };
        const complex = [
          `[${videoStreamIndex}]fps=30,${regionSlotFilter(cam1 ?? wholeFrame, width, topH)}[top]`,
          `[1:V:0]fps=30,${regionSlotFilter(wholeFrame, width, bottomH)}[bottom]`,
          `[top][bottom]vstack=inputs=2:shortest=1${useAss ? ",ass=captions.ass" : ""}[outv]`
        ].join(";");
        filterArgs.push("-filter_complex_threads", threads, "-filter_complex", complex, "-map", "[outv]");
      } else if (isStacked && validatedFraming) {
        // Cam 2 is ALWAYS on top; Cam 1 is ALWAYS on bottom.
        const cam2 = getCameraRegion(validatedFraming, "cam2")!;
        const cam1 = getCameraRegion(validatedFraming, "cam1")!;
        const preFps = earlyFps ? "fps=30," : "";
        const postFps = !earlyFps ? ",fps=30" : "";
        const assNode = useAss ? ",ass=captions.ass" : "";
        const complex = [
          `[${videoStreamIndex}]${preFps}split=2[s_top][s_bot]`,
          `[s_top]${regionSlotFilter(cam2, width, topH)}[top]`,
          `[s_bot]${regionSlotFilter(cam1, width, bottomH)}[bot]`,
          `[top][bot]vstack=inputs=2${postFps}${assNode}[outv]`
        ].join(";");
        filterArgs.push("-filter_complex", complex, "-map", "[outv]");
      } else if (validatedFraming?.layout === "single") {
        const cam1 = getCameraRegion(validatedFraming, "cam1")!;
        const videoFilter = [
          ...(earlyFps ? ["fps=30"] : []),
          regionSlotFilter(cam1, width, height),
          ...(!earlyFps ? ["fps=30"] : []),
          ...(useAss ? ["ass=captions.ass"] : [])
        ].join(",");
        filterArgs.push("-map", videoStreamIndex, "-vf", videoFilter);
      } else {
        const videoFilter = [
          ...(earlyFps ? ["fps=30"] : []),
          // Crop in source pixels using display aspect, then scale only to the final bounds.
          `crop=w='max(2,2*trunc(min(iw,ih*${width}/${height}/sar)/2))':h='max(2,2*trunc(min(ih,iw*sar*${height}/${width})/2))':x='(iw-ow)*${xRatio}':y='(ih-oh)/2'`,
          `scale=${width}:${height}`, "setsar=1", ...(!earlyFps ? ["fps=30"] : []),
          ...(useAss ? ["ass=captions.ass"] : [])
        ].join(",");
        filterArgs.push("-map", videoStreamIndex, "-vf", videoFilter);
      }

      // Leave room for the audio, H.264 buffer and MP4 container inside the
      // existing stored-export cap. The final size and duration still gate success.
      const bitrateKbps = Math.max(256, Math.min(35_000, Math.floor(this.maxBytes * 8 * 0.8 / (duration + 2) / 1000) - 128));
      await encode(ffmpegExe, [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
        "-filter_threads", threads, "-threads", decoderThreads, "-max_pixels", String(maxPixels), "-ss", localSeekSec.toFixed(6),
        "-protocol_whitelist", "file", "-f", source.inputFormat,
        ...(source.inputFormat === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
        "-i", source.path,
        ...(backgroundPath ? ["-stream_loop", "-1", "-threads", "1", "-protocol_whitelist", "file",
          "-f", "mov", "-enable_drefs", "0", "-use_absolute_path", "0", "-i", backgroundPath] : []),
        ...filterArgs, "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
        "-t", duration.toFixed(6),
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "22",
        ...(is4k ? ["-maxrate", `${bitrateKbps}k`, "-bufsize", `${bitrateKbps}k`] : []),
        "-threads:v", threads, "-c:a", "aac", "-b:a", "128k", "-ac", "2",
        "-movflags", "+faststart", "-fs", String(this.maxBytes + 1), "-f", "mp4", output
      ], directory, this.timeoutMs, signal, lockFds);
      const size = (await stat(output)).size;
      if (size <= 0 || size > this.maxBytes) {
        return { ok: false, retryable: false, reason: "The rendered clip exceeds the output limit or is empty." };
      }
      const { stdout } = await runLockedMediaCommand("ffprobe", [
        "-v", "error", "-protocol_whitelist", "file", "-f", "mov",
        "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,duration", "-of", "json", output
      ], { timeoutMs: 10_000, maxBuffer: 256 * 1024, signal, lockFds });
      const encoded = JSON.parse(stdout) as {
        format?: { duration?: string };
        streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number; duration?: string }>;
      };
      const track = encoded.streams?.find((stream) => stream.codec_type === "video");
      const actual = Number(encoded.format?.duration ?? "0");
      const audio = encoded.streams?.find(stream => stream.codec_type === "audio");
      const spansClip = (value?: string) => typeof value === "string" && Math.abs(Number(value) - duration) <= 0.25;
      if (segment && (audio?.codec_name !== "aac" || !spansClip(audio.duration) || !spansClip(track?.duration))) {
        return { ok: false, retryable: false, reason: "The encoded audio and video did not both cover the selected interval." };
      }
      if (track?.codec_name !== "h264" || track.width !== width || track.height !== height ||
          !Number.isFinite(actual) || Math.abs(actual - duration) > 0.25) {
        return { ok: false, retryable: false, reason: "The encoded clip did not match its requested length or size." };
      }
      let framingWarnings;
      if (validatedFraming?.tracking === "face") {
        const cuts = await detectClipSceneCuts({
          ffmpegPath: ffmpegExe,
          sourcePath: source.path,
          inputFormat: source.inputFormat,
          localSeekSec,
          durationSec: duration,
          signal,
          lockFds
        });
        framingWarnings = buildSceneCutWarnings({
          framing: validatedFraming,
          startSec: input.startSec,
          endSec: input.endSec,
          cutOffsetsSec: cuts
        });
      }
      return {
        ok: true,
        mediaBytes: await readFile(output),
        vttContent: asVtt(cues),
        ...(framingWarnings ? { framingWarnings } : {})
      };
    } catch (error) {
      // Only the bounded fetcher's curated errors survive; never expose native diagnostics or paths.
      return { ok: false, retryable: !signal.aborted && !(error instanceof SegmentError),
        reason: error instanceof SegmentError ? error.message
          : signal.aborted ? "Clip rendering was cancelled." : "The source media could not be rendered." };
    } finally {
      // Remove the segment before its enclosing scratch, and release the host
      // slot even if cleanup fails. Persisted bytes are already independent.
      if (segment) await Promise.resolve().then(() => segment!.dispose()).catch(() => {});
      if (scratch) await scratch.dispose().catch(() => {});
      if (slot) await slot.close().catch(() => {});
    }
  }
}
