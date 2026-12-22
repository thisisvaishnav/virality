import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { NativeJobLimiter } from "./native-job-limiter.js";
import { createRenderScratch, runLockedMediaCommand } from "./native-render-files.js";
import type { YouTubeRenderSegment, YouTubeSectionFetcher } from "./ports.js";
import { SegmentError } from "./node-youtube-segment.js";
import type { YouTubePreviewInput, YouTubePreviewResult } from "./ports.js";

const maxPreviewInput = 16 * 1024 ** 2;
const maxPreviewOutput = 8 * 1024 ** 2;

/** Low-resolution source preview only; no export record, billing, or retained media. */
export function makeNodeYouTubePreview(options: {
  youtubeMoments: YouTubeSectionFetcher;
  timeoutMs?: number;
  scratchRoot: string;
  ffmpegThreads?: number;
  limiter: NativeJobLimiter;
  shutdownSignal?: AbortSignal;
}) {
  return async (input: YouTubePreviewInput): Promise<YouTubePreviewResult> => {
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(options.timeoutMs ?? 30_000),
      ...(options.shutdownSignal ? [options.shutdownSignal] : [])]);
    try {
      return await options.limiter.run(async () => {
        const scratch = await createRenderScratch(options.scratchRoot);
        const lockFds = scratch.fd === undefined ? [] : [scratch.fd];
        const run = (exe: string, args: string[]) => runLockedMediaCommand(exe, args, {
          signal, lockFds, maxBuffer: 4096
        });
        let section: YouTubeRenderSegment | undefined;
        try {
          const source = section = await options.youtubeMoments({
            ...input, signal, tempRoot: scratch.path, lockFds, desiredResolution: 480,
            maxInputBytes: maxPreviewInput, timeoutMs: options.timeoutMs ?? 22_000
          });
          const start = input.startSec - source.sourceTimeAtLocalZeroSec;
          const duration = input.endSec - input.startSec;
          const out = join(scratch.path, "preview.mp4");
          const threads = String(options.ffmpegThreads ?? 2);
          await run("ffmpeg", [
            "-v", "error", "-nostdin", "-filter_threads", "1", "-threads", threads,
            "-ss", String(start), "-protocol_whitelist", "file", "-f", "matroska", "-i", source.path,
            "-t", String(duration), "-map", "0:v:0", "-map", "0:a:0", "-map_metadata", "-1",
            "-vf", "fps=24,drawtext=text=Virality Preview:x=12:y=h-th-12:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.65",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-threads:v", threads,
            "-b:v", "700k", "-maxrate", "800k", "-bufsize", "1600k", "-c:a", "aac", "-b:a", "64k",
            "-movflags", "+faststart", "-fs", String(maxPreviewOutput), out
          ]);
          const size = (await stat(out)).size;
          const { stdout } = await run("ffprobe", ["-v", "error", "-protocol_whitelist", "file",
            "-show_entries", "format=duration", "-of", "csv=p=0", "-i", out]);
          if (!size || size > maxPreviewOutput || !Number.isFinite(Number(stdout)) ||
              Math.abs(Number(stdout) - duration) > 0.25) {
            return { ok: false, code: "budget_exceeded", message: "This preview exceeds its media limit. Try a shorter selection or upload the original." };
          }
          return { ok: true, mediaBytes: await readFile(out) };
        } finally {
          try { await section?.dispose(); } finally { await scratch.dispose(); }
        }
      }, signal);
    } catch (error) {
      if (error instanceof SegmentError) {
        if (error.code === "budget_exceeded") return { ok: false, code: "budget_exceeded", message: error.message };
        if (!["transfer_failed", "timed_out", "cancelled"].includes(error.code)) {
          return { ok: false, code: "unavailable", message: "No verified 360p/480p preview is available for this moment. Export the clip or upload the original." };
        }
      }
      return { ok: false, code: "retryable", message: "Preview couldn’t finish. Try again, or upload the original." };
    }
  };
}
