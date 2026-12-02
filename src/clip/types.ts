import type { CaptionTimeline, VideoId } from "../caption/types.ts";
import type { PipelineTelemetry } from "../telemetry/types.ts";

export type ClipId = string & { readonly __brand: "ClipId" };

export function createClipId(videoId: VideoId, index: number): ClipId {
  // Constructive format: <videoId>-clip-<1-based-padded>
  const padded = String(index + 1).padStart(2, "0");
  return `${videoId}-clip-${padded}` as ClipId;
}

export type CaptionRenderMode = "auto" | "burn" | "soft" | "sidecar";

export type VideoAspectMode = "portrait" | "landscape";

export type PortraitFraming = "crop" | "blur-pad";

export interface ClipOptions {
  readonly minDurationMs: number;
  readonly maxDurationMs: number;
  readonly maxClips: number;
  readonly language?: string;
  readonly captionMode?: CaptionRenderMode;
  readonly aspect?: VideoAspectMode;
  readonly framing?: PortraitFraming;
  readonly concurrency?: number;
}

export interface ClipProposal {
  readonly id: ClipId;
  readonly startMs: number;
  readonly endMs: number;
  readonly score: number;
  readonly reason: string;
}

export interface RefinedClip {
  readonly id: ClipId;
  readonly startMs: number;
  readonly endMs: number;
  readonly preRollFadeMs: number;
  readonly postRollFadeMs: number;
}

export interface RenderedClip {
  readonly id: ClipId;
  readonly filePath: string;
  readonly captionFilePath: string;
  readonly vttFilePath?: string;
  readonly captionModeApplied: Exclude<CaptionRenderMode, "auto">;
  readonly aspect?: VideoAspectMode;
  readonly width?: number;
  readonly height?: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly score?: number;
  readonly reason?: string;
  readonly transcript?: string;
}

export interface ClipPipelineResult {
  readonly videoId: VideoId;
  readonly timeline: CaptionTimeline;
  readonly clips: readonly RenderedClip[];
  readonly telemetry: PipelineTelemetry;
}

export interface ClipPlanResult {
  readonly videoId: VideoId;
  readonly timeline: CaptionTimeline;
  readonly proposals: readonly ClipProposal[];
  readonly telemetry: PipelineTelemetry;
}
