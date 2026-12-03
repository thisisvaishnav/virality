import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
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
  ClipId,
  PortraitFraming,
  RefinedClip,
  RenderedClip,
  VideoAspectMode,
} from "../types.ts";
import {
  normalizeOverlayCues,
  renderCaptionOverlayPlan,
  type CaptionBurnPlan,
  type EditableCue,
  type SubtitleStyle,
} from "./caption-burn.ts";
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

interface BaseVideoChain {
  readonly isComplex: boolean;
  readonly chain: string;
}

function buildBaseVideoChain(aspect: VideoAspectMode, framing: PortraitFraming): BaseVideoChain {
  if (aspect === "portrait" && framing === "blur-pad") {
    const fgScale =
      `scale='if(gte(iw/ih\\,9/16)\\,${PORTRAIT_WIDTH}\\,-2)':` +
      `'if(gte(iw/ih\\,9/16)\\,-2\\,${PORTRAIT_HEIGHT})':flags=lanczos`;
    return {
      isComplex: true,
      chain: [
        "[0:v]split=2[bg_src][fg_src]",
        `[bg_src]scale=${PORTRAIT_WIDTH}:${PORTRAIT_HEIGHT}:force_original_aspect_ratio=increase,crop=${PORTRAIT_WIDTH}:${PORTRAIT_HEIGHT},boxblur=20:5[bg]`,
        `[fg_src]${fgScale}[fg]`,
        "[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1",
      ].join(";"),
    };
  }

  return {
    isComplex: false,
    chain:
      aspect === "portrait"
        ? `crop=min(iw\\,ih*9/16):min(ih\\,iw*16/9),scale=${PORTRAIT_WIDTH}:${PORTRAIT_HEIGHT}:flags=lanczos,setsar=1`
        : "scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1",
  };
}

function buildAudioFadeFilter(durationMs: number, fadeInMs: number, fadeOutMs: number): string {
  const safeFadeInMs = Math.max(0, Math.min(fadeInMs, durationMs));
  const safeFadeOutMs = Math.max(0, Math.min(fadeOutMs, durationMs));
  const fadeInSec = (safeFadeInMs / 1000).toFixed(3);
  const fadeOutSec = (safeFadeOutMs / 1000).toFixed(3);
  const fadeOutStartSec = Math.max(0, (durationMs - safeFadeOutMs) / 1000).toFixed(3);
  return `afade=t=in:st=0:d=${fadeInSec},afade=t=out:st=${fadeOutStartSec}:d=${fadeOutSec}`;
}

function appendCommonEncodeArgs(args: string[], audioFilter: string): void {
  args.push(
    "-af",
    audioFilter,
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
  const baseVideo = buildBaseVideoChain(params.aspect, params.framing);

  if (baseVideo.isComplex) {
    const filterGraph = burnSubtitlesFilter
      ? `${baseVideo.chain},${burnSubtitlesFilter}[vout]`
      : `${baseVideo.chain}[vout]`;
    args.push("-filter_complex", filterGraph, "-map", "[vout]", "-map", "0:a?");
    if (embedSoftSubtitles) {
      args.push("-map", "1:0");
    }
  } else {
    const vf = burnSubtitlesFilter ? `${baseVideo.chain},${burnSubtitlesFilter}` : baseVideo.chain;
    args.push("-vf", vf);
  }

  appendCommonEncodeArgs(args, params.audioFilter);

  if (embedSoftSubtitles) {
    args.push("-c:s", "mov_text", "-metadata:s:s:0", `language=${params.language}`);
  }

  args.push("-movflags", "+faststart", params.outVideoPath);
  return args;
}

interface BuildFfmpegExportArgsParams {
  readonly mediaPath: string;
  readonly outVideoPath: string;
  readonly startSec: string;
  readonly durationSec: string;
  readonly audioFilter: string;
  readonly aspect: VideoAspectMode;
  readonly framing: PortraitFraming;
  readonly overlayPlan: CaptionBurnPlan | null;
}

function buildFfmpegExportArgs(params: BuildFfmpegExportArgsParams): string[] {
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

  const baseVideo = buildBaseVideoChain(params.aspect, params.framing);

  if (params.overlayPlan !== null) {
    args.push("-f", "concat", "-safe", "0", "-i", params.overlayPlan.ffconcatPath);
    const basePrefix = baseVideo.isComplex ? `${baseVideo.chain}[base]` : `[0:v]${baseVideo.chain}[base]`;
    const filterGraph =
      `${basePrefix};` +
      `[base][1:v]overlay=0:H-h-${params.overlayPlan.overlayYOffset}:eof_action=pass[vout]`;
    args.push("-filter_complex", filterGraph, "-map", "[vout]", "-map", "0:a?");
  } else if (baseVideo.isComplex) {
    args.push("-filter_complex", `${baseVideo.chain}[vout]`, "-map", "[vout]", "-map", "0:a?");
  } else {
    args.push("-vf", baseVideo.chain);
  }

  appendCommonEncodeArgs(args, params.audioFilter);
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

export interface ExportEditedClipRequest {
  readonly mediaPath: string;
  readonly outDir: string;
  readonly clipId: ClipId;
  readonly startMs: number;
  readonly endMs: number;
  readonly aspect?: VideoAspectMode;
  readonly framing?: PortraitFraming;
  readonly style?: SubtitleStyle;
  readonly cues: readonly EditableCue[];
  readonly telemetry?: TelemetryScope;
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

      const outVideoPath = join(resolvedOutDir, `${clip.id}.mp4`);
      const outSrtPath = join(resolvedOutDir, `${clip.id}.srt`);
      const outVttPath = join(resolvedOutDir, `${clip.id}.vtt`);

      const srtContent = await scope.measure(
        "clip.cut",
        "cut.buildSubtitles",
        async () => {
          const subtitleOptions =
            timeline.words && timeline.words.length > 0 ? { wordCues: timeline.words } : undefined;
          const srt = buildClipSrt(timeline.cues, clip.startMs, clip.endMs, subtitleOptions);
          const vtt = buildClipVtt(timeline.cues, clip.startMs, clip.endMs, subtitleOptions);
          await Promise.all([
            writeFile(outSrtPath, srt, "utf8"),
            writeFile(outVttPath, vtt, "utf8"),
          ]);
          return srt;
        },
        { cueCount: timeline.cues.length },
        clip.id,
      );

      const audioFilter = buildAudioFadeFilter(durationMs, clip.preRollFadeMs, clip.postRollFadeMs);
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

  async exportEditedClip(req: ExportEditedClipRequest): Promise<RenderedClip> {
    if (!Number.isFinite(req.startMs) || !Number.isFinite(req.endMs)) {
      throw new VideoCutError(
        `Invalid clip timestamps for ${req.clipId}: startMs=${req.startMs}, endMs=${req.endMs}`,
      );
    }

    const startMs = Math.max(0, Math.round(req.startMs));
    const endMs = Math.round(req.endMs);
    const durationMs = endMs - startMs;
    if (durationMs <= 0) {
      throw new VideoCutError(`Invalid non-positive clip duration for ${req.clipId}: ${durationMs}ms`);
    }

    const resolvedMediaPath = resolve(req.mediaPath);
    const resolvedOutDir = resolve(req.outDir);
    await mkdir(resolvedOutDir, { recursive: true });

    const aspect: VideoAspectMode = req.aspect ?? "portrait";
    const framing: PortraitFraming = req.framing ?? "crop";
    const style: SubtitleStyle = req.style ?? "classic";
    const scope: TelemetryScope = req.telemetry ?? NOOP_TELEMETRY_SCOPE;

    const { width, height } = await resolveTargetDimensions(resolvedMediaPath, aspect);
    const normalizedCues = normalizeOverlayCues(req.cues, durationMs);

    const outVideoPath = join(resolvedOutDir, `${req.clipId}.mp4`);
    const outSrtPath = join(resolvedOutDir, `${req.clipId}.srt`);
    const outVttPath = join(resolvedOutDir, `${req.clipId}.vtt`);

    await scope.measure(
      "clip.cut",
      "cut.buildSubtitles",
      async () => {
        const sidecarOptions = { preserveCues: true } as const;
        const srt = buildClipSrt(normalizedCues, 0, durationMs, sidecarOptions);
        const vtt = buildClipVtt(normalizedCues, 0, durationMs, sidecarOptions);
        await Promise.all([
          writeFile(outSrtPath, srt, "utf8"),
          writeFile(outVttPath, vtt, "utf8"),
        ]);
      },
      { cueCount: normalizedCues.length },
      req.clipId,
    );

    const plan = await scope.measure(
      "clip.cut",
      "cut.renderCaptionOverlay",
      () =>
        renderCaptionOverlayPlan({
          outDir: resolvedOutDir,
          width,
          height,
          clipDurationMs: durationMs,
          cues: normalizedCues,
          style,
        }),
      { style, cueCount: normalizedCues.length, width, height },
      req.clipId,
    );

    try {
      const startSec = (startMs / 1000).toFixed(3);
      const durationSec = (durationMs / 1000).toFixed(3);
      const fadeMs = Math.min(20, Math.floor(durationMs / 2));
      const audioFilter = buildAudioFadeFilter(durationMs, fadeMs, fadeMs);
      const args = buildFfmpegExportArgs({
        mediaPath: resolvedMediaPath,
        outVideoPath,
        startSec,
        durationSec,
        audioFilter,
        aspect,
        framing,
        overlayPlan: plan,
      });

      await scope.measure(
        "clip.cut",
        "cut.ffmpegEncode",
        async () => {
          try {
            await this.executeFfmpeg(args);
          } catch (err) {
            throw new VideoCutError(`ffmpeg export failed for ${req.clipId}: ${String(err)}`);
          }
        },
        { aspect, framing, style, width, height, burned: plan !== null },
        req.clipId,
      );
    } finally {
      if (plan !== null) {
        await rm(plan.cleanupDir, { recursive: true, force: true });
      }
    }

    return {
      id: req.clipId,
      filePath: outVideoPath,
      captionFilePath: outSrtPath,
      vttFilePath: outVttPath,
      captionModeApplied: plan !== null ? "burn" : "sidecar",
      aspect,
      width,
      height,
      startMs,
      endMs,
      durationMs,
    };
  }
}
