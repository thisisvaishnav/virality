import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { arch, cpus, loadavg, platform, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { InHouseInnertubeProvider } from "../caption/providers/innertube-android.ts";
import type { CaptionProvider } from "../caption/providers/port.ts";
import { CaptionService } from "../caption/service.ts";
import type { CaptionTimeline, VideoId } from "../caption/types.ts";
import { isVideoId, parseVideoId } from "../caption/video-id.ts";
import { FfmpegVideoCutter } from "../clip/cutter/ffmpeg.ts";
import type { ClipSegmenter } from "../clip/ports.ts";
import { FfmpegSilenceBoundaryRefiner } from "../clip/refiner/ffmpeg-silence.ts";
import { createSegmenter, resolveLlmConfigFromEnv } from "../clip/segmenter/factory.ts";
import { HybridViralSegmenter } from "../clip/segmenter/hybrid-viral.ts";
import {
  type LlmClient,
  LlmSemanticSegmenter,
  OpenAiCompatibleLlmClient,
} from "../clip/segmenter/llm-semantic.ts";
import { PauseSemanticSegmenter } from "../clip/segmenter/pause-semantic.ts";
import { ViralHeuristicSegmenter } from "../clip/segmenter/viral-heuristic.ts";
import { ClipService } from "../clip/service.ts";
import { createClipId, type ClipProposal, type RefinedClip } from "../clip/types.ts";
import { probeDurationMs, probeVideoStream } from "../media/ffprobe.ts";
import type { MediaAsset, MediaProvider } from "../media/port.ts";
import { YouTubeYtDlpMediaProvider } from "../media/youtube-ytdlp.ts";
import { isRecord } from "../shared.ts";
import { roundMs } from "../telemetry/collector.ts";
import type { PipelineTelemetry } from "../telemetry/types.ts";
import {
  type BenchmarkCorpusCase,
  DEFAULT_VIRAL_CORPUS,
  buildScaleTimeline,
  evaluateProposals,
} from "./corpus.ts";
import type {
  BenchmarkReport,
  EncoderBenchmarkRow,
  HostEnvironmentInfo,
  SegmenterBenchmarkMode,
  SegmenterBenchmarkRow,
} from "./types.ts";

const execFileAsync = promisify(execFile);

export const DEFAULT_BENCHMARKS_PATH = "notes/benchmarks.json";
export const DEFAULT_LIVE_VIDEO_URL = "https://www.youtube.com/watch?v=3FGRgi9QxwY";

const PORTRAIT_EXPECTED_WIDTH = 720;
const PORTRAIT_EXPECTED_HEIGHT = 1280;
const DEFAULT_SEGMENT_ITERATIONS = 7;
const DEFAULT_SCALE_ITERATIONS = 5;
const DEFAULT_SCALE_CUE_COUNT = 1500;
const SYNTHETIC_VIDEO_ID = parseVideoId("https://www.youtube.com/watch?v=3FGRgi9QxwY");

export interface RunBenchmarksOptions {
  readonly iterations?: number;
  readonly includeEncoding?: boolean;
  readonly includeLive?: boolean;
  readonly liveVideoUrl?: string;
  readonly outPath?: string;
  readonly cacheDir?: string;
}

export interface TimingStats {
  readonly minMs: number;
  readonly medianMs: number;
  readonly maxMs: number;
  readonly p95Ms: number;
}

export interface BenchmarkSegmenterEntry {
  readonly name: string;
  readonly mode: SegmenterBenchmarkMode;
  readonly segmenter: ClipSegmenter;
  readonly corpusRounds?: number;
  readonly scaleRounds?: number;
  readonly getCallErrorCount?: () => number;
  readonly limiter: string;
}

class CountingLlmClient implements LlmClient {
  readonly name: string;
  private readonly inner: LlmClient;
  errorCount = 0;

  constructor(inner: LlmClient) {
    this.inner = inner;
    this.name = inner.name;
  }

  async completeJson(systemPrompt: string, userPrompt: string): Promise<unknown> {
    try {
      return await this.inner.completeJson(systemPrompt, userPrompt);
    } catch (err) {
      this.errorCount += 1;
      throw err;
    }
  }
}

export function computeTimingStats(durationsMs: readonly number[]): TimingStats {
  if (durationsMs.length === 0) {
    return { minMs: 0, medianMs: 0, maxMs: 0, p95Ms: 0 };
  }

  const sorted = [...durationsMs].sort((a, b) => a - b);
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  const medianRaw = n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const p95Index = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.95) - 1));

  return {
    minMs: roundMs(sorted[0]!),
    medianMs: roundMs(medianRaw),
    maxMs: roundMs(sorted[n - 1]!),
    p95Ms: roundMs(sorted[p95Index]!),
  };
}

export function collectHostEnvironment(): HostEnvironmentInfo {
  const cpuList = cpus();
  const load = loadavg()[0] ?? 0;
  return {
    nodeVersion: process.version,
    platform: platform(),
    arch: arch(),
    cpuCount: cpuList.length > 0 ? cpuList.length : 1,
    loadAvg1m: Math.round(load * 100) / 100,
  };
}

/**
 * Benchmarks segmenters in interleaved rounds on the labeled corpus and optional scale timeline.
 */
export async function benchmarkSegmenters(
  entries: readonly BenchmarkSegmenterEntry[],
  corpus: BenchmarkCorpusCase,
  scaleTimeline: CaptionTimeline,
  defaultIterations = DEFAULT_SEGMENT_ITERATIONS,
): Promise<SegmenterBenchmarkRow[]> {
  if (entries.length === 0) return [];

  interface Accumulator {
    readonly entry: BenchmarkSegmenterEntry;
    readonly corpusRounds: number;
    readonly scaleRounds: number;
    readonly corpusDurations: number[];
    readonly scaleDurations: number[];
    errors: number;
    lastProposals: readonly ClipProposal[];
  }

  const accumulators: Accumulator[] = entries.map((entry) => ({
    entry,
    corpusRounds: Math.max(1, entry.corpusRounds ?? defaultIterations),
    scaleRounds: Math.max(0, entry.scaleRounds ?? DEFAULT_SCALE_ITERATIONS),
    corpusDurations: [],
    scaleDurations: [],
    errors: 0,
    lastProposals: [],
  }));

  const maxCorpusRounds = Math.max(...accumulators.map((a) => a.corpusRounds));
  for (let round = 0; round < maxCorpusRounds; round++) {
    for (const acc of accumulators) {
      if (round >= acc.corpusRounds) continue;
      const errBefore = acc.entry.getCallErrorCount?.() ?? 0;
      const start = performance.now();
      try {
        const proposals = await acc.entry.segmenter.propose(corpus.timeline, corpus.options);
        const elapsed = performance.now() - start;
        const callErrors = (acc.entry.getCallErrorCount?.() ?? 0) - errBefore;
        if (callErrors > 0) {
          acc.errors += 1;
          if (acc.lastProposals.length === 0) {
            acc.lastProposals = proposals;
          }
        } else {
          acc.corpusDurations.push(elapsed);
          acc.lastProposals = proposals;
        }
      } catch {
        acc.errors += 1;
      }
    }
  }

  const maxScaleRounds = Math.max(...accumulators.map((a) => a.scaleRounds));
  for (let round = 0; round < maxScaleRounds; round++) {
    for (const acc of accumulators) {
      if (round >= acc.scaleRounds) continue;
      const errBefore = acc.entry.getCallErrorCount?.() ?? 0;
      const start = performance.now();
      try {
        await acc.entry.segmenter.propose(scaleTimeline, corpus.options);
        const elapsed = performance.now() - start;
        const callErrors = (acc.entry.getCallErrorCount?.() ?? 0) - errBefore;
        if (callErrors > 0) {
          acc.errors += 1;
        } else {
          acc.scaleDurations.push(elapsed);
        }
      } catch {
        acc.errors += 1;
      }
    }
  }

  return accumulators.map((acc) => {
    const stats = computeTimingStats(acc.corpusDurations);
    const scaleStats = computeTimingStats(acc.scaleDurations);
    const accuracy = evaluateProposals(
      corpus.timeline,
      acc.lastProposals,
      corpus.goldViralSpans,
      corpus.trapSpans,
    );

    return {
      name: acc.entry.name,
      mode: acc.entry.mode,
      iterations: acc.corpusRounds,
      medianMs: stats.medianMs,
      minMs: stats.minMs,
      maxMs: stats.maxMs,
      p95Ms: stats.p95Ms,
      errors: acc.errors,
      clipCount: accuracy.clipCount,
      cleanBoundaryRate: accuracy.cleanBoundaryRate,
      introOutroFreeRate: accuracy.introOutroFreeRate,
      viralHitRate: accuracy.viralHitRate,
      scaling1500CuesMedianMs: scaleStats.medianMs,
      limiter: acc.entry.limiter,
    };
  });
}

const SYNTHETIC_TIMELINE: CaptionTimeline = {
  videoId: SYNTHETIC_VIDEO_ID,
  language: "en",
  isAutoGenerated: false,
  cues: [
    {
      text: "Why do most short-form clips lose viewers in the first second?",
      startMs: 200,
      endMs: 2200,
    },
    {
      text: "They start mid-sentence without a hook or clean payoff.",
      startMs: 2300,
      endMs: 4400,
    },
    {
      text: "Here is the biggest fix: parse word-level timedtext first.",
      startMs: 5200,
      endMs: 7500,
    },
    {
      text: "That change cuts failed boundaries by 80% offline.",
      startMs: 7600,
      endMs: 9900,
    },
    {
      text: "Under the hood, parallel portrait encoding runs 2x faster.",
      startMs: 10700,
      endMs: 13000,
    },
    {
      text: "Every 9:16 clip exports automatically in seconds.",
      startMs: 13100,
      endMs: 15700,
    },
  ],
};

const SYNTHETIC_REFINED_CLIPS: readonly RefinedClip[] = [
  {
    id: createClipId(SYNTHETIC_VIDEO_ID, 0),
    startMs: 100,
    endMs: 4550,
    preRollFadeMs: 20,
    postRollFadeMs: 20,
  },
  {
    id: createClipId(SYNTHETIC_VIDEO_ID, 1),
    startMs: 5050,
    endMs: 10050,
    preRollFadeMs: 20,
    postRollFadeMs: 20,
  },
  {
    id: createClipId(SYNTHETIC_VIDEO_ID, 2),
    startMs: 10550,
    endMs: 15850,
    preRollFadeMs: 20,
    postRollFadeMs: 20,
  },
];

async function generateSyntheticSourceVideo(outPath: string): Promise<void> {
  await execFileAsync("ffmpeg", [
    "-y",
    "-hide_banner",
    "-f",
    "lavfi",
    "-i",
    "testsrc=duration=16:size=1280x720:rate=24",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=4.5",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=channel_layout=mono:sample_rate=44100:d=0.7",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=520:duration=4.8",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=channel_layout=mono:sample_rate=44100:d=0.7",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=660:duration=5.3",
    "-filter_complex",
    "[1:a][2:a][3:a][4:a][5:a]concat=n=5:v=0:a=1[aout]",
    "-map",
    "0:v",
    "-map",
    "[aout]",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-shortest",
    outPath,
  ]);
}

async function runSyntheticClipPipeline(
  sourceVideo: string,
  outDir: string,
): Promise<PipelineTelemetry> {
  const captionProvider: CaptionProvider = {
    name: "benchmark-synthetic",
    async fetch(videoId: VideoId): Promise<CaptionTimeline> {
      return {
        ...SYNTHETIC_TIMELINE,
        videoId,
      };
    },
  };

  const mediaProvider: MediaProvider = {
    name: "benchmark-synthetic",
    async acquire(videoId: VideoId, telemetry): Promise<MediaAsset> {
      const durationMs = await probeDurationMs(sourceVideo, telemetry);
      return {
        videoId,
        filePath: sourceVideo,
        durationMs,
      };
    },
  };

  const service = new ClipService({
    captionService: new CaptionService(captionProvider),
    mediaProvider,
    segmenter: new ViralHeuristicSegmenter(),
    refiner: new FfmpegSilenceBoundaryRefiner(1000),
    cutter: new FfmpegVideoCutter(),
  });

  const result = await service.createClips({
    urlOrId: SYNTHETIC_VIDEO_ID,
    outDir,
    options: {
      minDurationMs: 3000,
      maxDurationMs: 6000,
      maxClips: 3,
      aspect: "portrait",
      framing: "crop",
      captionMode: "auto",
      concurrency: 3,
    },
  });

  return result.telemetry;
}

async function verifyPortraitOutputs(
  filePaths: readonly string[],
): Promise<{ readonly ok: boolean; readonly totalBytes: number; readonly dimensions: string }> {
  let totalBytes = 0;
  let verifiedDimensions = "unverified";

  for (const filePath of filePaths) {
    const [info, stream] = await Promise.all([stat(filePath), probeVideoStream(filePath)]);
    if (!info.isFile() || info.size <= 0) {
      return { ok: false, totalBytes: 0, dimensions: "empty" };
    }
    if (stream.width !== PORTRAIT_EXPECTED_WIDTH || stream.height !== PORTRAIT_EXPECTED_HEIGHT) {
      return {
        ok: false,
        totalBytes: 0,
        dimensions: `${stream.width}x${stream.height}`,
      };
    }
    verifiedDimensions = `${stream.width}x${stream.height}`;
    totalBytes += info.size;
  }

  return { ok: true, totalBytes, dimensions: verifiedDimensions };
}

async function benchmarkPortraitEncoders(
  sourceVideo: string,
  workDir: string,
  iterations: number,
  cpuCount: number,
): Promise<EncoderBenchmarkRow[]> {
  const cutter = new FfmpegVideoCutter();
  const configs = [
    {
      name: "portrait-seq-1",
      concurrency: 1,
      limiter: `1 ffmpeg worker serialized per clip; process spawn, AAC, and mux stages wait sequentially (1 of ${cpuCount} host cores driven per cut)`,
    },
    {
      name: "portrait-par-3",
      concurrency: 3,
      limiter: `3 concurrent ffmpeg workers competing for ${cpuCount} host CPU cores (internal libx264 threads + filter/mux I/O)`,
    },
  ] as const;

  interface EncoderRunState {
    readonly config: (typeof configs)[number];
    readonly durations: number[];
    errors: number;
    totalOutputBytes: number;
    verifiedDimensions: string;
  }

  const states: EncoderRunState[] = configs.map((config) => ({
    config,
    durations: [],
    errors: 0,
    totalOutputBytes: 0,
    verifiedDimensions: "unverified",
  }));

  for (let round = 0; round < iterations; round++) {
    for (const state of states) {
      const outDir = join(workDir, `${state.config.name}-r${round}`);
      const start = performance.now();
      try {
        const rendered = await cutter.cut(sourceVideo, SYNTHETIC_TIMELINE, SYNTHETIC_REFINED_CLIPS, {
          outDir,
          captionMode: "auto",
          aspect: "portrait",
          framing: "crop",
          concurrency: state.config.concurrency,
        });
        const elapsed = performance.now() - start;

        if (rendered.length !== SYNTHETIC_REFINED_CLIPS.length) {
          state.errors += 1;
          continue;
        }

        const verified = await verifyPortraitOutputs(rendered.map((clip) => clip.filePath));
        if (!verified.ok) {
          state.errors += 1;
          state.verifiedDimensions = verified.dimensions;
          continue;
        }

        state.durations.push(elapsed);
        state.totalOutputBytes = verified.totalBytes;
        state.verifiedDimensions = verified.dimensions;
      } catch {
        state.errors += 1;
      }
    }
  }

  return states.map((state) => {
    const stats = computeTimingStats(state.durations);
    return {
      name: state.config.name,
      concurrency: state.config.concurrency,
      aspect: "portrait",
      framing: "crop",
      clipCount: SYNTHETIC_REFINED_CLIPS.length,
      iterations,
      medianMs: stats.medianMs,
      minMs: stats.minMs,
      maxMs: stats.maxMs,
      errors: state.errors,
      totalOutputBytes: state.totalOutputBytes,
      verifiedDimensions: state.verifiedDimensions,
      limiter: state.config.limiter,
    };
  });
}

export async function runBenchmarks(opts: RunBenchmarksOptions = {}): Promise<BenchmarkReport> {
  const iterations = Math.max(1, opts.iterations ?? DEFAULT_SEGMENT_ITERATIONS);
  const includeEncoding = opts.includeEncoding !== false;
  const includeLive = opts.includeLive === true;
  const host = collectHostEnvironment();
  const notes: string[] = [];

  const scaleTimeline = buildScaleTimeline(DEFAULT_SCALE_CUE_COUNT);
  const segmenterEntries: BenchmarkSegmenterEntry[] = [
    {
      name: "pause",
      mode: "local",
      segmenter: new PauseSemanticSegmenter(),
      corpusRounds: iterations,
      scaleRounds: DEFAULT_SCALE_ITERATIONS,
      limiter: "Single-thread JS inner O(N^2) cue-span loop + word split per span + score sort",
    },
    {
      name: "viral",
      mode: "local",
      segmenter: new ViralHeuristicSegmenter(),
      corpusRounds: iterations,
      scaleRounds: DEFAULT_SCALE_ITERATIONS,
      limiter: "Single-thread JS regex cue analysis + O(1) prefix sums + 100-bucket top-K selection",
    },
  ];

  const llmConfig = includeLive ? resolveLlmConfigFromEnv() : null;
  if (includeLive && llmConfig !== null) {
    const liveRounds = Math.min(iterations, 3);
    const llmClient = new CountingLlmClient(new OpenAiCompatibleLlmClient(llmConfig));
    const hybridClient = new CountingLlmClient(new OpenAiCompatibleLlmClient(llmConfig));

    segmenterEntries.push(
      {
        name: "llm",
        mode: "live-llm",
        segmenter: new LlmSemanticSegmenter(llmClient),
        corpusRounds: liveRounds,
        scaleRounds: 0,
        getCallErrorCount: () => llmClient.errorCount,
        limiter: `Remote LLM inference over HTTPS (${llmConfig.model ?? "default"}); 1500-cue scale skipped to protect API quota`,
      },
      {
        name: "hybrid",
        mode: "live-llm",
        segmenter: new HybridViralSegmenter(hybridClient),
        corpusRounds: liveRounds,
        scaleRounds: 1,
        getCallErrorCount: () => hybridClient.errorCount,
        limiter: `Stage 1 local heuristic pre-filter + Stage 2 remote LLM top-K rerank (${llmConfig.model ?? "default"})`,
      },
    );
  } else if (includeLive) {
    notes.push(
      "--live requested, but no LLM_API_KEY, GEMINI_API_KEY, or OPENAI_API_KEY is configured; omitted live-llm segmenter rows.",
    );
  } else {
    notes.push(
      "Local segmentation benchmark only (--live disabled); live-llm rows are omitted rather than simulated.",
    );
  }

  const segmentation = await benchmarkSegmenters(
    segmenterEntries,
    DEFAULT_VIRAL_CORPUS,
    scaleTimeline,
    iterations,
  );

  let encoding: EncoderBenchmarkRow[] = [];
  let pipelineTelemetry: PipelineTelemetry | undefined;
  let liveYouTubeTelemetry: PipelineTelemetry | undefined;

  if (includeEncoding || includeLive) {
    const workDir = await mkdtemp(join(tmpdir(), "virality-benchmark-"));
    try {
      if (includeEncoding) {
        const sourceVideo = join(workDir, "synthetic-16s-720p.mp4");
        await generateSyntheticSourceVideo(sourceVideo);

        pipelineTelemetry = await runSyntheticClipPipeline(
          sourceVideo,
          join(workDir, "pipeline-clips"),
        );

        const encodeIterations = Math.max(1, Math.min(opts.iterations ?? 3, 5));
        encoding = await benchmarkPortraitEncoders(
          sourceVideo,
          workDir,
          encodeIterations,
          host.cpuCount,
        );
      } else {
        notes.push("FFmpeg encoding benchmark skipped (--no-encode).");
      }

      if (includeLive) {
        const liveUrl = opts.liveVideoUrl ?? DEFAULT_LIVE_VIDEO_URL;
        const liveCacheDir = opts.cacheDir ?? join(workDir, "yt-cache");
        const liveOutDir = join(workDir, "yt-clips");
        try {
          const liveService = new ClipService({
            captionService: new CaptionService(new InHouseInnertubeProvider()),
            mediaProvider: new YouTubeYtDlpMediaProvider({ cacheDir: liveCacheDir }),
            segmenter: createSegmenter("auto"),
            refiner: new FfmpegSilenceBoundaryRefiner(),
            cutter: new FfmpegVideoCutter(),
          });
          const liveResult = await liveService.createClips({
            urlOrId: liveUrl,
            outDir: liveOutDir,
            options: {
              minDurationMs: 20_000,
              maxDurationMs: 90_000,
              maxClips: 3,
              aspect: "portrait",
              framing: "crop",
              captionMode: "auto",
              concurrency: 3,
            },
          });
          liveYouTubeTelemetry = liveResult.telemetry;
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          notes.push(`Live YouTube benchmark failed for ${liveUrl}: ${detail}`);
        }
      }
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  } else {
    notes.push("FFmpeg encoding benchmark skipped (--no-encode).");
  }

  const report: BenchmarkReport = {
    generatedAtIso: new Date().toISOString(),
    host,
    corpusName: DEFAULT_VIRAL_CORPUS.name,
    segmentation,
    encoding,
    ...(pipelineTelemetry !== undefined ? { pipelineTelemetry } : {}),
    ...(liveYouTubeTelemetry !== undefined ? { liveYouTubeTelemetry } : {}),
    notes,
  };

  if (opts.outPath !== undefined) {
    await saveBenchmarkReport(report, opts.outPath);
  }

  return report;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isHostEnvironmentInfo(value: unknown): value is HostEnvironmentInfo {
  if (!isRecord(value)) return false;
  return (
    typeof value["nodeVersion"] === "string" &&
    typeof value["platform"] === "string" &&
    typeof value["arch"] === "string" &&
    isFiniteNumber(value["cpuCount"]) &&
    isFiniteNumber(value["loadAvg1m"])
  );
}

function isSegmenterMode(value: unknown): value is SegmenterBenchmarkMode {
  return value === "local" || value === "live-llm";
}

function isSegmenterBenchmarkRow(value: unknown): value is SegmenterBenchmarkRow {
  if (!isRecord(value)) return false;
  return (
    typeof value["name"] === "string" &&
    isSegmenterMode(value["mode"]) &&
    isFiniteNumber(value["iterations"]) &&
    isFiniteNumber(value["medianMs"]) &&
    isFiniteNumber(value["minMs"]) &&
    isFiniteNumber(value["maxMs"]) &&
    isFiniteNumber(value["p95Ms"]) &&
    isFiniteNumber(value["errors"]) &&
    isFiniteNumber(value["clipCount"]) &&
    isFiniteNumber(value["cleanBoundaryRate"]) &&
    isFiniteNumber(value["introOutroFreeRate"]) &&
    isFiniteNumber(value["viralHitRate"]) &&
    isFiniteNumber(value["scaling1500CuesMedianMs"]) &&
    typeof value["limiter"] === "string"
  );
}

function isEncoderBenchmarkRow(value: unknown): value is EncoderBenchmarkRow {
  if (!isRecord(value)) return false;
  const aspect = value["aspect"];
  const framing = value["framing"];
  return (
    typeof value["name"] === "string" &&
    isFiniteNumber(value["concurrency"]) &&
    (aspect === "portrait" || aspect === "landscape") &&
    (framing === "crop" || framing === "blur-pad") &&
    isFiniteNumber(value["clipCount"]) &&
    isFiniteNumber(value["iterations"]) &&
    isFiniteNumber(value["medianMs"]) &&
    isFiniteNumber(value["minMs"]) &&
    isFiniteNumber(value["maxMs"]) &&
    isFiniteNumber(value["errors"]) &&
    isFiniteNumber(value["totalOutputBytes"]) &&
    typeof value["verifiedDimensions"] === "string" &&
    typeof value["limiter"] === "string"
  );
}

function isClipCutMetric(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["clipId"] === "string" &&
    isFiniteNumber(value["clipDurationMs"]) &&
    isFiniteNumber(value["cutAndCaptionMs"])
  );
}

function isFunctionTimingMetric(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["fn"] === "string" &&
    typeof value["stage"] === "string" &&
    isFiniteNumber(value["durationMs"]) &&
    (value["status"] === "ok" || value["status"] === "error")
  );
}

function isFunctionTimingSummary(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["fn"] === "string" &&
    typeof value["stage"] === "string" &&
    isFiniteNumber(value["calls"]) &&
    isFiniteNumber(value["totalMs"]) &&
    isFiniteNumber(value["avgMs"]) &&
    isFiniteNumber(value["minMs"]) &&
    isFiniteNumber(value["maxMs"]) &&
    isFiniteNumber(value["pctOfTotal"])
  );
}

function isTelemetryEvent(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["timestampIso"] === "string" &&
    typeof value["stage"] === "string" &&
    (value["status"] === "ok" || value["status"] === "error") &&
    isFiniteNumber(value["durationMs"]) &&
    typeof value["videoId"] === "string"
  );
}

function isPipelineTelemetry(value: unknown): value is PipelineTelemetry {
  if (!isRecord(value)) return false;
  return (
    typeof value["videoId"] === "string" &&
    isVideoId(value["videoId"]) &&
    isFiniteNumber(value["captionFetchMs"]) &&
    isFiniteNumber(value["segmentationMs"]) &&
    isFiniteNumber(value["mediaAcquisitionMs"]) &&
    isFiniteNumber(value["boundaryRefinementMs"]) &&
    isFiniteNumber(value["videoCutAndCaptionMs"]) &&
    isFiniteNumber(value["totalMs"]) &&
    Array.isArray(value["perClip"]) &&
    value["perClip"].every(isClipCutMetric) &&
    Array.isArray(value["events"]) &&
    value["events"].every(isTelemetryEvent) &&
    Array.isArray(value["functions"]) &&
    value["functions"].every(isFunctionTimingMetric) &&
    Array.isArray(value["functionSummary"]) &&
    value["functionSummary"].every(isFunctionTimingSummary)
  );
}

function parseBenchmarkReport(raw: unknown): BenchmarkReport | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw["generatedAtIso"] !== "string" ||
    !isHostEnvironmentInfo(raw["host"]) ||
    typeof raw["corpusName"] !== "string" ||
    !Array.isArray(raw["segmentation"]) ||
    !raw["segmentation"].every(isSegmenterBenchmarkRow) ||
    !Array.isArray(raw["encoding"]) ||
    !raw["encoding"].every(isEncoderBenchmarkRow) ||
    !isStringArray(raw["notes"])
  ) {
    return null;
  }

  const pipelineTelemetry = raw["pipelineTelemetry"];
  if (pipelineTelemetry !== undefined && !isPipelineTelemetry(pipelineTelemetry)) {
    return null;
  }

  const liveYouTubeTelemetry = raw["liveYouTubeTelemetry"];
  if (liveYouTubeTelemetry !== undefined && !isPipelineTelemetry(liveYouTubeTelemetry)) {
    return null;
  }

  return {
    generatedAtIso: raw["generatedAtIso"],
    host: raw["host"],
    corpusName: raw["corpusName"],
    segmentation: raw["segmentation"],
    encoding: raw["encoding"],
    ...(pipelineTelemetry !== undefined ? { pipelineTelemetry } : {}),
    ...(liveYouTubeTelemetry !== undefined ? { liveYouTubeTelemetry } : {}),
    notes: raw["notes"],
  };
}

export async function saveBenchmarkReport(
  report: BenchmarkReport,
  filePath = DEFAULT_BENCHMARKS_PATH,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

export async function loadSavedBenchmarkReport(
  filePath = DEFAULT_BENCHMARKS_PATH,
): Promise<BenchmarkReport | null> {
  let content: string;
  try {
    content = await readFile(filePath, "utf8");
  } catch (err) {
    if (isRecord(err) && err["code"] === "ENOENT") {
      return null;
    }
    throw err;
  }

  try {
    const parsed: unknown = JSON.parse(content);
    return parseBenchmarkReport(parsed);
  } catch {
    return null;
  }
}
