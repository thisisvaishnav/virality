import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import type { CaptionTimeline } from "../../caption/types.ts";
import { probeVideoStream } from "../../media/ffprobe.ts";
import { NOOP_TELEMETRY_SCOPE } from "../../telemetry/collector.ts";
import type { TelemetryScope } from "../../telemetry/types.ts";
import type { CutExecutionOptions, VideoCutter } from "../ports.ts";
import type {
  CaptionRenderMode,
  PortraitFraming,
  RefinedClip,
  RenderedClip,
  VideoAspectMode,
} from "../types.ts";
import { buildClipSrt, buildClipVtt } from "./srt.ts";

const execFileAsync = promisify(execFile);

const PORTRAIT_WIDTH = 720;
const PORTRAIT_HEIGHT = 1280;
const DEFAULT_CUT_CONCURRENCY = 3;

export class VideoCutError extends Error {
  readonly code = "VideoCutError" as const;
  constructor(message: string) {
    super(message);
    this.name = "VideoCutError";
  }
}

let cachedHasSubtitlesFilter: boolean | null = null;

async function hasSubtitlesFilter(): Promise<boolean> {
  if (cachedHasSubtitlesFilter !== null) {
    return cachedHasSubtitlesFilter;
  }
  try {
    const { stdout } = await execFileAsync("ffmpeg", ["-hide_banner", "-filters"]);
    cachedHasSubtitlesFilter = /^\s*[T.][S.][C.]?\s+subtitles\s+/m.test(stdout);
  } catch {
    cachedHasSubtitlesFilter = false;
  }
  return cachedHasSubtitlesFilter;
}

async function resolveCaptionMode(
  requested: CaptionRenderMode,
  checkSubtitlesFilter: () => Promise<boolean> = hasSubtitlesFilter,
): Promise<Exclude<CaptionRenderMode, "auto">> {
  switch (requested) {
    case "soft":
    case "sidecar":
      return requested;
    case "auto":
      return (await checkSubtitlesFilter()) ? "burn" : "soft";
    case "burn": {
      if (!(await checkSubtitlesFilter())) {
        throw new VideoCutError(
          "Cannot burn captions: ffmpeg on this host lacks the 'subtitles' (libass) filter; use captionMode 'auto' or 'soft'",
        );
      }
      return "burn";
    }
    default: {
      const _exhaustive: never = requested;
      return _exhaustive;
    }
  }
}

function escapeSubtitlesFilterPath(filePath: string): string {
  // FFmpeg parses filtergraph strings in two passes: avfilter_graph_parse (level 2 single-quoted
  // literal) and av_opt_set/av_get_token (level 1 option token, which trims unescaped edge whitespace).
  const level1 = filePath
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/=/g, "\\=")
    .replace(/'/g, "\\'")
    .replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, (ws) =>
      ws.replace(/[ \t\n\r]/g, (ch) => `\\${ch}`),
    );
  return `'${level1.replace(/'/g, "'\\''")}'`;
}

interface BuildFfmpegArgsParams {
  readonly mediaPath: string;
  readonly outVideoPath: string;
  readonly outSrtPath: string;
  readonly language: string;
  readonly startSec: string;
  readonly durationSec: string;
  readonly audioFilter: string;
  readonly mode: Exclude<CaptionRenderMode, "auto">;
  readonly hasSubtitles: boolean;
  readonly aspect: VideoAspectMode;
  readonly framing: PortraitFraming;
}

function buildFfmpegCutArgs(params: BuildFfmpegArgsParams): string[] {
  const args: string[] = [
    "-y",
    "-hide_banner",
    "-ss",
    params.startSec,
    "-t",
    params.durationSec,
    "-i",
    params.mediaPath,
  ];

  const embedSoftSubtitles = params.mode === "soft" && params.hasSubtitles;
  if (embedSoftSubtitles) {
    args.push("-i", params.outSrtPath);
  }

  const burnSubtitlesFilter =
    params.mode === "burn" && params.hasSubtitles
      ? `subtitles=${escapeSubtitlesFilterPath(params.outSrtPath)}`
      : null;

  if (params.aspect === "portrait" && params.framing === "blur-pad") {
    const fgScale =
      `scale='if(gte(iw/ih\\,9/16)\\,${PORTRAIT_WIDTH}\\,-2)':` +
      `'if(gte(iw/ih\\,9/16)\\,-2\\,${PORTRAIT_HEIGHT})':flags=lanczos`;
    const overlayTail = burnSubtitlesFilter
      ? `[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,${burnSubtitlesFilter}[vout]`
      : "[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[vout]";
    const filterGraph = [
      "[0:v]split=2[bg_src][fg_src]",
      `[bg_src]scale=${PORTRAIT_WIDTH}:${PORTRAIT_HEIGHT}:force_original_aspect_ratio=increase,crop=${PORTRAIT_WIDTH}:${PORTRAIT_HEIGHT},boxblur=20:5[bg]`,
      `[fg_src]${fgScale}[fg]`,
      overlayTail,
    ].join(";");

    args.push("-filter_complex", filterGraph, "-map", "[vout]", "-map", "0:a?");
    if (embedSoftSubtitles) {
      args.push("-map", "1:0");
    }
  } else {
    const baseVf =
      params.aspect === "portrait"
        ? `crop=min(iw\\,ih*9/16):min(ih\\,iw*16/9),scale=${PORTRAIT_WIDTH}:${PORTRAIT_HEIGHT}:flags=lanczos,setsar=1`
        : "scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1";
    const vf = burnSubtitlesFilter ? `${baseVf},${burnSubtitlesFilter}` : baseVf;
    args.push("-vf", vf);
  }

  args.push(
    "-af",
    params.audioFilter,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
  );

  if (embedSoftSubtitles) {
    args.push("-c:s", "mov_text", "-metadata:s:s:0", `language=${params.language}`);
  }

  args.push("-movflags", "+faststart", params.outVideoPath);
  return args;
}

async function resolveTargetDimensions(
  mediaPath: string,
  aspect: VideoAspectMode,
): Promise<{ readonly width: number; readonly height: number }> {
  if (aspect === "portrait") {
    return { width: PORTRAIT_WIDTH, height: PORTRAIT_HEIGHT };
  }
  const source = await probeVideoStream(mediaPath);
  return {
    width: Math.max(2, Math.floor(source.width / 2) * 2),
    height: Math.max(2, Math.floor(source.height / 2) * 2),
  };
}

export interface FfmpegVideoCutterOptions {
  readonly hasSubtitlesFilter?: () => Promise<boolean>;
  readonly runFfmpeg?: (args: readonly string[]) => Promise<void>;
}

export class FfmpegVideoCutter implements VideoCutter {
  private readonly checkSubtitlesFilter: () => Promise<boolean>;
  private readonly executeFfmpeg: (args: readonly string[]) => Promise<void>;

  constructor(options: FfmpegVideoCutterOptions = {}) {
    this.checkSubtitlesFilter = options.hasSubtitlesFilter ?? hasSubtitlesFilter;
    this.executeFfmpeg =
      options.runFfmpeg ??
      (async (args) => {
        await execFileAsync("ffmpeg", [...args]);
      });
  }

  async cut(
    mediaPath: string,
    timeline: CaptionTimeline,
    clips: readonly RefinedClip[],
    opts: CutExecutionOptions,
  ): Promise<RenderedClip[]> {
    const scope: TelemetryScope = opts.telemetry ?? NOOP_TELEMETRY_SCOPE;
    const mode = await scope.measure(
      "clip.cut",
      "cut.resolveCaptionMode",
      () => resolveCaptionMode(opts.captionMode, this.checkSubtitlesFilter),
      { requested: opts.captionMode },
    );

    const resolvedMediaPath = resolve(mediaPath);
    const resolvedOutDir = resolve(opts.outDir);

    await mkdir(resolvedOutDir, { recursive: true });

    if (clips.length === 0) {
      return [];
    }

    const aspect: VideoAspectMode = opts.aspect ?? "portrait";
    const framing: PortraitFraming = opts.framing ?? "crop";
    const { width, height } = await resolveTargetDimensions(resolvedMediaPath, aspect);

    const cutOne = async (clip: RefinedClip): Promise<RenderedClip> => {
      const clipStartPerf = performance.now();
      const durationMs = clip.endMs - clip.startMs;
      if (durationMs <= 0) {
        throw new VideoCutError(`Invalid non-positive clip duration for ${clip.id}: ${durationMs}ms`);
      }

      const startSec = (clip.startMs / 1000).toFixed(3);
      const durationSec = (durationMs / 1000).toFixed(3);
      const fadeInSec = (clip.preRollFadeMs / 1000).toFixed(3);
      const fadeOutSec = (clip.postRollFadeMs / 1000).toFixed(3);
      const fadeOutStartSec = Math.max(0, (durationMs - clip.postRollFadeMs) / 1000).toFixed(3);

      const outVideoPath = join(resolvedOutDir, `${clip.id}.mp4`);
      const outSrtPath = join(resolvedOutDir, `${clip.id}.srt`);
      const outVttPath = join(resolvedOutDir, `${clip.id}.vtt`);

      const srtContent = await scope.measure(
        "clip.cut",
        "cut.buildSubtitles",
        async () => {
          const srt = buildClipSrt(timeline.cues, clip.startMs, clip.endMs);
          const vtt = buildClipVtt(timeline.cues, clip.startMs, clip.endMs);
          await Promise.all([
            writeFile(outSrtPath, srt, "utf8"),
            writeFile(outVttPath, vtt, "utf8"),
          ]);
          return srt;
        },
        { cueCount: timeline.cues.length },
        clip.id,
      );

      const audioFilter = `afade=t=in:st=0:d=${fadeInSec},afade=t=out:st=${fadeOutStartSec}:d=${fadeOutSec}`;
      const args = buildFfmpegCutArgs({
        mediaPath: resolvedMediaPath,
        outVideoPath,
        outSrtPath,
        language: timeline.language,
        startSec,
        durationSec,
        audioFilter,
        mode,
        hasSubtitles: srtContent.length > 0,
        aspect,
        framing,
      });

      await scope.measure(
        "clip.cut",
        "cut.ffmpegEncode",
        async () => {
          try {
            await this.executeFfmpeg(args);
          } catch (err) {
            throw new VideoCutError(`ffmpeg failed for ${clip.id}: ${String(err)}`);
          }
        },
        { aspect, framing, width, height },
        clip.id,
      );

      const clipMetricMs = Math.round(performance.now() - clipStartPerf);
      const renderedClip: RenderedClip = {
        id: clip.id,
        filePath: outVideoPath,
        captionFilePath: outSrtPath,
        vttFilePath: outVttPath,
        captionModeApplied: mode,
        aspect,
        width,
        height,
        startMs: clip.startMs,
        endMs: clip.endMs,
        durationMs,
      };
      opts.onClipComplete?.(renderedClip, clipMetricMs);
      return renderedClip;
    };

    const concurrency = Math.max(1, Math.min(opts.concurrency ?? DEFAULT_CUT_CONCURRENCY, clips.length));
    const rendered = new Array<RenderedClip>(clips.length);
    let nextIndex = 0;

    async function worker(): Promise<void> {
      while (true) {
        const idx = nextIndex++;
        if (idx >= clips.length) return;
        const clip = clips[idx]!;
        rendered[idx] = await cutOne(clip);
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    return rendered;
  }
}
