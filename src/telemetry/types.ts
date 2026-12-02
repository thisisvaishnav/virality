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
}
