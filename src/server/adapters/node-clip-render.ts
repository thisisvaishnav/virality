import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

import type { RenderClipInput, RenderClipOutput, RenderPort } from "./ports.js";

export interface NodeClipRenderOptions {
  resolveSource(input: {
    sourceId: string;
    accountId?: string;
    workspaceId?: string;
  }): Promise<{ path: string; durationSec: number; inputFormat: "mov" | "matroska" }>;
  ffmpegPath?: string;
  maxOutputBytes?: number;
  timeoutMs?: number;
  maxConcurrent?: number;
  allow8k?: boolean;
  allow4kExport?: boolean;
}

const probe = promisify(execFile);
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

async function probeOriginalVideoTrack(path: string, format: "mov" | "matroska", maxPixels: number): Promise<OriginalVideoTrack> {
  // Uppercase V excludes attached artwork. Select the original track without remuxing or rescaling the source.
  const { stdout } = await probe("ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", "-f", format,
    ...(format === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
    "-select_streams", "V", "-show_entries", "stream=index,width,height,avg_frame_rate,r_frame_rate:stream_disposition=default", "-of", "json", path
  ], { timeout: 10_000, maxBuffer: 16_384 });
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

function asAss(
  cues: Cue[], width: number, height: number, duration: number, watermark: boolean,
  appearance: Appearance
): string {
  const style = appearance?.captionStyle;
  const boxed = style === "boxed_word" || style === "high_contrast";
  const minimal = style === "clean_minimal";
  const primary = toAssColor(appearance?.primaryColor, "ffffff");
  const accent = toAssColor(appearance?.accentColor, "bef264");
  const fonts = new Set(["Geist", "Inter", "Space Grotesk", "Plus Jakarta Sans"]);
  const font = appearance?.fontFamily && fonts.has(appearance.fontFamily)
    ? appearance.fontFamily : "DejaVu Sans";
  const shortEdge = Math.min(width, height);
  const fontSize = Math.round(shortEdge * (minimal ? 0.043 : 0.055));
  const margin = Math.round(shortEdge * 0.065);
  const watermarkSize = Math.round(shortEdge * 0.037);
  const lines = [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${width}`, `PlayResY: ${height}`,
    "WrapStyle: 0", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Captions,${font},${fontSize},${primary},${primary},${style === "bold_lime" ? accent : "&H00000000"},&H80000000,${minimal ? 0 : -1},0,0,0,100,100,0,0,${boxed ? 3 : 1},${boxed ? 5 : 2},${minimal ? 0 : 1},2,${margin},${margin},${margin},1`,
    `Style: Watermark,DejaVu Sans,${watermarkSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,1,9,${margin},${margin},${margin},1`,
    "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
  ];
  for (const cue of cues) {
    if (Math.round(cue.endSec * 100) <= Math.round(cue.startSec * 100)) continue;
    // Do not pass through ASS override syntax, line breaks or escape sequences.
    const text = cue.text.replace(/[{}\\]/gu, (char) => ({ "{": "｛", "}": "｝", "\\": "＼" })[char] ?? "");
    lines.push(`Dialogue: 0,${timeStamp(cue.startSec, true)},${timeStamp(cue.endSec, true)},Captions,,0,0,0,,${text}`);
  }
  if (watermark) {
    lines.push(`Dialogue: 1,0:00:00.00,${timeStamp(duration, true)},Watermark,,0,0,0,,VIRALITY`);
  }
  return lines.join("\n") + "\n";
}

function encode(executable: string, args: string[], directory: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: directory,
      shell: false,
      stdio: "ignore",
      env: { ...process.env, XDG_CACHE_HOME: directory }
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    timer.unref();
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (status) => {
      clearTimeout(timer);
      if (status !== 0 || timedOut) reject(new Error("FFmpeg did not finish."));
      else resolve();
    });
  });
}

/** Requires FFmpeg with libx264, AAC, libass, and local fonts. Captions use
 * static styles; per-word animation, decorations and brand assets are not rendered. */
export class NodeClipRenderAdapter implements RenderPort {
  get supports4k(): boolean { return this.options.allow4kExport === true; }
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly parallelism: number;
  private readonly maxBytes: number;
  private readonly timeoutMs: number;

  constructor(private readonly options: NodeClipRenderOptions) {
    this.maxBytes = options.maxOutputBytes ?? 64 * 1024 * 1024;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.parallelism = options.maxConcurrent ?? 2;
    if (![this.parallelism, this.maxBytes, this.timeoutMs].every((n) => Number.isSafeInteger(n) && n > 0)) {
      throw new Error("Invalid renderer limits.");
    }
  }

  async renderClip(input: RenderClipInput): Promise<RenderClipOutput> {
    if (this.active >= this.parallelism) {
      if (this.waiting.length >= MAX_WAITING) return { ok: false, reason: "The renderer is busy." };
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active += 1;
    }
    let directory: string | undefined;
    try {
      const duration = input.endSec - input.startSec;
      if (!Number.isFinite(input.startSec) || input.startSec < 0 || !Number.isFinite(duration) ||
        duration < 0.1 || duration > MAX_CLIP_SECONDS) {
        return { ok: false, reason: "The clip boundaries are outside the supported range." };
      }
      const is4k = input.resolution === "2160p";
      if (is4k && (!this.supports4k || input.watermarked || duration > 60)) {
        return { ok: false, reason: "4K is available for clean exports up to 60 seconds on an enabled native worker." };
      }
      const [width, height] = dimensions(input.aspectRatio, input.resolution);
      // Ownership and source format are verified by the resolver, not by client input.
      const { accountId, workspaceId } = input;
      const source = await this.options.resolveSource({ sourceId: input.sourceId, accountId, workspaceId });
      if (!isAbsolute(source.path) || !Number.isFinite(source.durationSec) ||
        input.endSec > source.durationSec ||
        (source.inputFormat !== "mov" && source.inputFormat !== "matroska")) {
        return { ok: false, reason: "Source media is unavailable or the clip exceeds its duration." };
      }
      const maxPixels = this.options.allow8k ? MAX_8K_INPUT_PIXELS : 20_000_000;
      const videoTrack = this.options.allow8k || is4k
        ? await probeOriginalVideoTrack(source.path, source.inputFormat, maxPixels)
        : undefined;
      if (is4k && (!videoTrack || Math.min(videoTrack.width, videoTrack.height) < 2160 ||
          Math.max(videoTrack.width, videoTrack.height) < 3840)) {
        return { ok: false, reason: "4K export requires a 4K or higher original." };
      }
      const decoderThreads = videoTrack && videoTrack.width * videoTrack.height > DCI_4K_PIXELS ? "1" : "2";
      const cues = relativeCues(input.captionCues, input.startSec, input.endSec);
      directory = await mkdtemp(join(tmpdir(), "virality-render-"));
      const output = join(directory, "clip.mp4");
      const useAss = cues.length > 0 || input.watermarked;
      if (useAss) {
        await writeFile(join(directory, "captions.ass"),
          asAss(cues, width, height, duration, input.watermarked, input.appearance), { mode: 0o600 });
      }
      const offset = Number.isFinite(input.cropOffsetX) ? Math.max(-50, Math.min(50, input.cropOffsetX)) : 0;
      // Positive editor offset moves the video right, so the crop window moves left.
      const xRatio = ((50 - offset) / 100).toFixed(4);
      const earlyFps = downsampleFramesBeforeResize(videoTrack);
      const videoFilter = [
        ...(earlyFps ? ["fps=30"] : []),
        // Crop in source pixels using display aspect, then scale only to the final bounds.
        `crop=w='max(2,2*trunc(min(iw,ih*${width}/${height}/sar)/2))':h='max(2,2*trunc(min(ih,iw*sar*${height}/${width})/2))':x='(iw-ow)*${xRatio}':y='(ih-oh)/2'`,
        `scale=${width}:${height}`, "setsar=1", ...(!earlyFps ? ["fps=30"] : []),
        ...(useAss ? ["ass=captions.ass"] : [])
      ].join(",");
      // Leave room for the audio, H.264 buffer and MP4 container inside the
      // existing stored-export cap. The final size and duration still gate success.
      const bitrateKbps = Math.max(256, Math.min(35_000, Math.floor(this.maxBytes * 8 * 0.8 / (duration + 2) / 1000) - 128));
      await encode(this.options.ffmpegPath ?? "ffmpeg", [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
        "-filter_threads", "2", "-threads", decoderThreads, "-max_pixels", String(maxPixels), "-ss", input.startSec.toFixed(6),
        "-protocol_whitelist", "file", "-f", source.inputFormat,
        ...(source.inputFormat === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
        "-i", source.path,
        "-map", videoTrack ? `0:${videoTrack.index}` : "0:V:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
        "-t", duration.toFixed(6), "-vf", videoFilter,
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "22",
        ...(is4k ? ["-maxrate", `${bitrateKbps}k`, "-bufsize", `${bitrateKbps}k`] : []),
        "-threads:v", "2", "-c:a", "aac", "-b:a", "128k", "-ac", "2",
        "-movflags", "+faststart", "-fs", String(this.maxBytes + 1), "-f", "mp4", output
      ], directory, this.timeoutMs);
      const size = (await stat(output)).size;
      if (size <= 0 || size > this.maxBytes) {
        return { ok: false, reason: "The rendered clip exceeds the output limit or is empty." };
      }
      const { stdout } = await probe("ffprobe", [
        "-v", "error", "-protocol_whitelist", "file", "-f", "mov",
        "-show_entries", "format=duration:stream=codec_type,codec_name,width,height", "-of", "json", output
      ], { timeout: 10_000, maxBuffer: 256 * 1024 });
      const encoded = JSON.parse(stdout) as {
        format?: { duration?: string };
        streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number }>;
      };
      const track = encoded.streams?.find((stream) => stream.codec_type === "video");
      const actual = Number(encoded.format?.duration ?? "0");
      if (track?.codec_name !== "h264" || track.width !== width || track.height !== height ||
          !Number.isFinite(actual) || Math.abs(actual - duration) > 0.25) {
        return { ok: false, reason: "The encoded clip did not match its requested length or size." };
      }
      return { ok: true, mediaBytes: await readFile(output), vttContent: asVtt(cues) };
    } catch {
      // Child errors can include private input paths or native diagnostics; do not expose them.
      return { ok: false, reason: "The source media could not be rendered." };
    } finally {
      try {
        if (directory) await rm(directory, { recursive: true, force: true });
      } catch {
        // Don't let an exceptional cleanup failure wedge the concurrency queue.
      }
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}
