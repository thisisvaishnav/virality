import { execFile } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { VideoId } from "../caption/types.ts";
import { probeDurationMs } from "./ffprobe.ts";
import { MediaAcquisitionError, type MediaAsset, type MediaProvider } from "./port.ts";

const execFileAsync = promisify(execFile);

export interface YouTubeMediaOptions {
  readonly cacheDir: string;
  readonly maxHeight?: number;
}

/**
 * Acquires source media exclusively from a YouTube VideoId via yt-dlp, caching by <videoId>.mp4.
 */
export class YouTubeYtDlpMediaProvider implements MediaProvider {
  readonly name = "youtube-ytdlp";
  private readonly cacheDir: string;
  private readonly maxHeight: number;

  constructor(opts: YouTubeMediaOptions) {
    this.cacheDir = opts.cacheDir;
    this.maxHeight = opts.maxHeight ?? 1080;
  }

  async acquire(videoId: VideoId): Promise<MediaAsset> {
    await mkdir(this.cacheDir, { recursive: true });
    const outPath = join(this.cacheDir, `${videoId}.mp4`);

    const cached = await this.exists(outPath);
    if (!cached) {
      const url = `https://www.youtube.com/watch?v=${videoId}`;
      const formatSelector = `bv*[height<=${this.maxHeight}][ext=mp4]+ba[ext=m4a]/b[height<=${this.maxHeight}][ext=mp4]/b[ext=mp4]/b`;

      try {
        await execFileAsync("yt-dlp", [
          "--no-playlist",
          "-f",
          formatSelector,
          "--merge-output-format",
          "mp4",
          "-o",
          outPath,
          url,
        ]);
      } catch (err) {
        throw new MediaAcquisitionError(
          `yt-dlp failed for ${url} (ensure yt-dlp is installed and the video is accessible): ${String(err)}`,
        );
      }
    }

    const durationMs = await probeDurationMs(outPath);
    return { videoId, filePath: outPath, durationMs };
  }

  private async exists(filePath: string): Promise<boolean> {
    try {
      await access(filePath);
      return true;
    } catch {
      return false;
    }
  }
}
