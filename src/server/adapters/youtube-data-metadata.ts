import { extractYouTubeVideoId } from "../../shared/youtube.js";
import type { YouTubeMetadataPort, YouTubeMetadataResult } from "./ports.js";

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]);
const MAX_DURATION_SEC = 24 * 60 * 60;
const YOUTUBE_UNAVAILABLE = "YouTube metadata is unavailable. Upload a copy you are authorized to use instead.";

function parseYouTubeId(input: string): string | null {
  const trimmed = input.trim();
  if (VIDEO_ID.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" || !YOUTUBE_HOSTS.has(url.hostname) ||
        url.username || url.password || url.port) return null;
    const id = extractYouTubeVideoId(trimmed);
    return id && VIDEO_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

function durationFromIso(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parts = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value);
  if (!parts) return null;
  const elapsed = Number(parts[1] ?? 0) * 86_400 + Number(parts[2] ?? 0) * 3600 +
    Number(parts[3] ?? 0) * 60 + Number(parts[4] ?? 0);
  return Number.isFinite(elapsed) && elapsed > 0 && elapsed <= MAX_DURATION_SEC ? Math.ceil(elapsed) : null;
}

export class YouTubeDataMetadataAdapter implements YouTubeMetadataPort {
  constructor(private readonly options: { apiKey?: string; fetcher?: typeof fetch; timeoutMs?: number } = {}) {}

  async inspectUrl(input: string): Promise<YouTubeMetadataResult> {
    const videoId = parseYouTubeId(input);
    if (!videoId) return { ok: false, code: "invalid_url", reason: "Enter a valid HTTPS YouTube URL." };
    const apiKey = this.options.apiKey?.trim();
    const unavailable = { ok: false, code: "metadata_unavailable", reason: YOUTUBE_UNAVAILABLE } as const;
    if (!apiKey) return unavailable;
    try {
      const url = new URL("https://youtube.googleapis.com/youtube/v3/videos");
      url.searchParams.set("part", "snippet,contentDetails");
      url.searchParams.set("id", videoId);
      url.searchParams.set("key", apiKey);
      const response = await (this.options.fetcher ?? fetch)(url, {
        redirect: "error",
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000)
      });
      if (!response.ok) return unavailable;
      const data = await response.json() as {
        items?: Array<{ id?: string; snippet?: { title?: string }; contentDetails?: { duration?: string } }>;
      };
      const video = data.items?.find((candidate) => candidate.id === videoId);
      const title = typeof video?.snippet?.title === "string" ? video.snippet.title.trim().slice(0, 512) : "";
      const durationSec = durationFromIso(video?.contentDetails?.duration);
      if (!title || durationSec === null) return unavailable;
      return { ok: true, videoId, title, durationSec, thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` };
    } catch {
      return unavailable;
    }
  }

}
