import { performance } from "node:perf_hooks";
import type { Writable } from "node:stream";
import type {
  ClipCutMetric,
  PipelineTelemetry,
  TelemetryEvent,
  TelemetrySink,
  TelemetryStage,
} from "./types.ts";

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
  readonly clipId?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export class TelemetryCollector {
  private readonly sink: TelemetrySink;
  private readonly videoId: string;
  private readonly events: TelemetryEvent[] = [];
  private readonly stageDurations = new Map<TelemetryStage, number>();
  private readonly perClipMetrics: ClipCutMetric[] = [];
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
      const durationMs = Math.round(performance.now() - start);
      this.record(stage, "ok", durationMs, opts);
      return result;
    } catch (err) {
      const durationMs = Math.round(performance.now() - start);
      this.record(stage, "error", durationMs, opts);
      throw err;
    }
  }

  recordClipCut(metric: ClipCutMetric): void {
    this.perClipMetrics.push(metric);
  }

  summarize(): PipelineTelemetry {
    const totalMs = Math.round(performance.now() - this.pipelineStart);
    this.record("pipeline.total", "ok", totalMs, {});

    return {
      videoId: this.videoId,
      captionFetchMs: this.stageDurations.get("caption.fetch") ?? 0,
      segmentationMs: this.stageDurations.get("clip.segment") ?? 0,
      mediaAcquisitionMs: this.stageDurations.get("media.acquire") ?? 0,
      boundaryRefinementMs: this.stageDurations.get("clip.refine") ?? 0,
      videoCutAndCaptionMs: this.stageDurations.get("clip.cut") ?? 0,
      totalMs,
      perClip: [...this.perClipMetrics],
      events: [...this.events],
    };
  }

  private record(
    stage: TelemetryStage,
    status: "ok" | "error",
    durationMs: number,
    opts: Omit<MeasureOptions, "videoId">,
  ): void {
    const event: TelemetryEvent = {
      timestampIso: new Date().toISOString(),
      stage,
      status,
      durationMs,
      videoId: this.videoId,
      ...(opts.clipId !== undefined ? { clipId: opts.clipId } : {}),
      ...(opts.metadata !== undefined ? { metadata: opts.metadata } : {}),
    };
    this.events.push(event);
    this.stageDurations.set(stage, (this.stageDurations.get(stage) ?? 0) + durationMs);
    this.sink.emit(event);
  }
}
