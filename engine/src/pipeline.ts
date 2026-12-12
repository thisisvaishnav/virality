import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { generateYouTubeHooks, parseTranscriptText } from "./hook-generator.js";
import type {
  EngineJob,
  SplitOptions,
  TranscriptCue,
  VideoMetadata
} from "./types.js";
import {
  detectSpeechWindows,
  probeVideo,
  splitVideoIntoClips
} from "./video-splitter.js";
import {
  downloadYouTubeVideo,
  fetchYouTubeVideoInfo,
  type YouTubeFetchResult
} from "./youtube.js";
import { buildZipArchive, type ZipEntryInput } from "./zip.js";

export interface RunEngineJobInput {
  youtubeUrl?: string;
  localFilePath?: string;
  uploadedFile?: { fileName: string; bytes: Uint8Array };
  title?: string;
  rawTranscript?: string;
  options: SplitOptions;
  outputRootDir?: string;
  fetchImpl?: typeof fetch;
  youTubeFetcher?: (url: string) => Promise<YouTubeFetchResult>;
}

function sanitizeFileName(raw: string): string {
  const base = basename(raw).replace(/[^a-zA-Z0-9._-]+/g, "-");
  return base || "input.mp4";
}

export class EngineJobStore {
  private readonly jobs = new Map<string, EngineJob>();
  readonly outputRootDir: string;
  private readonly activeTasks = new Set<Promise<void>>();

  constructor(outputRootDir = resolve("engine/output")) {
    this.outputRootDir = outputRootDir;
  }

  getJob(jobId: string): EngineJob | null {
    return this.jobs.get(jobId) ?? null;
  }

  listJobs(): EngineJob[] {
    return [...this.jobs.values()].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
  }

  getJobDir(jobId: string): string {
    return join(this.outputRootDir, jobId);
  }

  resolveSafeClipPath(jobId: string, fileName: string): string | null {
    const safeName = basename(fileName);
    if (!safeName || safeName !== fileName || safeName.startsWith(".")) {
      return null;
    }
    const jobDir = resolve(this.getJobDir(jobId));
    const target = resolve(jobDir, safeName);
    if (!target.startsWith(`${jobDir}/`)) {
      return null;
    }
    return target;
  }

  async waitForAll(): Promise<void> {
    while (this.activeTasks.size > 0) {
      await Promise.all([...this.activeTasks]);
    }
  }

  createAndStartJob(input: Omit<RunEngineJobInput, "outputRootDir">): EngineJob {
    const id = randomUUID().slice(0, 12);
    const now = new Date().toISOString();
    const job: EngineJob = {
      id,
      status: "queued",
      stageMessage: "Queued video processing job...",
      progressPct: 0,
      createdAt: now,
      updatedAt: now,
      error: null,
      warning: null,
      metadata: null,
      transcriptCues: [],
      hooks: [],
      clips: [],
      downloadAllUrl: null
    };
    this.jobs.set(id, job);

    const task = this.executeJob(id, input).finally(() => {
      this.activeTasks.delete(task);
    });
    this.activeTasks.add(task);
    return job;
  }

  async runJobSync(input: Omit<RunEngineJobInput, "outputRootDir">): Promise<EngineJob> {
    const job = this.createAndStartJob(input);
    await this.waitForAll();
    return this.getJob(job.id) ?? job;
  }

  private updateJob(jobId: string, patch: Partial<EngineJob>): void {
    const existing = this.jobs.get(jobId);
    if (!existing) return;
    Object.assign(existing, patch, { updatedAt: new Date().toISOString() });
  }

  private async executeJob(
    jobId: string,
    input: Omit<RunEngineJobInput, "outputRootDir">
  ): Promise<void> {
    const jobDir = this.getJobDir(jobId);
    await mkdir(jobDir, { recursive: true });

    try {
      let metadata: VideoMetadata | null = null;
      let cues: TranscriptCue[] = [];
      let sourceFilePath: string | null = null;
      let warning: string | null = null;

      // 1. Handle YouTube metadata + captions (+ optional download)
      if (input.youtubeUrl?.trim()) {
        this.updateJob(jobId, {
          status: "fetching",
          stageMessage: "Fetching YouTube metadata & transcript...",
          progressPct: 12
        });

        const ytResult = input.youTubeFetcher
          ? await input.youTubeFetcher(input.youtubeUrl.trim())
          : await fetchYouTubeVideoInfo(input.youtubeUrl.trim(), {
              language: input.options.language,
              fetchImpl: input.fetchImpl
            });

        if (!ytResult.ok) {
          throw new Error(ytResult.reason);
        }

        metadata = ytResult.metadata;
        cues = ytResult.cues;
      }

      // 2. Handle uploaded file or local file path
      if (input.uploadedFile) {
        this.updateJob(jobId, {
          status: "fetching",
          stageMessage: "Saving uploaded video file...",
          progressPct: 22
        });
        const destPath = join(
          jobDir,
          `source-${sanitizeFileName(input.uploadedFile.fileName)}`
        );
        await writeFile(destPath, input.uploadedFile.bytes);
        sourceFilePath = destPath;
        if (!metadata) {
          metadata = {
            videoId: null,
            title:
              input.title?.trim() ||
              input.uploadedFile.fileName.replace(/\.[^.]+$/, ""),
            authorName: null,
            thumbnailUrl: null,
            durationSec: 0,
            sourceType: "upload"
          };
        }
      } else if (input.localFilePath?.trim()) {
        const resolvedLocal = resolve(input.localFilePath.trim());
        if (!existsSync(resolvedLocal)) {
          throw new Error(`Local video file not found: ${resolvedLocal}`);
        }
        const fileStat = await stat(resolvedLocal);
        if (!fileStat.isFile()) {
          throw new Error(`Path is not a file: ${resolvedLocal}`);
        }
        sourceFilePath = resolvedLocal;
        if (!metadata) {
          metadata = {
            videoId: null,
            title:
              input.title?.trim() ||
              basename(resolvedLocal).replace(/\.[^.]+$/, ""),
            authorName: null,
            thumbnailUrl: null,
            durationSec: 0,
            sourceType: "local_file"
          };
        }
      } else if (input.youtubeUrl?.trim()) {
        // Attempt yt-dlp download when only a YouTube URL is provided
        this.updateJob(jobId, {
          status: "fetching",
          stageMessage: "Downloading YouTube video for splitting...",
          progressPct: 24
        });
        const dl = await downloadYouTubeVideo(input.youtubeUrl.trim(), jobDir);
        if (dl.ok) {
          sourceFilePath = dl.filePath;
        } else {
          warning = dl.reason;
        }
      }

      if (!metadata) {
        throw new Error(
          "Provide a YouTube URL, an uploaded video file, or a local video path."
        );
      }

      // 3. Probe local/downloaded video if present
      let speechWindows: Array<{ startSec: number; endSec: number }> = [];
      if (sourceFilePath) {
        const probe = await probeVideo(sourceFilePath);
        metadata = { ...metadata, durationSec: probe.durationSec };
        if (cues.length === 0 && !input.rawTranscript?.trim() && probe.hasAudio) {
          this.updateJob(jobId, {
            status: "generating_hooks",
            stageMessage: "Analyzing audio pauses to find natural split points...",
            progressPct: 35,
            metadata
          });
          speechWindows = await detectSpeechWindows(
            sourceFilePath,
            probe.durationSec
          );
        }
      }

      if (cues.length === 0 && input.rawTranscript?.trim()) {
        cues = parseTranscriptText(
          input.rawTranscript,
          metadata.durationSec > 0 ? metadata.durationSec : 180
        );
      }

      // 4. Generate YouTube hooks
      this.updateJob(jobId, {
        status: "generating_hooks",
        stageMessage: "Generating scored YouTube video hooks...",
        progressPct: 45,
        metadata,
        transcriptCues: cues
      });

      const hookResult = await generateYouTubeHooks({
        title: input.title?.trim() || metadata.title,
        cues,
        rawTranscript: input.rawTranscript,
        durationSec: metadata.durationSec > 0 ? metadata.durationSec : undefined,
        speechWindows,
        maxClips: input.options.maxClips,
        minDurationSec: input.options.minDurationSec,
        maxDurationSec: input.options.maxDurationSec,
        hookStyle: input.options.hookStyle
      });

      this.updateJob(jobId, {
        hooks: hookResult.hooks,
        transcriptCues: hookResult.cues.length > 0 ? hookResult.cues : cues,
        progressPct: sourceFilePath ? 55 : 95
      });

      // 5. Split video into downloadable MP4 clips if we have a video file
      let clips = [] as EngineJob["clips"];
      if (sourceFilePath && hookResult.hooks.length > 0) {
        this.updateJob(jobId, {
          status: "splitting",
          stageMessage: `Splitting video into ${hookResult.hooks.length} clips...`,
          progressPct: 60
        });

        clips = await splitVideoIntoClips({
          jobId,
          sourceFilePath,
          outputDir: jobDir,
          hooks: hookResult.hooks,
          cues: hookResult.cues.length > 0 ? hookResult.cues : cues,
          aspectRatio: input.options.aspectRatio,
          includeHookOverlay: input.options.includeHookOverlay,
          onClipProgress: (done, total) => {
            const pct = 60 + Math.round((done / Math.max(1, total)) * 35);
            this.updateJob(jobId, {
              stageMessage: `Rendered clip ${done} of ${total}...`,
              progressPct: pct
            });
          }
        });
      }

      // Write hooks.json manifest to output folder
      await writeFile(
        join(jobDir, "hooks.json"),
        JSON.stringify(
          {
            jobId,
            metadata,
            engineMode: hookResult.engineMode,
            hooks: hookResult.hooks,
            clips: clips.map((c) => ({
              index: c.index,
              title: c.title,
              startSec: c.startSec,
              endSec: c.endSec,
              durationSec: c.durationSec,
              outputFileName: c.outputFileName,
              vttFileName: c.vttFileName,
              sizeBytes: c.sizeBytes
            }))
          },
          null,
          2
        ),
        "utf8"
      );

      this.updateJob(jobId, {
        status: "completed",
        stageMessage:
          clips.length > 0
            ? `Ready: ${hookResult.hooks.length} hooks & ${clips.length} downloadable clips`
            : `Generated ${hookResult.hooks.length} hooks (upload/provide video file to split MP4 clips)`,
        progressPct: 100,
        warning,
        metadata,
        hooks: hookResult.hooks,
        clips,
        downloadAllUrl: clips.length > 0 ? `/api/jobs/${jobId}/download-all` : null
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.updateJob(jobId, {
        status: "failed",
        stageMessage: "Job failed",
        error: message
      });
    }
  }

  async buildJobZip(jobId: string): Promise<Uint8Array | null> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "completed") return null;

    const entries: ZipEntryInput[] = [];
    const hooksJsonPath = join(this.getJobDir(jobId), "hooks.json");
    if (existsSync(hooksJsonPath)) {
      entries.push({
        name: "hooks.json",
        data: new Uint8Array(await readFile(hooksJsonPath))
      });
    }

    for (const clip of job.clips) {
      if (existsSync(clip.outputPath)) {
        entries.push({
          name: clip.outputFileName,
          data: new Uint8Array(await readFile(clip.outputPath))
        });
      }
      if (existsSync(clip.vttPath)) {
        entries.push({
          name: clip.vttFileName,
          data: new Uint8Array(await readFile(clip.vttPath))
        });
      }
    }

    if (entries.length === 0) return null;
    return buildZipArchive(entries);
  }
}
