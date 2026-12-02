import {
  CaptionsDisabledError,
  RateLimitedError,
  UpstreamSchemaChangedError,
  type CaptionCue,
  type CaptionTimeline,
  type VideoId,
} from "../types.ts";
import type { CaptionProvider } from "./port.ts";

// One-file Innertube config for quick updates if YouTube rotates client versions.
const INNERTUBE_ANDROID_CONFIG = {
  endpoint: "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
  clientName: "ANDROID",
  clientVersion: "20.10.38",
  userAgent: "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
  timeoutMs: 8_000,
} as const;

interface RawCaptionTrack {
  baseUrl: string;
  languageCode: string;
  kind?: string;
}

const ENTITY_MAP: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": "\"",
  "&#39;": "'",
  "&apos;": "'",
};

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&(amp|lt|gt|quot|apos|#39);/g, (match) => ENTITY_MAP[match] ?? match)
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/\s+/g, " ")
    .trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extractTracks(payload: unknown): RawCaptionTrack[] {
  if (!isRecord(payload)) {
    throw new UpstreamSchemaChangedError("player response is not an object");
  }
  const captions = payload["captions"];
  if (!isRecord(captions)) {
    return [];
  }
  const renderer = captions["playerCaptionsTracklistRenderer"];
  if (!isRecord(renderer)) {
    return [];
  }
  const rawList = renderer["captionTracks"];
  if (!Array.isArray(rawList)) {
    return [];
  }

  const tracks: RawCaptionTrack[] = [];
  for (const item of rawList) {
    if (!isRecord(item)) continue;
    const baseUrl = item["baseUrl"];
    const languageCode = item["languageCode"];
    const kind = item["kind"];
    if (typeof baseUrl === "string" && typeof languageCode === "string") {
      tracks.push({
        baseUrl,
        languageCode,
        ...(typeof kind === "string" ? { kind } : {}),
      });
    }
  }
  return tracks;
}

function selectTrack(tracks: readonly RawCaptionTrack[], language: string): RawCaptionTrack | undefined {
  const exactManual = tracks.find((t) => t.languageCode === language && t.kind !== "asr");
  if (exactManual) return exactManual;
  return tracks.find((t) => t.languageCode === language && t.kind === "asr");
}

/**
 * Parses YouTube timedtext XML (`<text start=".." dur="..">` or `<p t=".." d="..">`) into integer ms cues.
 */
export function parseTimedtextXml(xml: string): CaptionCue[] {
  const cues: CaptionCue[] = [];

  // Format 1: srv3 `<p t="ms" d="ms">...</p>`
  const srv3Regex = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
  for (const match of xml.matchAll(srv3Regex)) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    const tMatch = /\bt="(\d+)"/.exec(attrs);
    if (!tMatch) continue;
    const startMs = Number.parseInt(tMatch[1] ?? "0", 10);
    const dMatch = /\bd="(\d+)"/.exec(attrs);
    const durMs = dMatch ? Number.parseInt(dMatch[1] ?? "0", 10) : 2_000;
    const stripped = decodeXmlEntities(body.replace(/<[^>]+>/g, " "));
    if (stripped.length > 0) {
      cues.push({ text: stripped, startMs, endMs: startMs + durMs });
    }
  }
  if (cues.length > 0) return cues;

  // Format 2: standard `<text start="sec" dur="sec">...</text>`
  const textRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
  for (const match of xml.matchAll(textRegex)) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    const startMatch = /\bstart="([\d.]+)"/.exec(attrs);
    if (!startMatch) continue;
    const startMs = Math.round(Number.parseFloat(startMatch[1] ?? "0") * 1000);
    const durMatch = /\bdur="([\d.]+)"/.exec(attrs);
    const durMs = durMatch ? Math.round(Number.parseFloat(durMatch[1] ?? "0") * 1000) : 2_000;
    const stripped = decodeXmlEntities(body.replace(/<[^>]+>/g, " "));
    if (stripped.length > 0) {
      cues.push({ text: stripped, startMs, endMs: startMs + durMs });
    }
  }

  return cues;
}

export class InHouseInnertubeProvider implements CaptionProvider {
  readonly name = "innertube-android";

  async fetch(videoId: VideoId, language: string): Promise<CaptionTimeline> {
    const playerRes = await fetch(INNERTUBE_ANDROID_CONFIG.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": INNERTUBE_ANDROID_CONFIG.userAgent,
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: INNERTUBE_ANDROID_CONFIG.clientName,
            clientVersion: INNERTUBE_ANDROID_CONFIG.clientVersion,
          },
        },
      }),
      signal: AbortSignal.timeout(INNERTUBE_ANDROID_CONFIG.timeoutMs),
    });

    if (playerRes.status === 429) {
      throw new RateLimitedError();
    }
    if (!playerRes.ok) {
      throw new UpstreamSchemaChangedError(`player HTTP ${playerRes.status}`);
    }

    const payload: unknown = await playerRes.json();
    const tracks = extractTracks(payload);
    const selected = selectTrack(tracks, language);
    if (!selected) {
      throw new CaptionsDisabledError(videoId, language);
    }

    const xmlRes = await fetch(selected.baseUrl, {
      headers: { "User-Agent": INNERTUBE_ANDROID_CONFIG.userAgent },
      signal: AbortSignal.timeout(INNERTUBE_ANDROID_CONFIG.timeoutMs),
    });
    if (xmlRes.status === 429) {
      throw new RateLimitedError();
    }
    if (!xmlRes.ok) {
      throw new UpstreamSchemaChangedError(`timedtext HTTP ${xmlRes.status}`);
    }

    const xml = await xmlRes.text();
    if (xml.trim().length === 0) {
      throw new UpstreamSchemaChangedError("empty timedtext XML body");
    }

    const cues = parseTimedtextXml(xml);
    return {
      videoId,
      language: selected.languageCode,
      isAutoGenerated: selected.kind === "asr",
      cues,
    };
  }
}
