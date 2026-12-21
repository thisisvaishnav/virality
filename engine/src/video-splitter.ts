import { execFile } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type {
  GeneratedHook,
  SplitAspectRatio,
  SplitClipResult,
  TranscriptCue
} from "./types.js";

const execFileAsync = promisify(execFile);

export interface VideoProbeInfo {
  durationSec: number;
  width: number;
  height: number;
  hasVideo: boolean;
  hasAudio: boolean;
}

export interface FfmpegCapabilities {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  drawtextAvailable: boolean;
}

const ffprobeJsonSchema = z.object({
  format: z
    .object({
      duration: z.coerce.number().optional()
    })
    .optional(),
  streams: z
    .array(
      z.object({
        codec_type: z.string().optional(),
        width: z.coerce.number().optional(),
        height: z.coerce.number().optional(),
        duration: z.coerce.number().optional()
      })
    )
    .default([])
});

let cachedCapabilities: FfmpegCapabilities | null = null;

/**
 * Checks whether `ffmpeg`, `ffprobe`, and optional `drawtext` filter exist on PATH.
 */
export async function checkFfmpegCapabilities(): Promise<FfmpegCapabilities> {
  if (cachedCapabilities) return cachedCapabilities;

  let ffmpegAvailable = false;
  let ffprobeAvailable = false;
  let drawtextAvailable = false;

  try {
    await execFileAsync("ffmpeg", ["-version"], { timeout: 4000 });
    ffmpegAvailable = true;
    const { stdout } = await execFileAsync("ffmpeg", ["-filters"], { timeout: 4000 });
    drawtextAvailable = /\bdrawtext\b/.test(stdout);
  } catch {
    ffmpegAvailable = false;
  }

  try {
    await execFileAsync("ffprobe", ["-version"], { timeout: 4000 });
    ffprobeAvailable = true;
  } catch {
    ffprobeAvailable = false;
  }

  cachedCapabilities = { ffmpegAvailable, ffprobeAvailable, drawtextAvailable };
  return cachedCapabilities;
}

/**
 * Probes a local video file using `ffprobe`.
 */
export async function probeVideo(filePath: string): Promise<VideoProbeInfo> {
  const { stdout } = await execFileAsync(
    "ffprobe",
    [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      filePath
    ],
    { timeout: 15_000 }
  );

  const parsed = ffprobeJsonSchema.safeParse(JSON.parse(stdout));
  if (!parsed.success) {
    throw new Error("Could not parse ffprobe output for video file.");
  }

  const videoStream = parsed.data.streams.find((s) => s.codec_type === "video");
  const audioStream = parsed.data.streams.find((s) => s.codec_type === "audio");
  const durationSec =
    parsed.data.format?.duration ?? videoStream?.duration ?? audioStream?.duration ?? 0;

  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error("Video file has no readable duration.");
  }

  return {
    durationSec: Number(durationSec.toFixed(2)),
    width: videoStream?.width ?? 1280,
    height: videoStream?.height ?? 720,
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream)
  };
}

/**
 * Detects natural speech windows via FFmpeg `silencedetect` for pause-aware splitting.
 */
export async function detectSpeechWindows(
  filePath: string,
  totalDurationSec: number
): Promise<Array<{ startSec: number; endSec: number }>> {
  try {
    const { stderr } = await execFileAsync(
      "ffmpeg",
      [
        "-hide_banner",
        "-i",
        filePath,
        "-af",
        "silencedetect=noise=-32dB:d=0.45",
        "-f",
        "null",
        "-"
      ],
      { timeout: 30_000, maxBuffer: 10 * 1024 * 1024 }
    );

    const silences: Array<{ start: number; end: number }> = [];
    let currentStart: number | null = null;

    for (const line of stderr.split("\n")) {
      const startMatch = line.match(/silence_start:\s*([0-9.]+)/);
      if (startMatch) {
        currentStart = Number(startMatch[1]);
        continue;
      }
      const endMatch = line.match(/silence_end:\s*([0-9.]+)/);
      if (endMatch) {
        const endVal = Number(endMatch[1]);
        silences.push({
          start: currentStart ?? Math.max(0, endVal - 0.5),
          end: endVal
        });
        currentStart = null;
      }
    }

    if (currentStart !== null) {
      silences.push({ start: currentStart, end: totalDurationSec });
    }

    if (silences.length === 0) {
      return [];
    }

    const speech: Array<{ startSec: number; endSec: number }> = [];
    let cursor = 0;
    for (const silence of silences) {
      if (silence.start - cursor >= 0.4) {
        speech.push({
          startSec: Number(cursor.toFixed(2)),
          endSec: Number(silence.start.toFixed(2))
        });
      }
      cursor = Math.max(cursor, silence.end);
    }
    if (totalDurationSec - cursor >= 0.4) {
      speech.push({
        startSec: Number(cursor.toFixed(2)),
        endSec: Number(totalDurationSec.toFixed(2))
      });
    }
    return speech;
  } catch {
    return [];
  }
}

function formatVttTimestamp(sec: number): string {
  const clamped = Math.max(0, sec);
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = Math.floor(clamped % 60);
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(
    secs
  ).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

function formatSrtTimestamp(sec: number): string {
  return formatVttTimestamp(sec).replace(".", ",");
}

function buildClipRelativeCues(
  hook: GeneratedHook,
  cues: TranscriptCue[],
  clipDurationSec: number,
  includeHookOverlay: boolean
): TranscriptCue[] {
  const relativeCues: TranscriptCue[] = [];
  if (includeHookOverlay && hook.hookText.trim()) {
    relativeCues.push({
      startSec: 0,
      endSec: Number(Math.min(3.5, clipDurationSec).toFixed(2)),
      text: hook.hookText.trim()
    });
  }

  const hookEndOffset = includeHookOverlay ? Math.min(3.5, clipDurationSec) : 0;
  for (const cue of cues) {
    if (cue.endSec <= hook.startSec || cue.startSec >= hook.endSec) continue;
    const relStart = Math.max(0, cue.startSec - hook.startSec);
    const relEnd = Math.min(clipDurationSec, cue.endSec - hook.startSec);
    if (relEnd - relStart < 0.2) continue;
    const adjustedStart =
      includeHookOverlay && relStart < hookEndOffset && relEnd > hookEndOffset
        ? hookEndOffset
        : relStart;
    if (relEnd - adjustedStart < 0.2) continue;
    relativeCues.push({
      startSec: Number(adjustedStart.toFixed(2)),
      endSec: Number(relEnd.toFixed(2)),
      text: cue.text
    });
  }

  return relativeCues;
}

export function renderWebVtt(cues: TranscriptCue[]): string {
  const body = cues.map(
    (cue, idx) =>
      `${idx + 1}\n${formatVttTimestamp(cue.startSec)} --> ${formatVttTimestamp(cue.endSec)}\n${cue.text}\n`
  );
  return ["WEBVTT", "", ...body].join("\n");
}

function renderSrt(cues: TranscriptCue[]): string {
  return cues
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatSrtTimestamp(cue.startSec)} --> ${formatSrtTimestamp(cue.endSec)}\n${cue.text}\n`
    )
    .join("\n");
}

function slugifyTitle(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "clip";
}

function escapeDrawtext(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

function buildVideoFilter(
  aspectRatio: SplitAspectRatio,
  hookText: string,
  applyDrawtext: boolean
): string {
  const filters: string[] = [];

  switch (aspectRatio) {
    case "9:16":
      filters.push(
        "crop=trunc(min(iw\\,ih*9/16)/2)*2:trunc(min(ih\\,iw*16/9)/2)*2",
        "scale=720:1280:flags=lanczos",
        "setsar=1"
      );
      break;
    case "1:1":
      filters.push(
        "crop=trunc(min(iw\\,ih)/2)*2:trunc(min(iw\\,ih)/2)*2",
        "scale=720:720:flags=lanczos",
        "setsar=1"
      );
      break;
    case "16:9":
      filters.push(
        "crop=trunc(min(iw\\,ih*16/9)/2)*2:trunc(min(ih\\,iw*9/16)/2)*2",
        "scale=1280:720:flags=lanczos",
        "setsar=1"
      );
      break;
    case "original":
      filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2");
      break;
  }

  if (applyDrawtext && hookText.trim()) {
    const wrapped = hookText.trim().slice(0, 64);
    filters.push(
      `drawtext=text='${escapeDrawtext(wrapped)}':fontcolor=white:fontsize=34:box=1:boxcolor=black@0.65:boxborderw=14:x=(w-text_w)/2:y=h*0.14:enable='between(t,0,3.5)'`
    );
  }

  return filters.join(",");
}

export interface SplitVideoInput {
  jobId: string;
  sourceFilePath: string;
  outputDir: string;
  hooks: GeneratedHook[];
  cues: TranscriptCue[];
  aspectRatio: SplitAspectRatio;
  includeHookOverlay: boolean;
  onClipProgress?: (completed: number, total: number) => void;
}

/**
 * Splits a source video into downloadable MP4 clips + VTT captions aligned with generated hooks.
 */
export async function splitVideoIntoClips(
  input: SplitVideoInput
): Promise<SplitClipResult[]> {
  const caps = await checkFfmpegCapabilities();
  if (!caps.ffmpegAvailable || !caps.ffprobeAvailable) {
    throw new Error(
      "ffmpeg and ffprobe must be installed on PATH to split video files."
    );
  }

  const probe = await probeVideo(input.sourceFilePath);
  if (!probe.hasVideo) {
    throw new Error("Input file does not contain a video stream.");
  }

  await mkdir(input.outputDir, { recursive: true });
  const results: SplitClipResult[] = [];

  for (let i = 0; i < input.hooks.length; i++) {
    const hook = input.hooks[i];
    if (!hook) continue;

    const clampedStart = Math.max(0, Math.min(probe.durationSec - 0.5, hook.startSec));
    const clampedEnd = Math.max(
      clampedStart + 0.5,
      Math.min(probe.durationSec, hook.endSec)
    );
    const durationSec = Number((clampedEnd - clampedStart).toFixed(2));

    const numPrefix = String(i + 1).padStart(2, "0");
    const slug = slugifyTitle(hook.hookText);
    const outputFileName = `clip-${numPrefix}-${slug}.mp4`;
    const vttFileName = `clip-${numPrefix}-${slug}.vtt`;
    const outputPath = join(input.outputDir, outputFileName);
    const vttPath = join(input.outputDir, vttFileName);
    const tempSrtPath = join(input.outputDir, `.tmp-${numPrefix}.srt`);

    const relativeCues = buildClipRelativeCues(
      { ...hook, startSec: clampedStart, endSec: clampedEnd },
      input.cues,
      durationSec,
      input.includeHookOverlay
    );
    await writeFile(vttPath, renderWebVtt(relativeCues), "utf8");

    const hasSubtitles = relativeCues.length > 0;
    if (hasSubtitles) {
      await writeFile(tempSrtPath, renderSrt(relativeCues), "utf8");
    }

    const videoFilter = buildVideoFilter(
      input.aspectRatio,
      hook.hookText,
      input.includeHookOverlay && caps.drawtextAvailable
    );

    const args: string[] = [
      "-y",
      "-ss",
      String(clampedStart),
      "-i",
      input.sourceFilePath
    ];

    if (hasSubtitles) {
      args.push("-i", tempSrtPath);
    }

    args.push(
      "-t",
      String(durationSec),
      "-map",
      "0:v:0"
    );

    if (probe.hasAudio) {
      args.push("-map", "0:a:0");
    }
    if (hasSubtitles) {
      args.push("-map", "1:0");
    }

    args.push(
      "-vf",
      videoFilter,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "23",
      "-pix_fmt",
      "yuv420p"
    );

    if (probe.hasAudio) {
      args.push("-c:a", "aac", "-b:a", "128k");
    }

    if (hasSubtitles) {
      args.push("-c:s", "mov_text", "-metadata:s:s:0", "language=eng");
    }

    args.push("-movflags", "+faststart", outputPath);

    try {
      await execFileAsync("ffmpeg", args, {
        timeout: 180_000,
        maxBuffer: 10 * 1024 * 1024
      });
    } finally {
      if (hasSubtitles) {
        await rm(tempSrtPath, { force: true }).catch(() => undefined);
      }
    }

    const fileStats = await stat(outputPath);
    const clipId = `${input.jobId}-clip-${numPrefix}`;
    results.push({
      id: clipId,
      index: i + 1,
      title: hook.hookText,
      startSec: Number(clampedStart.toFixed(2)),
      endSec: Number(clampedEnd.toFixed(2)),
      durationSec,
      aspectRatio: input.aspectRatio,
      hook: {
        ...hook,
        startSec: Number(clampedStart.toFixed(2)),
        endSec: Number(clampedEnd.toFixed(2))
      },
      outputFileName,
      outputPath,
      sizeBytes: fileStats.size,
      vttFileName,
      vttPath,
      downloadUrl: `/api/jobs/${input.jobId}/clips/${encodeURIComponent(outputFileName)}?download=1`,
      streamUrl: `/api/jobs/${input.jobId}/clips/${encodeURIComponent(outputFileName)}`,
      vttUrl: `/api/jobs/${input.jobId}/clips/${encodeURIComponent(vttFileName)}?download=1`
    });

    input.onClipProgress?.(i + 1, input.hooks.length);
  }

  return results;
}
