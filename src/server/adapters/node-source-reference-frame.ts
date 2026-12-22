import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { NativeJobLimiter } from "./native-job-limiter.js";
import { createRenderScratch, runLockedMediaCommand } from "./native-render-files.js";
import type { YouTubeRenderSegment, YouTubeSectionFetcher } from "./ports.js";
import type { makeAuthorizedYouTubeSourceLookup, makeNodeSourceResolver } from "./node-source-resolver.js";
import { SegmentError } from "./node-youtube-segment.js";
import { SOURCE_REFERENCE_FRAME_MAX_BYTES, type SourceFramePort } from "./ports.js";

const maxRemoteInputBytes = 16 * 1024 ** 2;
const referenceFilter = [
  "scale=w='max(2,trunc(min(min(iw*sar,640),480*dar)/2)*2)':h='max(2,trunc(ow/dar/2)*2)'",
  "setsar=1",
  "metadata=mode=add:key=virality_frame:value=1",
  "metadata=mode=print:key=virality_frame:file=-"
].join(",");

function localMediaInput(media: { path: string; inputFormat: string }): string[] {
  return [
    "-protocol_whitelist", "file", "-f", media.inputFormat,
    ...(media.inputFormat === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
    "-i", media.path
  ];
}

type TimingProbe = {
  streams?: Array<{ start_time?: string; duration?: string; avg_frame_rate?: string }>;
  format?: { start_time?: string; duration?: string };
};

function uploadSeekTime(probe: TimingProbe, fraction: number): number | null {
  const stream = probe.streams?.[0];
  if (!stream) return null;
  const offset = Math.max(0, (Number(stream.start_time) || 0) - (Number(probe.format?.start_time) || 0));
  const streamDuration = Number(stream.duration);
  const duration = streamDuration > 0 ? streamDuration : Number(probe.format?.duration) - offset;
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const [numerator, denominator] = stream.avg_frame_rate?.split("/").map(Number) ?? [];
  const frameSec = numerator && denominator ? denominator / numerator : 0;
  // Duration is the end of presentation, not the timestamp of its final frame.
  return offset + Math.min(duration * fraction, Math.max(0, duration - frameSec));
}

/** A single upright, square-pixel JPEG; no playback, billing, or saved media. */
export function makeNodeSourceReferenceFrame(options: {
  resolveSource: ReturnType<typeof makeNodeSourceResolver>;
  youtubeMoments?: YouTubeSectionFetcher;
  timeoutMs?: number;
  resolveAuthorizedSource?: ReturnType<typeof makeAuthorizedYouTubeSourceLookup>;
  limiter: NativeJobLimiter;
  scratchRoot: string;
  ffmpegThreads: number;
  shutdownSignal?: AbortSignal;
}): SourceFramePort {
  return async (input) => {
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(options.timeoutMs ?? 30_000),
      ...(options.shutdownSignal ? [options.shutdownSignal] : [])]);
    const unavailable = { ok: false, code: "unavailable" } as const;
    if (input.kind === "youtube" && (!options.youtubeMoments || !options.resolveAuthorizedSource)) {
      return unavailable;
    }
    try {
      return await options.limiter.run(async () => {
        const scratch = await createRenderScratch(options.scratchRoot);
        const lockFds = scratch.fd === undefined ? [] : [scratch.fd];
        let section: YouTubeRenderSegment | undefined;
        try {
          let media: { path: string; inputFormat: string; sourceTimeAtLocalZeroSec: number };
          let target = input.timestampSec;
          if (input.kind === "youtube") {
            media = section = await options.youtubeMoments!({
              ...input, language: "auto", signal, tempRoot: scratch.path, lockFds, desiredResolution: 480,
              startSec: input.timestampSec, endSec: Math.min(input.timestampSec + 1, input.durationSec),
              maxInputBytes: maxRemoteInputBytes, timeoutMs: options.timeoutMs ?? 22_000
            });
          } else {
            const local = await options.resolveSource(input).catch(() => null);
            if (local?.durationSec !== input.durationSec) return unavailable;
            media = { ...local, sourceTimeAtLocalZeroSec: 0 };
            const { stdout } = await runLockedMediaCommand("ffprobe", [
              "-v", "error", "-probesize", "2097152", "-analyzeduration", "2000000",
              ...localMediaInput(media), "-select_streams", "V:0",
              "-show_entries", "stream=start_time,duration,avg_frame_rate:format=start_time,duration", "-of", "json"
            ], { signal, lockFds, maxBuffer: 4096, timeoutMs: 5000 });
            // Ingest rounds the duration up for billing, so it is not a frame timeline.
            const actual = uploadSeekTime(JSON.parse(stdout) as TimingProbe, input.timestampSec / input.durationSec);
            if (actual === null || actual >= input.durationSec) return unavailable;
            target = actual;
          }
          const localSeek = target - media.sourceTimeAtLocalZeroSec;
          if (!Number.isFinite(localSeek) || localSeek < 0) return unavailable;
          const out = join(scratch.path, "frame.jpg");
          const threads = String(options.ffmpegThreads);
          const { stdout } = await runLockedMediaCommand("ffmpeg", [
            "-v", "error", "-nostdin", "-filter_threads", "1", "-threads", threads,
            "-copyts", "-start_at_zero", "-ss", String(localSeek),
            ...localMediaInput(media),
            "-map", "0:V:0", "-an", "-sn", "-dn", "-frames:v", "1", "-vf", referenceFilter,
            "-fps_mode", "passthrough", "-q:v", "4", "-threads:v", "1", "-fs", String(SOURCE_REFERENCE_FRAME_MAX_BYTES),
            "-f", "image2", "-update", "1", out
          ], { signal, lockFds, maxBuffer: 4096 });
          const pts = stdout.match(/\bpts_time:([0-9.e+-]+)/u)?.[1];
          const timestampSec = Number(pts) + media.sourceTimeAtLocalZeroSec;
          if (!Number.isFinite(timestampSec) || timestampSec < target - 0.05) return unavailable;

          if (input.kind === "youtube") {
            const current = await options.resolveAuthorizedSource!(input);
            if (current?.videoId !== input.videoId || current.durationSec !== input.durationSec) return unavailable;
          }
          const size = (await stat(out)).size;
          if (!size || size > SOURCE_REFERENCE_FRAME_MAX_BYTES) return unavailable;
          const bytes = await readFile(out, { signal });
          return { ok: true, bytes, timestampSec };
        } finally {
          try { await section?.dispose(); } finally { await scratch.dispose(); }
        }
      }, signal);
    } catch (error) {
      if (error instanceof SegmentError && !["transfer_failed", "timed_out", "cancelled"].includes(error.code)) {
        return unavailable;
      }
      return { ok: false, code: "retryable" };
    }
  };
}
