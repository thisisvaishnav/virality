import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NOOP_TELEMETRY_SCOPE } from "../telemetry/collector.ts";
import type { TelemetryScope } from "../telemetry/types.ts";
import { MediaAcquisitionError } from "./port.ts";

const execFileAsync = promisify(execFile);

export interface VideoStreamInfo {
  readonly width: number;
  readonly height: number;
  readonly codecName: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseVideoStreamJson(raw: string, filePath: string): VideoStreamInfo {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new MediaAcquisitionError(`Invalid ffprobe JSON for ${filePath}: ${String(err)}`);
  }

  if (!isRecord(parsed) || !Array.isArray(parsed["streams"])) {
    throw new MediaAcquisitionError(`Missing streams array in ffprobe output for ${filePath}`);
  }

  for (const stream of parsed["streams"]) {
    if (!isRecord(stream)) continue;
    const width = stream["width"];
    const height = stream["height"];
    const codecName = stream["codec_name"];
    if (
      typeof width === "number" &&
      Number.isFinite(width) &&
      width > 0 &&
      typeof height === "number" &&
      Number.isFinite(height) &&
      height > 0 &&
      typeof codecName === "string" &&
      codecName.length > 0
    ) {
      return { width, height, codecName };
    }
  }

  throw new MediaAcquisitionError(`No valid video stream found in ${filePath}`);
}

export async function probeDurationMs(
  filePath: string,
  telemetry?: TelemetryScope,
): Promise<number> {
  const scope = telemetry ?? NOOP_TELEMETRY_SCOPE;
  return scope.measure("media.acquire", "media.probeDuration", async () => {
    try {
      const { stdout } = await execFileAsync("ffprobe", [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        filePath,
      ]);
      const seconds = Number.parseFloat(stdout.trim());
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new MediaAcquisitionError(`Invalid duration probed from ${filePath}: ${stdout.trim()}`);
      }
      return Math.round(seconds * 1000);
    } catch (err) {
      if (err instanceof MediaAcquisitionError) throw err;
      throw new MediaAcquisitionError(`ffprobe failed for ${filePath}: ${String(err)}`);
    }
  });
}

export async function probeVideoStream(filePath: string): Promise<VideoStreamInfo> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height,codec_name",
      "-of",
      "json",
      filePath,
    ]);
    return parseVideoStreamJson(stdout, filePath);
  } catch (err) {
    if (err instanceof MediaAcquisitionError) throw err;
    throw new MediaAcquisitionError(`ffprobe video stream check failed for ${filePath}: ${String(err)}`);
  }
}
