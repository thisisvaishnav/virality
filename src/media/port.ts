import type { VideoId } from "../caption/types.ts";

export interface MediaAsset {
  readonly videoId: VideoId;
  readonly filePath: string;
  readonly durationMs: number;
}

export interface MediaProvider {
  readonly name: string;
  acquire(videoId: VideoId): Promise<MediaAsset>;
}

export class MediaAcquisitionError extends Error {
  readonly code = "MediaAcquisitionError" as const;
  constructor(message: string) {
    super(message);
    this.name = "MediaAcquisitionError";
  }
}
