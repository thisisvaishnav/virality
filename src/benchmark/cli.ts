import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_BENCHMARKS_PATH,
  runBenchmarks,
} from "./runner.ts";
import type { BenchmarkReport } from "./types.ts";

export interface BenchmarkCliArgs {
  readonly iterations?: number;
  readonly includeEncoding: boolean;
  readonly includeLive: boolean;
  readonly outPath: string;
  readonly liveVideoUrl?: string;
  readonly cacheDir?: string;
}

function parsePositiveInt(flag: string, value: string | undefined): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid integer for ${flag}: ${value ?? "<missing>"}`);
  }
  return parsed;
}

function requireValue(flag: string, value: string | undefined): string {
  if (!value || value.trim().length === 0) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

export function parseBenchmarkCliArgs(argv: readonly string[]): BenchmarkCliArgs {
  let iterations: number | undefined;
  let includeEncoding = true;
  let includeLive = false;
  let outPath = DEFAULT_BENCHMARKS_PATH;
  let liveVideoUrl: string | undefined;
  let cacheDir: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") continue;
    switch (arg) {
      case "--iterations":
        iterations = parsePositiveInt(arg, argv[++i]);
        break;
      case "--live":
        includeLive = true;
        break;
      case "--no-encode":
        includeEncoding = false;
        break;
      case "--out":
        outPath = requireValue(arg, argv[++i]);
        break;
      case "--url":
        liveVideoUrl = requireValue(arg, argv[++i]);
        break;
      case "--cache":
        cacheDir = requireValue(arg, argv[++i]);
        break;
      default:
        throw new Error(
          `Unknown flag: ${arg}. Usage: benchmark [--iterations N] [--live] [--no-encode] [--out path] [--url youtubeUrl] [--cache dir]`,
        );
    }
  }

  return {
    ...(iterations !== undefined ? { iterations } : {}),
    includeEncoding,
    includeLive,
    outPath,
    ...(liveVideoUrl !== undefined ? { liveVideoUrl } : {}),
    ...(cacheDir !== undefined ? { cacheDir } : {}),
  };
}

export function formatBenchmarkSummary(
  report: BenchmarkReport,
  savedTo: string,
): Record<string, unknown> {
  return {
    savedTo,
    generatedAtIso: report.generatedAtIso,
    host: report.host,
    corpusName: report.corpusName,
    segmentation: report.segmentation,
    encoding: report.encoding,
    ...(report.pipelineTelemetry
      ? {
          pipelineTelemetrySummary: {
            totalMs: report.pipelineTelemetry.totalMs,
            captionFetchMs: report.pipelineTelemetry.captionFetchMs,
            segmentationMs: report.pipelineTelemetry.segmentationMs,
            mediaAcquisitionMs: report.pipelineTelemetry.mediaAcquisitionMs,
            boundaryRefinementMs: report.pipelineTelemetry.boundaryRefinementMs,
            videoCutAndCaptionMs: report.pipelineTelemetry.videoCutAndCaptionMs,
            topFunctions: report.pipelineTelemetry.functionSummary.slice(0, 8),
          },
        }
      : {}),
    ...(report.liveYouTubeTelemetry
      ? {
          liveYouTubeTelemetrySummary: {
            videoId: report.liveYouTubeTelemetry.videoId,
            totalMs: report.liveYouTubeTelemetry.totalMs,
            captionFetchMs: report.liveYouTubeTelemetry.captionFetchMs,
            segmentationMs: report.liveYouTubeTelemetry.segmentationMs,
            mediaAcquisitionMs: report.liveYouTubeTelemetry.mediaAcquisitionMs,
            boundaryRefinementMs: report.liveYouTubeTelemetry.boundaryRefinementMs,
            videoCutAndCaptionMs: report.liveYouTubeTelemetry.videoCutAndCaptionMs,
            topFunctions: report.liveYouTubeTelemetry.functionSummary.slice(0, 8),
          },
        }
      : {}),
    notes: report.notes,
  };
}

async function main(): Promise<void> {
  const args = parseBenchmarkCliArgs(process.argv.slice(2));
  const report = await runBenchmarks({
    ...(args.iterations !== undefined ? { iterations: args.iterations } : {}),
    includeEncoding: args.includeEncoding,
    includeLive: args.includeLive,
    outPath: args.outPath,
    ...(args.liveVideoUrl !== undefined ? { liveVideoUrl: args.liveVideoUrl } : {}),
    ...(args.cacheDir !== undefined ? { cacheDir: args.cacheDir } : {}),
  });

  process.stdout.write(`${JSON.stringify(formatBenchmarkSummary(report, args.outPath), null, 2)}\n`);
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${JSON.stringify({ level: "error", message })}\n`);
    process.exitCode = 1;
  });
}
