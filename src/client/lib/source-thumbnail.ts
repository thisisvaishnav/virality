import type { SourceDto } from "../../shared/types.js";
import { extractYouTubeVideoId } from "../../shared/youtube.js";

type ThumbnailSource = Pick<SourceDto,
  "kind" | "youtubeUrl" | "youtubeVideoId" | "thumbnailUrl" | "status" | "isExpired">;

function youtubeThumbnailFromId(videoId: string | null): string | null {
  return videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId)
    ? 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg'
    : null;
}

export function getSubmittedYouTubeThumbnail(url: string): string | null {
  return youtubeThumbnailFromId(extractYouTubeVideoId(url));
}

export function getSourceThumbnail(source: ThumbnailSource): string | null {
  if (source.status !== "ready" || source.isExpired) return null;
  if (source.kind !== "youtube") return source.thumbnailUrl;
  return source.youtubeUrl
    ? getSubmittedYouTubeThumbnail(source.youtubeUrl)
    : youtubeThumbnailFromId(source.youtubeVideoId);
}
