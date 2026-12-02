import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { MediaAcquisitionError } from "./port.ts";

const execFileAsync = promisify(execFile);

export async function probeDurationMs(filePath: string): Promise<number> {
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
}
