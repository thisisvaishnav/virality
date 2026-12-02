import type { TelemetryScope } from "../../telemetry/types.ts";
import type { CaptionTimeline, VideoId } from "../types.ts";

export interface CaptionProvider {
  readonly name: string;
  fetch(videoId: VideoId, language: string, telemetry?: TelemetryScope): Promise<CaptionTimeline>;
}
