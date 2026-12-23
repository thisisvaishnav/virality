import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { NativeJobLimiter } from "./native-job-limiter.js";
import { createRenderScratch, runLockedMediaCommand } from "./native-render-files.js";
import type { YouTubeRenderSegment, YouTubeSectionFetcher } from "./ports.js";
import type { makeNodeSourceResolver } from "./node-source-resolver.js";
import { SegmentError } from "./node-youtube-segment.js";
import { MediaProviderFailure } from "./media-provider-failure.js";
import type { StoredMomentPreviewInput, YouTubePreviewInput, YouTubePreviewResult } from "./ports.js";

const maxPreviewInput = 16 * 1024 ** 2;
const maxPreviewOutput = 8 * 1024 ** 2;

/** Low-resolution source preview only; no export record, billing, or retained media. */
interface PreviewOptions {
  timeoutMs?: number;
  scratchRoot: string;
  ffmpegThreads?: number;
  limiter: NativeJobLimiter;
  shutdownSignal?: AbortSignal;
  onDiagnostic?: (event: { stage: "acquire" | "remux" | "encode" | "verify"; status: "started" | "completed" | "failed"; reason?: string }) => void;
}

type PreviewAcquisition = { signal: AbortSignal; tempRoot: string; lockFds: readonly number[] };
function makeNodeMomentPreview<T extends StoredMomentPreviewInput>(options: PreviewOptions & {
  acquire(input: T, context: PreviewAcquisition): Promise<YouTubeRenderSegment>; stored?: boolean;
}) {
  return async (input: T): Promise<YouTubePreviewResult> => {
    let stage: "acquire" | "remux" | "encode" | "verify" = "acquire";
    const report = (status: "started" | "completed" | "failed", reason?: string) => {
      try { options.onDiagnostic?.({ stage, status, reason }); } catch { /* Diagnostics are best-effort. */ }
    };
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(options.timeoutMs ?? 30_000),
      ...(options.shutdownSignal ? [options.shutdownSignal] : [])]);
    if (!Number.isFinite(input.startSec) || !Number.isFinite(input.endSec) || input.startSec < 0 ||
        input.endSec <= input.startSec || input.endSec - input.startSec > 60) {
      return { ok: false, code: "unavailable", message: "Choose a moment of up to 60 seconds to preview." };
    }
    try {
      return await options.limiter.run(async () => {
        const scratch = await createRenderScratch(options.scratchRoot);
        const lockFds = scratch.fd === undefined ? [] : [scratch.fd];
        const run = (exe: string, args: string[]) => runLockedMediaCommand(exe, args, {
          signal, lockFds, maxBuffer: 4096
        });
        let section: YouTubeRenderSegment | undefined;
        try {
          report("started");
          const source = section = await options.acquire(input, { signal, tempRoot: scratch.path, lockFds });
          report("completed");
          const start = input.startSec - source.sourceTimeAtLocalZeroSec;
          const duration = input.endSec - input.startSec;
          const out = join(scratch.path, "preview.mp4");
          const threads = String(options.ffmpegThreads ?? 2);
          // Authenticated exact sections can encode the preview during acquisition. Indexed
          // windows still get one bounded encode here, with a precise local seek and watermark.
          const prepared = source.previewPrepared === true && Math.abs(start) < 1e-6 &&
            Math.abs(source.durationSec - duration) <= .25;
          stage = prepared ? "remux" : "encode"; report("started");
          if (prepared) await run("ffmpeg", [
            "-v", "error", "-nostdin", "-protocol_whitelist", "file", "-f", source.inputFormat,
            ...(source.inputFormat === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []), "-i", source.path, "-map", "0:v:0", "-map", "0:a:0", "-map_metadata", "-1",
            "-c", "copy", "-movflags", "+faststart", "-fs", String(maxPreviewOutput), out
          ]);
          else await run("ffmpeg", [
            "-v", "error", "-nostdin", "-filter_threads", "1", "-threads", threads, "-max_pixels", "36000000",
            "-ss", String(start), "-protocol_whitelist", "file", "-f", source.inputFormat,
            ...(source.inputFormat === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []), "-i", source.path,
            "-t", String(duration), "-map", "0:V:0", "-map", options.stored ? "0:a:0?" : "0:a:0", "-map_metadata", "-1",
            "-vf", `fps=24,${options.stored ? "scale=w='min(iw,if(gte(iw,ih),854,480))':h='min(ih,if(gte(iw,ih),480,854))':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1," : ""}drawtext=text=Virality Preview:x=12:y=h-th-12:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.65`,
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-threads:v", threads,
            "-b:v", "700k", "-maxrate", "800k", "-bufsize", "1600k", "-c:a", "aac", "-b:a", "64k",
            "-movflags", "+faststart", "-fs", String(maxPreviewOutput), out
          ]);
          report("completed"); stage = "verify"; report("started");
          const size = (await stat(out)).size;
          const { stdout } = await run("ffprobe", ["-v", "error", "-protocol_whitelist", "file",
            "-show_entries", "format=duration", "-of", "csv=p=0", "-i", out]);
          if (!size || size > maxPreviewOutput || !Number.isFinite(Number(stdout)) ||
              Math.abs(Number(stdout) - duration) > 0.25) {
            report("failed", "output_size_or_duration");
            return { ok: false, code: "budget_exceeded", message: "This preview exceeds its media limit. Try a shorter selection." };
          }
          report("completed");
          return { ok: true, mediaBytes: await readFile(out) };
        } finally {
          try { await section?.dispose(); } finally { await scratch.dispose(); }
        }
      }, signal);
    } catch (error) {
      report("failed", signal.aborted ? "deadline_or_cancellation" : error instanceof MediaProviderFailure ? error.diagnosticHint ?? error.code
        : error instanceof SegmentError ? error.code : "native_operation_failed");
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

export function makeNodeYouTubePreview(options: PreviewOptions & { youtubeMoments: YouTubeSectionFetcher }) {
  return makeNodeMomentPreview<YouTubePreviewInput>({ ...options, acquire: (input, context) => options.youtubeMoments({
    ...input, ...context, desiredResolution: 480, maxInputBytes: maxPreviewInput,
    timeoutMs: options.timeoutMs ?? 22_000, purpose: "preview"
  }) });
}

export function makeNodeStoredMomentPreview(options: PreviewOptions & { resolveSource: ReturnType<typeof makeNodeSourceResolver> }) {
  return makeNodeMomentPreview<StoredMomentPreviewInput>({ ...options, stored: true, acquire: async input => {
    const source = await options.resolveSource(input);
    return { ...source, sourceTimeAtLocalZeroSec: 0, dispose: async () => {} };
  } });
}
