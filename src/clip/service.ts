import type { CaptionService } from "../caption/service.ts";
import type { CaptionTimeline, VideoId } from "../caption/types.ts";
import { parseVideoId } from "../caption/video-id.ts";
import type { MediaProvider } from "../media/port.ts";
import { TelemetryCollector } from "../telemetry/collector.ts";
import type { TelemetryScope, TelemetrySink } from "../telemetry/types.ts";
import type {
  BoundaryRefiner,
  ClipSegmenter,
  CutExecutionOptions,
  VideoCutter,
} from "./ports.ts";
import type {
  ClipOptions,
  ClipPipelineResult,
  ClipPlanResult,
  ClipProposal,
  RenderedClip,
  VideoAspectMode,
} from "./types.ts";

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

interface PreparedProposals {
  readonly videoId: VideoId;
  readonly collector: TelemetryCollector;
  readonly scope: TelemetryScope;
  readonly timeline: CaptionTimeline;
  readonly proposals: ClipProposal[];
}

function extractClipTranscript(timeline: CaptionTimeline, startMs: number, endMs: number): string {
  return timeline.cues
    .filter((cue) => cue.endMs > startMs && cue.startMs < endMs)
    .map((cue) => cue.text)
    .join(" ")
    .trim();
}

function enrichRenderedClips(
  clips: readonly RenderedClip[],
  proposals: readonly ClipProposal[],
  timeline: CaptionTimeline,
  defaultAspect: VideoAspectMode,
): RenderedClip[] {
  const proposalById = new Map(proposals.map((p) => [p.id, p]));
  return clips.map((clip) => {
    const proposal = proposalById.get(clip.id);
    const transcript = clip.transcript ?? extractClipTranscript(timeline, clip.startMs, clip.endMs);
    const aspect = clip.aspect ?? defaultAspect;
    const score = clip.score ?? proposal?.score;
    const reason = clip.reason ?? proposal?.reason;

    return {
      ...clip,
      aspect,
      ...(score !== undefined ? { score } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(transcript.length > 0 ? { transcript } : {}),
    };
  });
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
    const { videoId, collector, timeline, proposals } = await this.prepareProposals(urlOrId, options);

    return {
      videoId,
      timeline,
      proposals,
      telemetry: collector.summarize(),
    };
  }

  async createClips(req: CreateClipsRequest): Promise<ClipPipelineResult> {
    const { videoId, collector, scope, timeline, proposals } = await this.prepareProposals(
      req.urlOrId,
      req.options,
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
      this.deps.mediaProvider.acquire(videoId, scope),
    );

    // 4. Snap raw transcript boundaries to acoustic silence gaps.
    const refined = await collector.measure(
      "clip.refine",
      { metadata: { proposalCount: proposals.length } },
      () => this.deps.refiner.refine(media.filePath, media.durationMs, proposals, scope),
    );

    // 5. Cut each clip and add clip-relative captions.
    const aspect = req.options.aspect ?? "portrait";
    const framing = req.options.framing ?? "crop";
    const cutOptions: CutExecutionOptions = {
      outDir: req.outDir,
      captionMode: req.options.captionMode ?? "auto",
      aspect,
      framing,
      telemetry: scope,
      ...(req.options.concurrency !== undefined ? { concurrency: req.options.concurrency } : {}),
      onClipComplete: (clip, cutAndCaptionMs) => {
        collector.recordClipCut({
          clipId: clip.id,
          clipDurationMs: clip.durationMs,
          cutAndCaptionMs,
        });
      },
    };

    const rawClips = await collector.measure(
      "clip.cut",
      {
        metadata: {
          clipCount: refined.length,
          captionMode: req.options.captionMode ?? "auto",
          aspect,
          framing,
        },
      },
      () => this.deps.cutter.cut(media.filePath, timeline, refined, cutOptions),
    );

    const clips = enrichRenderedClips(rawClips, proposals, timeline, aspect);

    return {
      videoId,
      timeline,
      clips,
      telemetry: collector.summarize(),
    };
  }

  private async prepareProposals(
    urlOrId: string,
    options: ClipOptions,
  ): Promise<PreparedProposals> {
    const parseStart = performance.now();
    const videoId = parseVideoId(urlOrId);
    const parseDurationMs = performance.now() - parseStart;
    const collector = new TelemetryCollector(videoId, this.deps.telemetrySink);
    collector.recordTiming("pipeline.total", "clip.parseVideoId", parseDurationMs);
    const scope = collector.scope();

    // 1. Fetch transcription + timestamps first (fail-fast before downloading video).
    const timeline = await collector.measure(
      "caption.fetch",
      { metadata: { language: options.language ?? "en" } },
      () =>
        this.deps.captionService.getCaptions(videoId, {
          ...(options.language !== undefined ? { language: options.language } : {}),
          telemetry: scope,
        }),
    );

    // 2. Propose non-overlapping semantic clip spans from timestamps.
    const proposals = await collector.measure(
      "clip.segment",
      { metadata: { cueCount: timeline.cues.length, maxClips: options.maxClips } },
      () => this.deps.segmenter.propose(timeline, options, scope),
    );

    return { videoId, collector, scope, timeline, proposals };
  }
}
