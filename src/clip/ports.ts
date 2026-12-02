import type { CaptionTimeline } from "../caption/types.ts";
import type {
  CaptionRenderMode,
  ClipOptions,
  ClipProposal,
  RefinedClip,
  RenderedClip,
} from "./types.ts";

export interface ClipSegmenter {
  propose(timeline: CaptionTimeline, opts: ClipOptions): Promise<ClipProposal[]>;
}

export interface BoundaryRefiner {
  refine(
    mediaPath: string,
    mediaDurationMs: number,
    proposals: readonly ClipProposal[],
  ): Promise<RefinedClip[]>;
}

export interface CutExecutionOptions {
  readonly outDir: string;
  readonly captionMode: CaptionRenderMode;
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
