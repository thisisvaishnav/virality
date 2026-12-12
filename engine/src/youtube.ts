import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { TranscriptCue, VideoMetadata } from "./types.js";

const execFileAsync = promisify(execFile);

export type YouTubeFetchResult =
  | {
      ok: true;
      metadata: VideoMetadata;
      cues: TranscriptCue[];
      description: string;
    }
  | {
      ok: false;
      code: "invalid_url" | "fetch_failed";
      reason: string;
    };

export type YouTubeDownloadResult =
  | {
      ok: true;
      filePath: string;
    }
  | {
      ok: false;
      code: "yt_dlp_missing" | "download_failed";
      reason: string;
    };

interface CaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
}

/**
 * Extracts a YouTube video ID from standard watch, short, share, live, or embed URLs.
 */
export function extractYouTubeVideoId(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "youtu.be") {
      const id = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
      return id.length >= 6 ? id : null;
    }
    if (host === "youtube.com" || host === "m.youtube.com") {
      if (parsed.pathname === "/watch") {
        const v = parsed.searchParams.get("v");
        return v && v.length >= 6 ? v : null;
      }
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (
        (parts[0] === "shorts" || parts[0] === "live" || parts[0] === "embed") &&
        parts[1]
      ) {
        return parts[1];
      }
    }
  } catch {
    return null;
  }
  return null;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parses YouTube timedtext JSON3 or XML responses into normalized transcript cues.
 */
export function parseCaptionPayload(payload: string): TranscriptCue[] {
  const trimmed = payload.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        events?: Array<{
          tStartMs?: number;
          dDurationMs?: number;
          segs?: Array<{ utf8?: string }>;
        }>;
      };
      const cues: TranscriptCue[] = [];
      for (const ev of parsed.events ?? []) {
        if (!ev.segs || typeof ev.tStartMs !== "number") continue;
        const text = decodeHtmlEntities(ev.segs.map((s) => s.utf8 ?? "").join(""));
        if (!text) continue;
        const startSec = Math.max(0, ev.tStartMs / 1000);
        const durSec = Math.max(0.5, (ev.dDurationMs ?? 3000) / 1000);
        cues.push({
          startSec: Number(startSec.toFixed(2)),
          endSec: Number((startSec + durSec).toFixed(2)),
          text
        });
      }
      return cues;
    } catch {
      return [];
    }
  }

  const cues: TranscriptCue[] = [];
  const textTagPattern = /<text\s+([^>]+)>([\s\S]*?)<\/text>/g;
  for (const match of trimmed.matchAll(textTagPattern)) {
    const attrs = match[1] ?? "";
    const rawBody = match[2] ?? "";
    const startMatch = attrs.match(/start="([^"]+)"/);
    const durMatch = attrs.match(/dur="([^"]+)"/);
    const startSec = Number(startMatch?.[1] ?? "0");
    const durSec = Number(durMatch?.[1] ?? "3");
    const text = decodeHtmlEntities(rawBody.replace(/<[^>]+>/g, " "));
    if (!Number.isFinite(startSec) || !text) continue;
    const safeDur = Number.isFinite(durSec) && durSec > 0 ? durSec : 3;
    cues.push({
      startSec: Number(Math.max(0, startSec).toFixed(2)),
      endSec: Number(Math.max(0.5, startSec + safeDur).toFixed(2)),
      text
    });
  }
  return cues;
}

function extractPlayerResponseJson(html: string): Record<string, unknown> | null {
  const marker = "ytInitialPlayerResponse";
  const idx = html.indexOf(marker);
  if (idx === -1) return null;

  const braceStart = html.indexOf("{", idx);
  if (braceStart === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = braceStart; i < html.length; i++) {
    const ch = html[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(braceStart, i + 1)) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function selectCaptionTrack(tracks: CaptionTrack[], language: string): CaptionTrack | null {
  if (tracks.length === 0) return null;
  const langLower = language.toLowerCase();
  const exactManual = tracks.find(
    (t) => t.languageCode?.toLowerCase() === langLower && t.kind !== "asr" && t.baseUrl
  );
  if (exactManual) return exactManual;
  const exactAny = tracks.find((t) => t.languageCode?.toLowerCase() === langLower && t.baseUrl);
  if (exactAny) return exactAny;
  const prefixAny = tracks.find(
    (t) => t.languageCode?.toLowerCase().startsWith(langLower.split("-")[0] ?? "en") && t.baseUrl
  );
  if (prefixAny) return prefixAny;
  return tracks.find((t) => Boolean(t.baseUrl)) ?? null;
}

/**
 * Fetches YouTube metadata and available timedtext captions without requiring yt-dlp.
 */
export async function fetchYouTubeVideoInfo(
  urlOrId: string,
  options: { language?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {}
): Promise<YouTubeFetchResult> {
  const videoId = extractYouTubeVideoId(urlOrId);
  if (!videoId) {
    return {
      ok: false,
      code: "invalid_url",
      reason: "Enter a valid YouTube link (youtube.com/watch?v=..., youtu.be/..., or /shorts/...)."
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const language = options.language ?? "en";
  const timeoutMs = options.timeoutMs ?? 12_000;
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

  let title = `YouTube Video (${videoId})`;
  let authorName: string | null = null;
  let thumbnailUrl: string | null = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  let durationSec = 0;
  let description = "";
  let cues: TranscriptCue[] = [];
  let gotAnySource = false;

  // 1. Fetch oEmbed metadata (fast, reliable public JSON)
  try {
    const oembedRes = await fetchImpl(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
      { signal: AbortSignal.timeout(timeoutMs) }
    );
    if (oembedRes.ok) {
      const oembed = (await oembedRes.json()) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      };
      if (oembed.title) title = oembed.title;
      if (oembed.author_name) authorName = oembed.author_name;
      if (oembed.thumbnail_url) thumbnailUrl = oembed.thumbnail_url;
      gotAnySource = true;
    }
  } catch {
    // Continue to watch page fallback
  }

  // 2. Fetch watch page HTML for duration, description, and caption tracks
  try {
    const pageRes = await fetchImpl(watchUrl, {
      headers: {
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "accept-language": "en-US,en;q=0.9"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (pageRes.ok) {
      const html = await pageRes.text();
      const playerResponse = extractPlayerResponseJson(html);
      if (playerResponse) {
        gotAnySource = true;
        const videoDetails = playerResponse.videoDetails as
          | {
              title?: string;
              author?: string;
              lengthSeconds?: string;
              shortDescription?: string;
            }
          | undefined;
        if (videoDetails?.title) title = videoDetails.title;
        if (videoDetails?.author) authorName = videoDetails.author;
        if (videoDetails?.shortDescription) description = videoDetails.shortDescription;
        const parsedDuration = Number(videoDetails?.lengthSeconds ?? "0");
        if (Number.isFinite(parsedDuration) && parsedDuration > 0) {
          durationSec = parsedDuration;
        }

        const captionsObj = playerResponse.captions as
          | {
              playerCaptionsTracklistRenderer?: {
                captionTracks?: CaptionTrack[];
              };
            }
          | undefined;
        const tracks = captionsObj?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
        const selectedTrack = selectCaptionTrack(tracks, language);
        if (selectedTrack?.baseUrl) {
          const captionUrl = selectedTrack.baseUrl.includes("fmt=")
            ? selectedTrack.baseUrl
            : `${selectedTrack.baseUrl}&fmt=json3`;
          const captionRes = await fetchImpl(captionUrl, {
            signal: AbortSignal.timeout(timeoutMs)
          });
          if (captionRes.ok) {
            cues = parseCaptionPayload(await captionRes.text());
          }
        }
      }
    }
  } catch {
    // Handled below if neither oEmbed nor page succeeded
  }

  if (!gotAnySource) {
    return {
      ok: false,
      code: "fetch_failed",
      reason:
        "Could not reach YouTube metadata for this link. Check network access or upload a local video file."
    };
  }

  if (durationSec <= 0 && cues.length > 0) {
    durationSec = Math.ceil(cues[cues.length - 1]?.endSec ?? 0);
  }

  return {
    ok: true,
    metadata: {
      videoId,
      title,
      authorName,
      thumbnailUrl,
      durationSec,
      sourceType: "youtube"
    },
    cues,
    description
  };
}

/**
 * Checks whether `yt-dlp` is installed on PATH.
 */
export async function checkYtDlpAvailable(): Promise<boolean> {
  try {
    await execFileAsync("yt-dlp", ["--version"], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Downloads a YouTube video as MP4 using `yt-dlp` when installed.
 */
export async function downloadYouTubeVideo(
  youtubeUrl: string,
  destDir: string,
  fileStem = "source"
): Promise<YouTubeDownloadResult> {
  const available = await checkYtDlpAvailable();
  if (!available) {
    return {
      ok: false,
      code: "yt_dlp_missing",
      reason:
        "yt-dlp is not installed on this machine. Install it (`brew install yt-dlp`) to auto-download YouTube videos, or upload/provide a local video file to split."
    };
  }

  const outputPath = join(destDir, `${fileStem}.mp4`);
  try {
    await execFileAsync(
      "yt-dlp",
      [
        "--no-playlist",
        "-f",
        "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b",
        "--merge-output-format",
        "mp4",
        "-o",
        outputPath,
        youtubeUrl
      ],
      { timeout: 180_000, maxBuffer: 10 * 1024 * 1024 }
    );
    if (!existsSync(outputPath)) {
      return {
        ok: false,
        code: "download_failed",
        reason: "yt-dlp finished without writing an MP4 file."
      };
    }
    return { ok: true, filePath: outputPath };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: "download_failed",
      reason: `yt-dlp download failed: ${message}`
    };
  }
}
