export type TelemetryStage =
  | "caption.fetch"
  | "clip.segment"
  | "media.acquire"
  | "clip.refine"
  | "clip.cut"
  | "pipeline.total";

export type TelemetryStatus = "ok" | "error";

export interface TelemetryEvent {
  readonly timestampIso: string;
  readonly stage: TelemetryStage;
  readonly status: TelemetryStatus;
  readonly durationMs: number;
  readonly videoId: string;
  readonly fn?: string;
  readonly clipId?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface TelemetrySink {
  emit(event: TelemetryEvent): void;
}

export interface ClipCutMetric {
  readonly clipId: string;
  readonly clipDurationMs: number;
  readonly cutAndCaptionMs: number;
}

export interface FunctionTimingMetric {
  readonly fn: string;
  readonly stage: TelemetryStage;
  readonly durationMs: number;
  readonly status: TelemetryStatus;
  readonly clipId?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface FunctionTimingSummary {
  readonly fn: string;
  readonly stage: TelemetryStage;
  readonly calls: number;
  readonly totalMs: number;
  readonly avgMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly pctOfTotal: number;
}

export interface TelemetryScope {
  measure<T>(
    stage: TelemetryStage,
    fnName: string,
    fn: () => Promise<T>,
    metadata?: Readonly<Record<string, string | number | boolean>>,
    clipId?: string,
  ): Promise<T>;
  measureSync<T>(
    stage: TelemetryStage,
    fnName: string,
    fn: () => T,
    metadata?: Readonly<Record<string, string | number | boolean>>,
    clipId?: string,
  ): T;
}

export interface PipelineTelemetry {
  readonly videoId: string;
  readonly captionFetchMs: number;
  readonly segmentationMs: number;
  readonly mediaAcquisitionMs: number;
  readonly boundaryRefinementMs: number;
  readonly videoCutAndCaptionMs: number;
  readonly totalMs: number;
  readonly perClip: readonly ClipCutMetric[];
  readonly events: readonly TelemetryEvent[];
  readonly functions: readonly FunctionTimingMetric[];
  readonly functionSummary: readonly FunctionTimingSummary[];
}
