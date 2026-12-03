import type { CaptionCue } from "../../caption/types.ts";
import { distributeSpanByWeight } from "../../shared.ts";

export interface SubtitleFormatOptions {
  readonly maxWordsPerCue?: number;
  readonly wordCues?: readonly CaptionCue[];
  readonly preserveCues?: boolean;
}

const DEFAULT_MAX_WORDS_PER_CUE = 3;
const WORD_GAP_BREAK_MS = 450;
const SENTENCE_END_REGEX = /[.!?]["')\]]*$/;

function resolveMaxWordsPerCue(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_MAX_WORDS_PER_CUE;
  }
  return Math.max(1, Math.floor(raw));
}

function splitWords(text: string): string[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return [];
  }
  return trimmed.split(/\s+/);
}

function splitCueToBalancedChunks(words: readonly string[], maxWordsPerCue: number): string[] {
  const sentences: string[][] = [];
  let current: string[] = [];

  for (const word of words) {
    current.push(word);
    if (SENTENCE_END_REGEX.test(word)) {
      sentences.push(current);
      current = [];
    }
  }
  if (current.length > 0) {
    sentences.push(current);
  }

  const chunks: string[] = [];
  for (const sentenceWords of sentences) {
    if (sentenceWords.length <= maxWordsPerCue) {
      chunks.push(sentenceWords.join(" "));
      continue;
    }

    const chunkCount = Math.ceil(sentenceWords.length / maxWordsPerCue);
    const baseSize = Math.floor(sentenceWords.length / chunkCount);
    const remainder = sentenceWords.length % chunkCount;
    let offset = 0;

    for (let i = 0; i < chunkCount; i++) {
      const size = baseSize + (i < remainder ? 1 : 0);
      chunks.push(sentenceWords.slice(offset, offset + size).join(" "));
      offset += size;
    }
  }

  return chunks;
}

function sliceAndClampCues(
  cues: readonly CaptionCue[],
  clipStartMs: number,
  clipEndMs: number,
): CaptionCue[] {
  const clipDurationMs = Math.max(0, clipEndMs - clipStartMs);
  if (clipDurationMs === 0 || cues.length === 0) {
    return [];
  }

  const ordered = [...cues].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const sliced: CaptionCue[] = [];
  let prevEndMs = 0;

  for (const cue of ordered) {
    if (cue.endMs <= clipStartMs || cue.startMs >= clipEndMs) {
      continue;
    }

    const shiftedStartMs = Math.max(0, Math.round(cue.startMs - clipStartMs));
    const relStartMs = Math.max(shiftedStartMs, prevEndMs);
    const relEndMs = Math.min(Math.round(clipDurationMs), Math.round(cue.endMs - clipStartMs));
    if (relEndMs <= relStartMs) {
      continue;
    }

    sliced.push({
      text: cue.text,
      startMs: relStartMs,
      endMs: relEndMs,
    });
    prevEndMs = relEndMs;
  }

  return sliced;
}

function sliceWordCues(
  wordCues: readonly CaptionCue[],
  clipStartMs: number,
  clipEndMs: number,
  maxWordsPerCue: number,
): CaptionCue[] {
  const singleWords: CaptionCue[] = [];
  for (const cue of wordCues) {
    if (cue.endMs <= clipStartMs || cue.startMs >= clipEndMs) {
      continue;
    }
    const words = splitWords(cue.text);
    if (words.length === 0) {
      continue;
    }
    if (words.length === 1) {
      singleWords.push({ text: words[0]!, startMs: cue.startMs, endMs: cue.endMs });
    } else {
      singleWords.push(...distributeSpanByWeight(words, cue.startMs, cue.endMs));
    }
  }

  const normalized = sliceAndClampCues(singleWords, clipStartMs, clipEndMs);
  if (normalized.length === 0) {
    return [];
  }

  const grouped: CaptionCue[] = [];
  let groupStart = 0;

  for (let i = 0; i < normalized.length; i++) {
    const curr = normalized[i]!;
    const next = normalized[i + 1];
    const wordCount = i - groupStart + 1;
    const shouldBreak =
      next === undefined ||
      wordCount >= maxWordsPerCue ||
      SENTENCE_END_REGEX.test(curr.text) ||
      next.startMs - curr.endMs >= WORD_GAP_BREAK_MS;

    if (!shouldBreak) {
      continue;
    }

    const first = normalized[groupStart]!;
    grouped.push({
      text: normalized
        .slice(groupStart, i + 1)
        .map((word) => word.text)
        .join(" "),
      startMs: first.startMs,
      endMs: curr.endMs,
    });
    groupStart = i + 1;
  }

  return grouped;
}

function formatTimestamp(ms: number, decimalSeparator: "," | "."): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const minutes = Math.floor((clamped % 3_600_000) / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1_000);
  const millis = clamped % 1_000;

  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${decimalSeparator}${String(millis).padStart(3, "0")}`;
}

/**
 * Slices cues overlapping [clipStartMs, clipEndMs], caps each cue to at most maxWordsPerCue words
 * (default 3), shifts timestamps into clip-relative [0, clipDurationMs], and clamps start times
 * so emitted cues never overlap.
 */
export function sliceClipCues(
  cues: readonly CaptionCue[],
  clipStartMs: number,
  clipEndMs: number,
  options?: SubtitleFormatOptions,
): CaptionCue[] {
  const clipDurationMs = Math.max(0, clipEndMs - clipStartMs);
  if (clipDurationMs === 0) {
    return [];
  }

  if (options?.preserveCues) {
    return sliceAndClampCues(cues, clipStartMs, clipEndMs);
  }

  const maxWordsPerCue = resolveMaxWordsPerCue(options?.maxWordsPerCue);
  if (options?.wordCues && options.wordCues.length > 0) {
    return sliceWordCues(options.wordCues, clipStartMs, clipEndMs, maxWordsPerCue);
  }

  if (cues.length === 0) {
    return [];
  }

  const expanded: CaptionCue[] = [];
  for (const cue of cues) {
    if (cue.endMs <= clipStartMs || cue.startMs >= clipEndMs) {
      continue;
    }
    const words = splitWords(cue.text);
    if (words.length === 0) {
      continue;
    }
    if (words.length <= maxWordsPerCue) {
      expanded.push(cue);
      continue;
    }

    const chunks = splitCueToBalancedChunks(words, maxWordsPerCue);
    expanded.push(...distributeSpanByWeight(chunks, cue.startMs, cue.endMs));
  }

  return sliceAndClampCues(expanded, clipStartMs, clipEndMs);
}

/**
 * Slices cues overlapping [clipStartMs, clipEndMs], shifts timestamps to clip-relative [0, durationMs],
 * and formats as SRT.
 */
export function buildClipSrt(
  cues: readonly CaptionCue[],
  clipStartMs: number,
  clipEndMs: number,
  options?: SubtitleFormatOptions,
): string {
  const sliced = sliceClipCues(cues, clipStartMs, clipEndMs, options);
  const lines: string[] = [];

  for (let i = 0; i < sliced.length; i++) {
    const cue = sliced[i]!;
    lines.push(String(i + 1));
    lines.push(`${formatTimestamp(cue.startMs, ",")} --> ${formatTimestamp(cue.endMs, ",")}`);
    lines.push(cue.text);
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Slices cues overlapping [clipStartMs, clipEndMs], shifts timestamps to clip-relative [0, durationMs],
 * and formats as WebVTT for HTML5 <track kind="subtitles">.
 */
export function buildClipVtt(
  cues: readonly CaptionCue[],
  clipStartMs: number,
  clipEndMs: number,
  options?: SubtitleFormatOptions,
): string {
  const sliced = sliceClipCues(cues, clipStartMs, clipEndMs, options);
  if (sliced.length === 0) {
    return "WEBVTT\n\n";
  }

  const blocks = sliced.map(
    (cue) => `${formatTimestamp(cue.startMs, ".")} --> ${formatTimestamp(cue.endMs, ".")}\n${cue.text}`,
  );
  return `WEBVTT\n\n${blocks.join("\n\n")}\n`;
}
