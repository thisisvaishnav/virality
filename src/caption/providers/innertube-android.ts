import { distributeSpanByWeight, isRecord } from "../../shared.ts";
import { NOOP_TELEMETRY_SCOPE } from "../../telemetry/collector.ts";
import type { TelemetryScope } from "../../telemetry/types.ts";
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

interface WordToken {
  readonly text: string;
  readonly startMs: number;
  readonly pEndMs: number;
}

const SENTENCE_END_REGEX = /[.!?]["')\]]*$/;
const NON_SPEECH_MARKER_REGEX =
  /\[(?:music|applause|laughter|cheering|singing|clapping|silence|noise|inaudible|foreign|sighs?|gasps?|coughs?|groans?|chuckles?|snorts?|screaming|crying|background\s+music|sound\s+effects?|sfx)\]/gi;
const WORD_PAUSE_BREAK_MS = 900;
const SOFT_PAUSE_BREAK_MS = 350;
const SOFT_PAUSE_MIN_WORDS = 8;
const MAX_UNPUNCTUATED_WORDS = 18;
const MAX_UNPUNCTUATED_DURATION_MS = 10_000;
const MIN_CUE_DURATION_MS = 50;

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

function cleanSpeechText(raw: string): string {
  return decodeXmlEntities(raw.replace(/<[^>]+>/g, " "))
    .replace(NON_SPEECH_MARKER_REGEX, "")
    .replace(/[♪♫]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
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

function groupWordTokensToCues(rawTokens: readonly WordToken[]): CaptionCue[] {
  if (rawTokens.length === 0) return [];

  const tokens = [...rawTokens].sort((a, b) => a.startMs - b.startMs);
  const hasPunctuation = tokens.some((t) => SENTENCE_END_REGEX.test(t.text));
  const cues: CaptionCue[] = [];
  let groupStart = 0;
  let prevCueEndMs: number | null = null;

  for (let i = 0; i < tokens.length; i++) {
    const curr = tokens[i]!;
    const next = tokens[i + 1];
    const groupWordCount = i - groupStart + 1;
    const firstWord = tokens[groupStart]!;
    const groupSpanMs = curr.startMs - firstWord.startMs;
    const nextGapMs = next ? next.startMs - curr.startMs : 0;

    const unpunctuatedCapReached =
      !hasPunctuation &&
      ((groupWordCount >= SOFT_PAUSE_MIN_WORDS && nextGapMs >= SOFT_PAUSE_BREAK_MS) ||
        groupWordCount >= MAX_UNPUNCTUATED_WORDS ||
        groupSpanMs >= MAX_UNPUNCTUATED_DURATION_MS);

    const shouldBreak =
      next === undefined ||
      SENTENCE_END_REGEX.test(curr.text) ||
      nextGapMs >= WORD_PAUSE_BREAK_MS ||
      unpunctuatedCapReached;

    if (!shouldBreak) continue;

    const startMs =
      prevCueEndMs !== null ? Math.max(firstWord.startMs, prevCueEndMs) : firstWord.startMs;

    let endMs: number;
    if (next) {
      const clamped = Math.max(
        startMs + MIN_CUE_DURATION_MS,
        Math.min(curr.pEndMs, next.startMs),
      );
      endMs = next.startMs > startMs ? Math.min(clamped, next.startMs) : clamped;
    } else {
      endMs = Math.max(startMs + MIN_CUE_DURATION_MS, curr.pEndMs);
    }

    const text = tokens
      .slice(groupStart, i + 1)
      .map((t) => t.text)
      .join(" ");
    cues.push({ text, startMs, endMs });
    prevCueEndMs = endMs;
    groupStart = i + 1;
  }

  return cues;
}

function wordTokensToWords(rawTokens: readonly WordToken[]): CaptionCue[] {
  if (rawTokens.length === 0) return [];

  const tokens = [...rawTokens].sort((a, b) => a.startMs - b.startMs);
  const expanded: WordToken[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const parts = token.text.split(/\s+/).filter((part) => part.length > 0);
    if (parts.length === 0) continue;

    if (parts.length === 1) {
      expanded.push({ text: parts[0]!, startMs: token.startMs, pEndMs: token.pEndMs });
      continue;
    }

    let nextDistinctStartMs: number | undefined;
    for (let k = i + 1; k < tokens.length; k++) {
      if (tokens[k]!.startMs > token.startMs) {
        nextDistinctStartMs = tokens[k]!.startMs;
        break;
      }
    }

    let spanEndMs: number;
    if (nextDistinctStartMs !== undefined) {
      const candidateEnd =
        token.pEndMs > token.startMs
          ? Math.min(token.pEndMs, nextDistinctStartMs)
          : nextDistinctStartMs;
      spanEndMs = Math.max(token.startMs + parts.length, candidateEnd);
    } else {
      const fallbackEnd = token.startMs + Math.max(MIN_CUE_DURATION_MS, parts.length);
      spanEndMs = Math.max(fallbackEnd, token.pEndMs);
    }

    expanded.push(
      ...distributeSpanByWeight(parts, token.startMs, spanEndMs).map((cue) => ({
        text: cue.text,
        startMs: cue.startMs,
        pEndMs: cue.endMs,
      })),
    );
  }

  const words: CaptionCue[] = [];
  let prevEndMs: number | null = null;

  for (let i = 0; i < expanded.length; i++) {
    const curr = expanded[i]!;
    const next = expanded[i + 1];
    const startMs = prevEndMs !== null ? Math.max(curr.startMs, prevEndMs) : curr.startMs;

    let endMs: number;
    if (next) {
      if (next.startMs > startMs) {
        endMs =
          curr.pEndMs > startMs
            ? Math.min(curr.pEndMs, next.startMs)
            : Math.min(next.startMs, startMs + MIN_CUE_DURATION_MS);
      } else {
        endMs = startMs + 1;
      }
    } else {
      endMs = curr.pEndMs > startMs ? curr.pEndMs : startMs + MIN_CUE_DURATION_MS;
    }

    words.push({ text: curr.text, startMs, endMs });
    prevEndMs = endMs;
  }

  return words;
}

function parseTimedtextInternal(xml: string): { readonly cues: CaptionCue[]; readonly words: CaptionCue[] } {
  const plainCues: CaptionCue[] = [];
  const wordTokens: WordToken[] = [];
  let sawSrv3Paragraph = false;
  let sawWordTokens = false;

  const srv3Regex = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
  const wordRegex = /<s\b([^>]*)>([\s\S]*?)<\/s>/g;
  for (const match of xml.matchAll(srv3Regex)) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    const tMatch = /\bt="(\d+)"/.exec(attrs);
    if (!tMatch) continue;
    sawSrv3Paragraph = true;

    const startMs = Number.parseInt(tMatch[1] ?? "0", 10);
    const dMatch = /\bd="(\d+)"/.exec(attrs);
    const durMs = dMatch ? Number.parseInt(dMatch[1] ?? "0", 10) : 2_000;
    const pEndMs = startMs + durMs;

    const sMatches = [...body.matchAll(wordRegex)];
    if (sMatches.length > 0) {
      sawWordTokens = true;
      for (const sMatch of sMatches) {
        const sAttrs = sMatch[1] ?? "";
        const sBody = sMatch[2] ?? "";
        const sOffsetMatch = /\bt="(\d+)"/.exec(sAttrs);
        const sOffsetMs = sOffsetMatch ? Number.parseInt(sOffsetMatch[1] ?? "0", 10) : 0;
        const cleaned = cleanSpeechText(sBody);
        if (cleaned.length > 0) {
          wordTokens.push({ text: cleaned, startMs: startMs + sOffsetMs, pEndMs });
        }
      }
      continue;
    }

    const stripped = decodeXmlEntities(body.replace(/<[^>]+>/g, " "));
    if (stripped.length > 0) {
      plainCues.push({ text: stripped, startMs, endMs: pEndMs });
      const cleaned = cleanSpeechText(body);
      if (cleaned.length > 0) {
        wordTokens.push({ text: cleaned, startMs, pEndMs });
      }
    }
  }

  if (sawWordTokens) {
    return {
      cues: groupWordTokensToCues(wordTokens),
      words: wordTokensToWords(wordTokens),
    };
  }
  if (plainCues.length > 0 || sawSrv3Paragraph) {
    return { cues: plainCues, words: [] };
  }

  // Format 2: standard `<text start="sec" dur="sec">...</text>`
  const cues: CaptionCue[] = [];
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

  return { cues, words: [] };
}

/**
 * Parses YouTube timedtext XML (`<text start=".." dur="..">` or `<p t=".." d="..">`) into sentence-grouped cues
 * and, when srv3 `<s>` word tokens exist, non-overlapping single-word cues.
 */
export function parseTimedtextWithWords(
  xml: string,
): { readonly cues: CaptionCue[]; readonly words: CaptionCue[] } {
  return parseTimedtextInternal(xml);
}

/**
 * Parses YouTube timedtext XML (`<text start=".." dur="..">` or `<p t=".." d="..">`) into integer ms cues.
 * When `<p>` elements contain word-level `<s>` tokens, groups words into non-overlapping sentence cues.
 */
export function parseTimedtextXml(xml: string): CaptionCue[] {
  return parseTimedtextInternal(xml).cues;
}

export class InHouseInnertubeProvider implements CaptionProvider {
  readonly name = "innertube-android";

  async fetch(videoId: VideoId, language: string, telemetry?: TelemetryScope): Promise<CaptionTimeline> {
    const scope = telemetry ?? NOOP_TELEMETRY_SCOPE;

    const payload: unknown = await scope.measure(
      "caption.fetch",
      "innertube.playerRequest",
      async () => {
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

        const json: unknown = await playerRes.json();
        return json;
      },
      { language },
    );

    const selected = scope.measureSync(
      "caption.fetch",
      "innertube.extractAndSelectTrack",
      () => {
        const tracks = extractTracks(payload);
        const track = selectTrack(tracks, language);
        if (!track) {
          throw new CaptionsDisabledError(videoId, language);
        }
        return track;
      },
      { language },
    );

    const xml = await scope.measure(
      "caption.fetch",
      "innertube.timedtextDownload",
      async () => {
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

        const body = await xmlRes.text();
        if (body.trim().length === 0) {
          throw new UpstreamSchemaChangedError("empty timedtext XML body");
        }
        return body;
      },
      { language: selected.languageCode, isAsr: selected.kind === "asr" },
    );

    const { cues, words } = scope.measureSync(
      "caption.fetch",
      "innertube.parseTimedtextXml",
      () => parseTimedtextWithWords(xml),
      { xmlBytes: xml.length },
    );

    return {
      videoId,
      language: selected.languageCode,
      isAutoGenerated: selected.kind === "asr",
      cues,
      ...(words.length > 0 ? { words } : {}),
    };
  }
}
