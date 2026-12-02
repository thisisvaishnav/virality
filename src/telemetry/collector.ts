import { performance } from "node:perf_hooks";
import type { Writable } from "node:stream";
import type {
  ClipCutMetric,
  FunctionTimingMetric,
  FunctionTimingSummary,
  PipelineTelemetry,
  TelemetryEvent,
  TelemetryScope,
  TelemetrySink,
  TelemetryStage,
  TelemetryStatus,
} from "./types.ts";

/**
 * Rounds a high-resolution millisecond delta to microsecond (0.001ms) precision.
 */
export function roundMs(dt: number): number {
  return Math.max(0, Math.round(dt * 1000) / 1000);
}

export const NOOP_TELEMETRY_SCOPE: TelemetryScope = {
  async measure<T>(_stage: TelemetryStage, _fnName: string, fn: () => Promise<T>): Promise<T> {
    return fn();
  },
  measureSync<T>(_stage: TelemetryStage, _fnName: string, fn: () => T): T {
    return fn();
  },
};

export class NoopTelemetrySink implements TelemetrySink {
  emit(_event: TelemetryEvent): void {}
}

export class InMemoryTelemetrySink implements TelemetrySink {
  readonly events: TelemetryEvent[] = [];

  emit(event: TelemetryEvent): void {
    this.events.push(event);
  }
}

export class JsonLineTelemetrySink implements TelemetrySink {
  private readonly stream: Writable;

  constructor(stream: Writable) {
    this.stream = stream;
  }

  emit(event: TelemetryEvent): void {
    this.stream.write(`${JSON.stringify(event)}\n`);
  }
}

export interface MeasureOptions {
  readonly videoId: string;
  readonly fn?: string;
  readonly clipId?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export class TelemetryCollector {
  private readonly sink: TelemetrySink;
  private readonly videoId: string;
  private readonly events: TelemetryEvent[] = [];
  private readonly stageDurations = new Map<TelemetryStage, number>();
  private readonly perClipMetrics: ClipCutMetric[] = [];
  private readonly functionMetrics: FunctionTimingMetric[] = [];
  private readonly pipelineStart = performance.now();

  constructor(videoId: string, sink: TelemetrySink = new NoopTelemetrySink()) {
    this.videoId = videoId;
    this.sink = sink;
  }

  async measure<T>(
    stage: TelemetryStage,
    opts: Omit<MeasureOptions, "videoId">,
    fn: () => Promise<T>,
  ): Promise<T> {
    const start = performance.now();
    try {
      const result = await fn();
      const durationMs = roundMs(performance.now() - start);
      this.record(stage, "ok", durationMs, opts);
      if (opts.fn !== undefined) {
        this.recordFunction(stage, opts.fn, "ok", durationMs, opts.metadata, opts.clipId);
      }
      return result;
    } catch (err) {
      const durationMs = roundMs(performance.now() - start);
      this.record(stage, "error", durationMs, opts);
      if (opts.fn !== undefined) {
        this.recordFunction(stage, opts.fn, "error", durationMs, opts.metadata, opts.clipId);
      }
      throw err;
    }
  }

  async measureFn<T>(
    stage: TelemetryStage,
    fnName: string,
    fn: () => Promise<T>,
    metadata?: Readonly<Record<string, string | number | boolean>>,
    clipId?: string,
  ): Promise<T> {
    const start = performance.now();
    try {
      const result = await fn();
      const durationMs = roundMs(performance.now() - start);
      this.recordFunction(stage, fnName, "ok", durationMs, metadata, clipId);
      return result;
    } catch (err) {
      const durationMs = roundMs(performance.now() - start);
      this.recordFunction(stage, fnName, "error", durationMs, metadata, clipId);
      throw err;
    }
  }

  measureSync<T>(
    stage: TelemetryStage,
    fnName: string,
    fn: () => T,
    metadata?: Readonly<Record<string, string | number | boolean>>,
    clipId?: string,
  ): T {
    const start = performance.now();
    try {
      const result = fn();
      const durationMs = roundMs(performance.now() - start);
      this.recordFunction(stage, fnName, "ok", durationMs, metadata, clipId);
      return result;
    } catch (err) {
      const durationMs = roundMs(performance.now() - start);
      this.recordFunction(stage, fnName, "error", durationMs, metadata, clipId);
      throw err;
    }
  }

  scope(): TelemetryScope {
    return {
      measure: <T>(
        stage: TelemetryStage,
        fnName: string,
        fn: () => Promise<T>,
        metadata?: Readonly<Record<string, string | number | boolean>>,
        clipId?: string,
      ) => this.measureFn(stage, fnName, fn, metadata, clipId),
      measureSync: <T>(
        stage: TelemetryStage,
        fnName: string,
        fn: () => T,
        metadata?: Readonly<Record<string, string | number | boolean>>,
        clipId?: string,
      ) => this.measureSync(stage, fnName, fn, metadata, clipId),
    };
  }

  recordClipCut(metric: ClipCutMetric): void {
    this.perClipMetrics.push(metric);
  }

  recordTiming(
    stage: TelemetryStage,
    fnName: string,
    durationMs: number,
    status: TelemetryStatus = "ok",
    metadata?: Readonly<Record<string, string | number | boolean>>,
    clipId?: string,
  ): void {
    this.recordFunction(stage, fnName, status, roundMs(durationMs), metadata, clipId);
  }

  summarize(): PipelineTelemetry {
    const captionFetchMs = this.stageDurations.get("caption.fetch") ?? 0;
    const segmentationMs = this.stageDurations.get("clip.segment") ?? 0;
    const mediaAcquisitionMs = this.stageDurations.get("media.acquire") ?? 0;
    const boundaryRefinementMs = this.stageDurations.get("clip.refine") ?? 0;
    const videoCutAndCaptionMs = this.stageDurations.get("clip.cut") ?? 0;

    const stageSum = roundMs(
      captionFetchMs +
        segmentationMs +
        mediaAcquisitionMs +
        boundaryRefinementMs +
        videoCutAndCaptionMs,
    );
    const rawTotalMs = roundMs(performance.now() - this.pipelineStart);
    const totalMs = roundMs(Math.max(rawTotalMs, stageSum));

    this.record("pipeline.total", "ok", totalMs, {});

    return {
      videoId: this.videoId,
      captionFetchMs,
      segmentationMs,
      mediaAcquisitionMs,
      boundaryRefinementMs,
      videoCutAndCaptionMs,
      totalMs,
      perClip: [...this.perClipMetrics],
      events: [...this.events],
      functions: [...this.functionMetrics],
      functionSummary: this.buildFunctionSummary(totalMs),
    };
  }

  private buildFunctionSummary(totalMs: number): FunctionTimingSummary[] {
    interface Bucket {
      readonly fn: string;
      readonly stage: TelemetryStage;
      calls: number;
      totalMs: number;
      minMs: number;
      maxMs: number;
    }

    const buckets = new Map<string, Bucket>();
    for (const metric of this.functionMetrics) {
      const key = `${metric.stage}\0${metric.fn}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.calls += 1;
        existing.totalMs = roundMs(existing.totalMs + metric.durationMs);
        existing.minMs = Math.min(existing.minMs, metric.durationMs);
        existing.maxMs = Math.max(existing.maxMs, metric.durationMs);
      } else {
        buckets.set(key, {
          fn: metric.fn,
          stage: metric.stage,
          calls: 1,
          totalMs: metric.durationMs,
          minMs: metric.durationMs,
          maxMs: metric.durationMs,
        });
      }
    }

    const denominator = totalMs > 0 ? totalMs : 1;
    const summary: FunctionTimingSummary[] = [];
    for (const bucket of buckets.values()) {
      summary.push({
        fn: bucket.fn,
        stage: bucket.stage,
        calls: bucket.calls,
        totalMs: bucket.totalMs,
        avgMs: roundMs(bucket.totalMs / bucket.calls),
        minMs: bucket.minMs,
        maxMs: bucket.maxMs,
        pctOfTotal: Math.round((bucket.totalMs / denominator) * 10000) / 100,
      });
    }

    summary.sort((a, b) => b.totalMs - a.totalMs || a.fn.localeCompare(b.fn));
    return summary;
  }

  private recordFunction(
    stage: TelemetryStage,
    fnName: string,
    status: TelemetryStatus,
    durationMs: number,
    metadata?: Readonly<Record<string, string | number | boolean>>,
    clipId?: string,
  ): void {
    this.functionMetrics.push({
      fn: fnName,
      stage,
      durationMs,
      status,
      ...(clipId !== undefined ? { clipId } : {}),
      ...(metadata !== undefined ? { metadata } : {}),
    });
  }

  private record(
    stage: TelemetryStage,
    status: TelemetryStatus,
    durationMs: number,
    opts: Omit<MeasureOptions, "videoId">,
  ): void {
    const event: TelemetryEvent = {
      timestampIso: new Date().toISOString(),
      stage,
      status,
      durationMs,
      videoId: this.videoId,
      ...(opts.fn !== undefined ? { fn: opts.fn } : {}),
      ...(opts.clipId !== undefined ? { clipId: opts.clipId } : {}),
      ...(opts.metadata !== undefined ? { metadata: opts.metadata } : {}),
    };
    this.events.push(event);
    this.stageDurations.set(stage, roundMs((this.stageDurations.get(stage) ?? 0) + durationMs));
    this.sink.emit(event);
  }
}
