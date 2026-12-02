import type { PortraitFraming, VideoAspectMode } from "../clip/types.ts";
import type { PipelineTelemetry } from "../telemetry/types.ts";

export interface HostEnvironmentInfo {
  readonly nodeVersion: string;
  readonly platform: string;
  readonly arch: string;
  readonly cpuCount: number;
  readonly loadAvg1m: number;
}

export type SegmenterBenchmarkMode = "local" | "live-llm" | "simulated-llm";

export interface SegmenterBenchmarkRow {
  readonly name: string;
  readonly mode: SegmenterBenchmarkMode;
  readonly iterations: number;
  readonly medianMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly p95Ms: number;
  readonly errors: number;
  readonly clipCount: number;
  readonly cleanBoundaryRate: number;
  readonly introOutroFreeRate: number;
  readonly viralHitRate: number;
  readonly scaling1500CuesMedianMs: number;
  readonly limiter: string;
}

export interface EncoderBenchmarkRow {
  readonly name: string;
  readonly concurrency: number;
  readonly aspect: VideoAspectMode;
  readonly framing: PortraitFraming;
  readonly clipCount: number;
  readonly iterations: number;
  readonly medianMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly errors: number;
  readonly totalOutputBytes: number;
  readonly verifiedDimensions: string;
  readonly limiter: string;
}

export interface BenchmarkReport {
  readonly generatedAtIso: string;
  readonly host: HostEnvironmentInfo;
  readonly corpusName: string;
  readonly segmentation: readonly SegmenterBenchmarkRow[];
  readonly encoding: readonly EncoderBenchmarkRow[];
  readonly pipelineTelemetry?: PipelineTelemetry;
  readonly liveYouTubeTelemetry?: PipelineTelemetry;
  readonly notes: readonly string[];
}
