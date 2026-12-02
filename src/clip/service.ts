import type { CaptionService } from "../caption/service.ts";
import { parseVideoId } from "../caption/video-id.ts";
import type { MediaProvider } from "../media/port.ts";
import { TelemetryCollector } from "../telemetry/collector.ts";
import type { TelemetrySink } from "../telemetry/types.ts";
import type { BoundaryRefiner, ClipSegmenter, VideoCutter } from "./ports.ts";
import type { ClipOptions, ClipPipelineResult, ClipPlanResult } from "./types.ts";

export interface ClipServiceDependencies {
  readonly captionService: CaptionService;
  readonly mediaProvider: MediaProvider;
  readonly segmenter: ClipSegmenter;
  readonly refiner: BoundaryRefiner;
  readonly cutter: VideoCutter;
  readonly telemetrySink?: TelemetrySink;
}

export interface CreateClipsRequest {
  readonly urlOrId: string;
  readonly outDir: string;
  readonly options: ClipOptions;
}

export class ClipService {
  private readonly deps: ClipServiceDependencies;

  constructor(deps: ClipServiceDependencies) {
    this.deps = deps;
  }

  /**
   * Fetches captions and proposes natural cut timestamps without downloading the video.
   */
  async planClips(urlOrId: string, options: ClipOptions): Promise<ClipPlanResult> {
    const videoId = parseVideoId(urlOrId);
    const collector = new TelemetryCollector(videoId, this.deps.telemetrySink);

    const timeline = await collector.measure(
      "caption.fetch",
      { metadata: { language: options.language ?? "en" } },
      () =>
        this.deps.captionService.getCaptions(
          videoId,
          options.language !== undefined ? { language: options.language } : {},
        ),
    );

    const proposals = await collector.measure(
      "clip.segment",
      { metadata: { cueCount: timeline.cues.length, maxClips: options.maxClips } },
      () => this.deps.segmenter.propose(timeline, options),
    );

    return {
      videoId,
      timeline,
      proposals,
      telemetry: collector.summarize(),
    };
  }

  async createClips(req: CreateClipsRequest): Promise<ClipPipelineResult> {
    const videoId = parseVideoId(req.urlOrId);
    const collector = new TelemetryCollector(videoId, this.deps.telemetrySink);

    // 1. Fetch transcription + timestamps first (fail-fast before downloading video).
    const timeline = await collector.measure(
      "caption.fetch",
      { metadata: { language: req.options.language ?? "en" } },
      () =>
        this.deps.captionService.getCaptions(
          videoId,
          req.options.language !== undefined ? { language: req.options.language } : {},
        ),
    );

    // 2. Propose non-overlapping semantic clip spans from timestamps.
    const proposals = await collector.measure(
      "clip.segment",
      { metadata: { cueCount: timeline.cues.length, maxClips: req.options.maxClips } },
      () => this.deps.segmenter.propose(timeline, req.options),
    );

    if (proposals.length === 0) {
      return {
        videoId,
        timeline,
        clips: [],
        telemetry: collector.summarize(),
      };
    }

    // 3. Acquire local media asset.
    const media = await collector.measure("media.acquire", {}, () =>
      this.deps.mediaProvider.acquire(videoId),
    );

    // 4. Snap raw transcript boundaries to acoustic silence gaps.
    const refined = await collector.measure(
      "clip.refine",
      { metadata: { proposalCount: proposals.length } },
      () => this.deps.refiner.refine(media.filePath, media.durationMs, proposals),
    );

    // 5. Cut each clip and add clip-relative captions.
    const clips = await collector.measure(
      "clip.cut",
      { metadata: { clipCount: refined.length, captionMode: req.options.captionMode ?? "auto" } },
      () =>
        this.deps.cutter.cut(media.filePath, timeline, refined, {
          outDir: req.outDir,
          captionMode: req.options.captionMode ?? "auto",
          onClipComplete: (clip, cutAndCaptionMs) => {
            collector.recordClipCut({
              clipId: clip.id,
              clipDurationMs: clip.durationMs,
              cutAndCaptionMs,
            });
          },
        }),
    );

    return {
      videoId,
      timeline,
      clips,
      telemetry: collector.summarize(),
    };
  }
}
