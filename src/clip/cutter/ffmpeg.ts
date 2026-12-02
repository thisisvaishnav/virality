import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import type { CaptionTimeline } from "../../caption/types.ts";
import type { CutExecutionOptions, VideoCutter } from "../ports.ts";
import type { CaptionRenderMode, RefinedClip, RenderedClip } from "../types.ts";
import { buildClipSrt } from "./srt.ts";

const execFileAsync = promisify(execFile);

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
    cachedHasSubtitlesFilter = /\bsubtitles\b/.test(stdout);
  } catch {
    cachedHasSubtitlesFilter = false;
  }
  return cachedHasSubtitlesFilter;
}

async function resolveCaptionMode(
  requested: CaptionRenderMode,
): Promise<Exclude<CaptionRenderMode, "auto">> {
  if (requested !== "auto") {
    return requested;
  }
  return (await hasSubtitlesFilter()) ? "burn" : "soft";
}

function escapeSubtitlesFilterPath(filePath: string): string {
  return filePath.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

export class FfmpegVideoCutter implements VideoCutter {
  async cut(
    mediaPath: string,
    timeline: CaptionTimeline,
    clips: readonly RefinedClip[],
    opts: CutExecutionOptions,
  ): Promise<RenderedClip[]> {
    await mkdir(opts.outDir, { recursive: true });
    const mode = await resolveCaptionMode(opts.captionMode);
    const rendered: RenderedClip[] = [];

    for (const clip of clips) {
      const clipStartPerf = performance.now();
      const durationMs = clip.endMs - clip.startMs;
      const startSec = (clip.startMs / 1000).toFixed(3);
      const durationSec = (durationMs / 1000).toFixed(3);
      const fadeInSec = (clip.preRollFadeMs / 1000).toFixed(3);
      const fadeOutSec = (clip.postRollFadeMs / 1000).toFixed(3);
      const fadeOutStartSec = Math.max(0, (durationMs - clip.postRollFadeMs) / 1000).toFixed(3);

      const outVideoPath = join(opts.outDir, `${clip.id}.mp4`);
      const outSrtPath = join(opts.outDir, `${clip.id}.srt`);
      const srtContent = buildClipSrt(timeline.cues, clip.startMs, clip.endMs);
      await writeFile(outSrtPath, srtContent, "utf8");

      const audioFilter = `afade=t=in:st=0:d=${fadeInSec},afade=t=out:st=${fadeOutStartSec}:d=${fadeOutSec}`;
      const args: string[] = [
        "-y",
        "-hide_banner",
        "-ss",
        startSec,
        "-t",
        durationSec,
        "-i",
        mediaPath,
      ];

      if (mode === "soft" && srtContent.length > 0) {
        args.push("-i", outSrtPath);
      }

      if (mode === "burn" && srtContent.length > 0) {
        args.push("-vf", `subtitles='${escapeSubtitlesFilterPath(outSrtPath)}'`);
      }

      args.push(
        "-af",
        audioFilter,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
      );

      if (mode === "soft" && srtContent.length > 0) {
        args.push("-c:s", "mov_text", "-metadata:s:s:0", `language=${timeline.language}`);
      }

      args.push("-movflags", "+faststart", outVideoPath);

      try {
        await execFileAsync("ffmpeg", args);
      } catch (err) {
        throw new VideoCutError(`ffmpeg failed for ${clip.id}: ${String(err)}`);
      }

      const clipMetricMs = Math.round(performance.now() - clipStartPerf);
      const renderedClip: RenderedClip = {
        id: clip.id,
        filePath: outVideoPath,
        captionFilePath: outSrtPath,
        captionModeApplied: mode,
        startMs: clip.startMs,
        endMs: clip.endMs,
        durationMs,
      };
      opts.onClipComplete?.(renderedClip, clipMetricMs);
      rendered.push(renderedClip);
    }

    return rendered;
  }
}
