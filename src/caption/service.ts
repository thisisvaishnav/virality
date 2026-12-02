import { NOOP_TELEMETRY_SCOPE } from "../telemetry/collector.ts";
import type { TelemetryScope } from "../telemetry/types.ts";
import type { CaptionProvider } from "./providers/port.ts";
import type { CaptionTimeline, VideoId } from "./types.ts";
import { parseVideoId } from "./video-id.ts";

export interface GetCaptionsOptions {
  readonly language?: string;
  readonly telemetry?: TelemetryScope;
}

export class CaptionService {
  private readonly provider: CaptionProvider;
  private readonly cache = new Map<string, CaptionTimeline>();

  constructor(provider: CaptionProvider) {
    this.provider = provider;
  }

  async getCaptions(urlOrId: string, opts: GetCaptionsOptions = {}): Promise<CaptionTimeline> {
    const scope = opts.telemetry ?? NOOP_TELEMETRY_SCOPE;
    const videoId = scope.measureSync("caption.fetch", "caption.parseVideoId", () =>
      parseVideoId(urlOrId),
    );
    const language = opts.language ?? "en";
    const key = `${videoId}:${language}`;

    const cached = scope.measureSync(
      "caption.fetch",
      "caption.cacheLookup",
      () => this.cache.get(key),
      { language },
    );
    if (cached) {
      return cached;
    }

    const timeline = await this.provider.fetch(videoId, language, scope);
    this.cache.set(key, timeline);
    return timeline;
  }

  clearCache(videoId?: VideoId): void {
    if (!videoId) {
      this.cache.clear();
      return;
    }
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${videoId}:`)) {
        this.cache.delete(key);
      }
    }
  }
}
