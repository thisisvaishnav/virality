import type { CaptionTimeline } from "../caption/types.ts";
import type { TelemetryScope } from "../telemetry/types.ts";
import type {
  CaptionRenderMode,
  ClipOptions,
  ClipProposal,
  PortraitFraming,
  RefinedClip,
  RenderedClip,
  VideoAspectMode,
} from "./types.ts";

export interface ClipSegmenter {
  propose(
    timeline: CaptionTimeline,
    opts: ClipOptions,
    telemetry?: TelemetryScope,
  ): Promise<ClipProposal[]>;
}

export interface BoundaryRefiner {
  refine(
    mediaPath: string,
    mediaDurationMs: number,
    proposals: readonly ClipProposal[],
    telemetry?: TelemetryScope,
  ): Promise<RefinedClip[]>;
}

export interface CutExecutionOptions {
  readonly outDir: string;
  readonly captionMode: CaptionRenderMode;
  readonly aspect?: VideoAspectMode;
  readonly framing?: PortraitFraming;
  readonly concurrency?: number;
  readonly telemetry?: TelemetryScope;
  readonly onClipComplete?: (clip: RenderedClip, cutAndCaptionMs: number) => void;
}

export interface VideoCutter {
  cut(
    mediaPath: string,
    timeline: CaptionTimeline,
    clips: readonly RefinedClip[],
    opts: CutExecutionOptions,
  ): Promise<RenderedClip[]>;
}
