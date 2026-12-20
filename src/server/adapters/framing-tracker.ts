import { spawn } from "node:child_process";
import type { FramingTemplateV1, FramingWarning } from "../../shared/framing.js";

const SCENE_CUT_THRESHOLD = 0.35;
const SCENE_WARNING_WINDOW_SEC = 1.5;
const MAX_SCENE_WARNINGS_PER_CAMERA = 12;

/**
 * Pure helper: converts detected scene-cut timestamps (relative to clip start)
 * into source-relative FramingWarning intervals while preserving camera identity.
 */
export function buildSceneCutWarnings(input: {
  framing: FramingTemplateV1;
  startSec: number;
  endSec: number;
  cutOffsetsSec: readonly number[];
}): FramingWarning[] {
  if (input.framing.tracking !== "face" || input.cutOffsetsSec.length === 0) {
    return [];
  }
  const duration = Math.max(0, input.endSec - input.startSec);
  if (duration <= 0) return [];

  const uniqueCuts: number[] = [];
  for (const offset of [...input.cutOffsetsSec].sort((a, b) => a - b)) {
    if (!Number.isFinite(offset) || offset <= 0.1 || offset >= duration - 0.1) {
      continue;
    }
    const prev = uniqueCuts.at(-1);
    if (prev !== undefined && offset - prev < 0.75) {
      continue;
    }
    uniqueCuts.push(offset);
  }

  const warnings: FramingWarning[] = [];
  for (const region of input.framing.regions) {
    let added = 0;
    for (const offset of uniqueCuts) {
      if (added >= MAX_SCENE_WARNINGS_PER_CAMERA) break;
      const warnStart = Math.round((input.startSec + offset) * 100) / 100;
      const warnEnd = Math.round(Math.min(input.endSec, warnStart + SCENE_WARNING_WINDOW_SEC) * 100) / 100;
      if (warnEnd > warnStart) {
        warnings.push({
          startSec: warnStart,
          endSec: warnEnd,
          cameraId: region.id,
          reason: "scene_cut"
        });
        added += 1;
      }
    }
  }
  return warnings;
}

/**
 * Parses `pts_time:` offsets from FFmpeg `showinfo` stderr lines.
 */
export function parseShowinfoTimestamps(stderr: string): number[] {
  const results: number[] = [];
  for (const match of stderr.matchAll(/pts_time:\s*([\d.]+)/gu)) {
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 0) {
      results.push(value);
    }
  }
  return results;
}

/**
 * Detects abrupt scene cuts in a bounded source clip window so face-following
 * can hold the last safe saved crop and flag review intervals without ever
 * swapping cam1/cam2 identities.
 */
export async function detectClipSceneCuts(input: {
  ffmpegPath: string;
  sourcePath: string;
  inputFormat: "mov" | "matroska";
  localSeekSec: number;
  durationSec: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  lockFds?: readonly number[];
}): Promise<number[]> {
  const timeoutMs = Math.min(input.timeoutMs ?? 10_000, 15_000);
  const lockFds = input.lockFds ?? [];

  return new Promise<number[]>((resolve) => {
    if (input.signal?.aborted) {
      resolve([]);
      return;
    }
    const args = [
      "-hide_banner", "-loglevel", "info", "-nostdin",
      "-ss", input.localSeekSec.toFixed(6),
      "-protocol_whitelist", "file", "-f", input.inputFormat,
      ...(input.inputFormat === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
      "-i", input.sourcePath,
      "-t", input.durationSec.toFixed(6),
      "-an", "-sn", "-dn",
      "-vf", `select='gt(scene\\,${SCENE_CUT_THRESHOLD})',showinfo`,
      "-f", "null", "-"
    ];

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(input.ffmpegPath, args, {
        shell: false,
        stdio: ["ignore", "ignore", "pipe", ...lockFds]
      });
    } catch {
      resolve([]);
      return;
    }

    let stderr = "";
    const maxStderrBytes = 256 * 1024;
    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderr.length < maxStderrBytes) {
        stderr += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      }
    });

    const stop = () => { child.kill("SIGKILL"); };
    const timer = setTimeout(stop, timeoutMs);
    timer.unref();
    input.signal?.addEventListener("abort", stop, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", stop);
    };

    child.once("error", () => {
      cleanup();
      resolve([]);
    });
    child.once("close", (code) => {
      cleanup();
      if (code !== 0 || input.signal?.aborted) {
        resolve([]);
        return;
      }
      resolve(parseShowinfoTimestamps(stderr));
    });
  });
}
