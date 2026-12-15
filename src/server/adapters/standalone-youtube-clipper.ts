import { execFile } from "node:child_process";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { SOURCE_UPLOAD_REQUIRED_MESSAGE } from "../../shared/youtube.js";
import { SegmentError } from "./node-youtube-segment.js";
import type { YouTubeSegmentRenderPort } from "./ports.js";

const outputLimit = 64 * 1024 * 1024;
const resultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
  z.object({ ok: z.literal(true), result: z.object({
    width: z.number().int().positive(), height: z.number().int().positive(),
    duration: z.number().positive(), audio_codec: z.string().min(1), fallback_used: z.boolean().optional()
  }) })
]);

export function parseStandaloneClipperResult(stdout: string, exitCode: number, resolution: number, seconds: number) {
  let result: z.infer<typeof resultSchema>;
  try { result = resultSchema.parse(JSON.parse(stdout)); }
  catch { throw new SegmentError("transfer_failed", "The source clipper did not return a valid result."); }
  if (!result.ok) {
    if (exitCode === 1 && result.error.code === "source_access_error") {
      throw new SegmentError("source_unavailable", SOURCE_UPLOAD_REQUIRED_MESSAGE);
    }
    const resolutionMissing = result.error.code === "resolution_unavailable";
    throw new SegmentError(resolutionMissing ? "resolution_unavailable" : "transfer_failed",
      resolutionMissing ? "The requested native resolution is not available." : "The source clipper could not produce this segment.");
  }
  const { width, height, duration, fallback_used: fallbackUsed } = result.result;
  if (exitCode !== 0 || fallbackUsed || Math.min(width, height) < resolution ||
      (resolution === 2160 && Math.max(width, height) < 3840) || Math.abs(duration - seconds) > 0.25) {
    throw new SegmentError("media_invalid", "The source clip did not match the requested time range or resolution.");
  }
  return duration;
}

export function createStandaloneClipperFetch(python: string, script: string): YouTubeSegmentRenderPort["fetch"] {
  if (!isAbsolute(python) || !isAbsolute(script)) throw new Error("The staging clipper requires absolute Python and script paths.");
  return async input => {
    const { videoId, startSec, endSec, tempRoot, signal } = input;
    const seconds = endSec - startSec;
    if (!/^[A-Za-z0-9_-]{11}$/u.test(videoId) || !tempRoot || !isAbsolute(tempRoot) ||
        !Number.isFinite(startSec) || !Number.isFinite(seconds) || startSec < 0 || seconds <= 0 || seconds > 60) {
      throw new SegmentError("invalid_request", "The selected source interval is invalid.");
    }
    const resolution = input.resolution === "2160p" ? 2160 : input.resolution === "1080p" ? 1080 : 720;
    signal?.throwIfAborted();
    const dir = await mkdtemp(join(tempRoot, "standalone-"));
    const path = join(dir, "source.mp4");
    const dispose = () => rm(dir, { recursive: true, force: true });
    try {
      const result = await new Promise<{ stdout: string; code: number }>((resolve, reject) => {
        execFile("timeout", ["--kill-after=5s", "105s", "prlimit", `--fsize=${outputLimit}:${outputLimit}`, "--",
          python, script, `https://www.youtube.com/watch?v=${videoId}`, String(startSec), String(endSec),
          "--output", path, "--resolution", String(resolution), "--json"],
        { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, LANG: "C.UTF-8" }, signal, maxBuffer: 64 * 1024 },
        (error, stdout) => {
          const code = error?.code;
          if (error && typeof code !== "number") reject(error);
          else resolve({ stdout, code: typeof code === "number" ? code : 0 });
        });
      });
      const durationSec = parseStandaloneClipperResult(result.stdout, result.code, resolution, seconds);
      const file = await lstat(path);
      if (!file.isFile() || file.size <= 0 || file.size > outputLimit) {
        throw new SegmentError("media_invalid", "The source clip did not produce a valid private file.");
      }
      return { path, inputFormat: "mov", durationSec, sourceTimeAtLocalZeroSec: startSec, dispose };
    } catch (error) {
      await dispose();
      if (error instanceof SegmentError) throw error;
      throw new SegmentError("transfer_failed", "The source clipper did not complete this export.");
    }
  };
}
