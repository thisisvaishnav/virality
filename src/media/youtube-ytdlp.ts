import { execFile } from "node:child_process";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { VideoId } from "../caption/types.ts";
import { NOOP_TELEMETRY_SCOPE } from "../telemetry/collector.ts";
import type { TelemetryScope } from "../telemetry/types.ts";
import { probeDurationMs } from "./ffprobe.ts";
import { MediaAcquisitionError, type MediaAsset, type MediaProvider } from "./port.ts";

const execFileAsync = promisify(execFile);

export interface YtDlpCommand {
  readonly executable: string;
  readonly baseArgs: readonly string[];
}

export type CommandRunner = (executable: string, args: readonly string[]) => Promise<void>;

export interface ResolveYtDlpOptions {
  readonly bypassCache?: boolean;
  readonly probe?: CommandRunner;
}

export interface YouTubeMediaOptions {
  readonly cacheDir: string;
  readonly maxHeight?: number;
  readonly ytDlpCommand?: YtDlpCommand;
  readonly resolveCommand?: () => Promise<YtDlpCommand>;
  readonly runCommand?: CommandRunner;
}

const DEFAULT_MAX_HEIGHT = 720;

let cachedYtDlpCommandPromise: Promise<YtDlpCommand> | null = null;

async function defaultCommandRunner(executable: string, args: readonly string[]): Promise<void> {
  await execFileAsync(executable, [...args]);
}

async function detectYtDlpCommand(probe: CommandRunner): Promise<YtDlpCommand> {
  const candidates: readonly YtDlpCommand[] = [
    { executable: "yt-dlp", baseArgs: [] },
    { executable: "uvx", baseArgs: ["yt-dlp"] },
  ];

  const failures: string[] = [];
  for (const candidate of candidates) {
    try {
      await probe(candidate.executable, [...candidate.baseArgs, "--version"]);
      return candidate;
    } catch (err) {
      failures.push(`${[candidate.executable, ...candidate.baseArgs].join(" ")}: ${String(err)}`);
    }
  }

  throw new MediaAcquisitionError(
    `Neither 'yt-dlp' nor 'uvx yt-dlp' is available: ${failures.join("; ")}`,
  );
}

/**
 * Resolves the yt-dlp binary (`yt-dlp` or `uvx yt-dlp`), caching the result per process.
 */
export async function resolveYtDlpCommand(options?: ResolveYtDlpOptions): Promise<YtDlpCommand> {
  if (options?.probe || options?.bypassCache) {
    return detectYtDlpCommand(options.probe ?? defaultCommandRunner);
  }

  if (!cachedYtDlpCommandPromise) {
    cachedYtDlpCommandPromise = detectYtDlpCommand(defaultCommandRunner).catch((err: unknown) => {
      cachedYtDlpCommandPromise = null;
      throw err;
    });
  }

  return cachedYtDlpCommandPromise;
}

async function isNonEmptyFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

/**
 * Acquires source media exclusively from a YouTube VideoId via yt-dlp, caching by <videoId>.mp4.
 */
export class YouTubeYtDlpMediaProvider implements MediaProvider {
  readonly name = "youtube-ytdlp";
  private readonly cacheDir: string;
  private readonly maxHeight: number;
  private readonly resolveDownloaderFn: () => Promise<YtDlpCommand>;
  private readonly runCommand: CommandRunner;
  private readonly inFlight = new Map<VideoId, Promise<MediaAsset>>();

  constructor(opts: YouTubeMediaOptions) {
    this.cacheDir = opts.cacheDir;
    this.maxHeight = opts.maxHeight ?? DEFAULT_MAX_HEIGHT;
    if (opts.ytDlpCommand) {
      const fixedCommand = opts.ytDlpCommand;
      this.resolveDownloaderFn = async () => fixedCommand;
    } else if (opts.resolveCommand) {
      this.resolveDownloaderFn = opts.resolveCommand;
    } else {
      this.resolveDownloaderFn = () => resolveYtDlpCommand();
    }
    this.runCommand = opts.runCommand ?? defaultCommandRunner;
  }

  acquire(videoId: VideoId, telemetry?: TelemetryScope): Promise<MediaAsset> {
    const existing = this.inFlight.get(videoId);
    if (existing) {
      return existing;
    }

    const scope = telemetry ?? NOOP_TELEMETRY_SCOPE;
    const pending = this.acquireOnce(videoId, scope).finally(() => {
      if (this.inFlight.get(videoId) === pending) {
        this.inFlight.delete(videoId);
      }
    });
    this.inFlight.set(videoId, pending);
    return pending;
  }

  private async acquireOnce(videoId: VideoId, scope: TelemetryScope): Promise<MediaAsset> {
    await mkdir(this.cacheDir, { recursive: true });
    const outPath = join(this.cacheDir, `${videoId}.mp4`);

    const cached = await scope.measure(
      "media.acquire",
      "media.cacheCheck",
      () => isNonEmptyFile(outPath),
      { videoId },
    );

    if (!cached) {
      const cmd = await scope.measure(
        "media.acquire",
        "media.resolveDownloader",
        () => this.resolveDownloaderFn(),
        { videoId },
      );

      const tempPath = join(this.cacheDir, `${videoId}.${process.pid}.${Date.now()}.tmp.mp4`);
      try {
        await scope.measure(
          "media.acquire",
          "media.ytdlpDownload",
          () => this.downloadToPath(cmd, videoId, tempPath),
          { videoId, maxHeight: this.maxHeight, executable: cmd.executable },
        );
        const durationMs = await probeDurationMs(tempPath, scope);
        await rename(tempPath, outPath);
        return { videoId, filePath: outPath, durationMs };
      } catch (err) {
        await rm(tempPath, { force: true }).catch(() => {});
        throw err;
      }
    }

    const durationMs = await probeDurationMs(outPath, scope);
    return { videoId, filePath: outPath, durationMs };
  }

  private async downloadToPath(
    cmd: YtDlpCommand,
    videoId: VideoId,
    targetPath: string,
  ): Promise<void> {
    const url = `https://www.youtube.com/watch?v=${videoId}`;
    const formatSelector = `bv*[height<=${this.maxHeight}][vcodec^=avc1][ext=mp4]+ba[ext=m4a]/bv*[height<=${this.maxHeight}][ext=mp4]+ba[ext=m4a]/b[height<=${this.maxHeight}][ext=mp4]/b`;
    const args = [
      ...cmd.baseArgs,
      "--no-playlist",
      "--no-warnings",
      "--concurrent-fragments",
      "4",
      "-f",
      formatSelector,
      "--merge-output-format",
      "mp4",
      "-o",
      targetPath,
      url,
    ];

    try {
      await this.runCommand(cmd.executable, args);
    } catch (err) {
      throw new MediaAcquisitionError(
        `yt-dlp failed for ${url} (via ${cmd.executable}): ${String(err)}`,
      );
    }
  }
}
