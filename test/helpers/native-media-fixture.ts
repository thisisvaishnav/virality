import { execFile } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const SYNTHETIC_DURATION_SEC = 10;
export const SYNTHETIC_FRAME_RATE = 12;
export const SYNTHETIC_TRANSCRIPT_TEXT = "A deterministic caption from the supplied transcript.";
export const SYNTHETIC_TRANSCRIPT = [
  "WEBVTT",
  "",
  "00:00:02.000 --> 00:00:08.000",
  SYNTHETIC_TRANSCRIPT_TEXT,
  ""
].join("\n");

/** Creates rights-free test material using only FFmpeg's local synthetic sources. */
export async function createSyntheticMediaFixture(tempDir: string, durationSec = SYNTHETIC_DURATION_SEC): Promise<string> {
  if (!isAbsolute(tempDir)) throw new Error("Fixture requires an absolute temporary directory.");
  const path = join(tempDir, "synthetic-source.mp4");
  await execFileAsync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
    "-f", "lavfi", "-i", `testsrc2=size=320x180:rate=${SYNTHETIC_FRAME_RATE}`,
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", String(durationSec),
    "-c:v", "libx264", "-preset", "fast", "-threads:v", "1", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "64k",
    "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
    "-map_metadata", "-1", path
  ], { timeout: 30_000 });
  return path;
}
