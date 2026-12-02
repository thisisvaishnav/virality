import type { CaptionCue, CaptionTimeline } from "../../caption/types.ts";
import { NOOP_TELEMETRY_SCOPE } from "../../telemetry/collector.ts";
import type { TelemetryScope } from "../../telemetry/types.ts";
import type { ClipSegmenter } from "../ports.ts";
import { createClipId, type ClipOptions, type ClipProposal } from "../types.ts";

export interface CandidateClipSignals {
  readonly hookScore: number;
  readonly payoffScore: number;
  readonly densityScore: number;
  readonly boundaryScore: number;
  readonly durationScore: number;
  readonly introOutroPenalty: number;
}

export interface CandidateClipSpan {
  readonly startMs: number;
  readonly endMs: number;
  readonly score: number;
  readonly reason: string;
  readonly text: string;
  readonly cueStartIndex: number;
  readonly cueEndIndex: number;
  readonly signals: CandidateClipSignals;
}

export interface ViralHeuristicConfig {
  readonly pauseThresholdMs?: number;
  readonly maxMergedWords?: number;
}

interface RawSentenceUnit {
  readonly startMs: number;
  readonly endMs: number;
  readonly cueStartIndex: number;
  readonly cueEndIndex: number;
  readonly text: string;
  readonly wordCount: number;
  readonly endsWithPunctuation: boolean;
}

interface SentenceUnit extends RawSentenceUnit {
  readonly hasCleanPreGap: boolean;
  readonly hasCleanPostGap: boolean;
  readonly prevEndedSentence: boolean;
  readonly hookBase: number;
  readonly hasQuestionHook: boolean;
  readonly hasTopicShiftHook: boolean;
  readonly hasUnresolvedStart: boolean;
  readonly startsLowercase: boolean;
  readonly payoffBase: number;
  readonly hasDanglingEnd: boolean;
  readonly hasPayoffKeyword: boolean;
  readonly explicitMetricCount: number;
  readonly plainNumberCount: number;
  readonly fillerCount: number;
  readonly hasIntro: boolean;
  readonly hasOutro: boolean;
}

interface PrefixSums {
  readonly words: Int32Array;
  readonly explicitMetrics: Int32Array;
  readonly plainNumbers: Int32Array;
  readonly fillers: Int32Array;
  readonly intros: Int32Array;
  readonly outros: Int32Array;
}

interface MutableSignals {
  hookScore: number;
  payoffScore: number;
  densityScore: number;
  boundaryScore: number;
  durationScore: number;
  introOutroPenalty: number;
}

interface CompactScoredSpan {
  readonly startIdx: number;
  readonly endIdx: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly score: number;
}

const DEFAULT_PAUSE_THRESHOLD_MS = 350;
const DEFAULT_MAX_MERGED_WORDS = 35;
const CLEAN_GAP_MS = 250;
const MAX_CANDIDATE_IOU = 0.35;

const SENTENCE_END_REGEX = /[.!?]["')\]]*$/;
const STRONG_HOOK_WORD_REGEX =
  /\b(?:why|how|secret|never|stop|instead|actually|truth|mistake|nobody|biggest|doubled|triple|twice|faster|offline|without|free|zero)\b/gi;
const DIRECT_ADDRESS_REGEX = /\b(?:you|your)\b/i;
const TOPIC_SHIFT_REGEX =
  /\b(?:first|second|third|next|under the hood|here is|here's)\b|\bon the\b[^.!?]{1,40}\bside\b/i;
const UNRESOLVED_OPENER_REGEX =
  /^(?:it|this|that|they|these|those|which|because|and|but|so|also|for example)\b/i;
const INTRO_GREETING_REGEX =
  /\b(?:welcome back|episode\s+\d+|before we dive in|thank you all|thanks for watching|welcome to the)\b/i;

const PAYOFF_KEYWORD_REGEX =
  /\b(?:faster|zero|offline|automatically|seconds|free|result|results|instant|exact|proven|shipped|saved)\b/i;
const DANGLING_UNPUNCTUATED_REGEX =
  /\b(?:and|or|but|because|which|so|for example|including)[,:\-;\s]*$/i;
const DANGLING_PUNCTUATED_REGEX =
  /\b(?:and|or|but|because|which|for example|including)[.!?,"')\]]*$/i;
const OUTRO_CTA_REGEX =
  /\b(?:wraps up|see you in the next|subscribe|follow us|check the description|comments)\b/i;

const EXPLICIT_METRIC_REGEX =
  /\b\d+(?:\.\d+)?(?:[%xKkMm]|\s*(?:ms|sec|seconds|minutes|hours|fps|times|percent))(?!\w)|\$\d+(?:\.\d+)?[KkMm]?(?!\w)/gi;
const PLAIN_NUMBER_REGEX = /\b\d+(?:\.\d+)?(?!\w)/g;
const FILLER_NOISE_REGEX =
  /\b(?:um|uh|you know)\b|\[(?:music|applause|laughter|noise)\]/gi;

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function countWords(text: string): number {
  let count = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const isSpace = code <= 32 || code === 160;
    if (isSpace) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      count++;
    }
  }
  return count;
}

function countDistinctMatches(regex: RegExp, text: string): number {
  regex.lastIndex = 0;
  const seen = new Set<string>();
  let match = regex.exec(text);
  while (match !== null) {
    seen.add(match[0].toLowerCase());
    match = regex.exec(text);
  }
  return seen.size;
}

function countMatches(regex: RegExp, text: string): number {
  regex.lastIndex = 0;
  let count = 0;
  while (regex.exec(text) !== null) {
    count++;
  }
  return count;
}

function analyzeUnit(
  raw: RawSentenceUnit,
  index: number,
  all: readonly RawSentenceUnit[],
): SentenceUnit {
  const prev = index > 0 ? all[index - 1]! : undefined;
  const next = index + 1 < all.length ? all[index + 1]! : undefined;
  const prevGapMs = prev ? Math.max(0, raw.startMs - prev.endMs) : Math.max(0, raw.startMs);
  const nextGapMs = next ? Math.max(0, next.startMs - raw.endMs) : 500;
  const hasCleanPreGap = index === 0 || prevGapMs >= CLEAN_GAP_MS;
  const hasCleanPostGap = index === all.length - 1 || nextGapMs >= CLEAN_GAP_MS;
  const prevEndedSentence = prev ? prev.endsWithPunctuation : true;

  const trimmed = raw.text;
  const hasIntro = INTRO_GREETING_REGEX.test(trimmed);
  const hasOutro = OUTRO_CTA_REGEX.test(trimmed);
  const hasQuestionHook = trimmed.includes("?");
  const hasTopicShiftHook = TOPIC_SHIFT_REGEX.test(trimmed);
  const hasUnresolvedStart = UNRESOLVED_OPENER_REGEX.test(trimmed);
  const startsLowercase = /^[a-z]/.test(trimmed);

  const distinctHookWords = countDistinctMatches(STRONG_HOOK_WORD_REGEX, trimmed);
  let hookBase = 0;
  if (hasQuestionHook) hookBase += 0.35;
  if (distinctHookWords > 0) {
    hookBase += Math.min(0.42, 0.25 + (distinctHookWords - 1) * 0.1);
  }
  if (DIRECT_ADDRESS_REGEX.test(trimmed)) hookBase += 0.1;
  if (hasTopicShiftHook) hookBase += 0.25;
  if (hasCleanPreGap) hookBase += 0.1;

  const explicitMetricCount = countMatches(EXPLICIT_METRIC_REGEX, trimmed);
  if (explicitMetricCount > 0) hookBase += 0.12;
  if (hasUnresolvedStart) hookBase -= 0.5;
  if (startsLowercase) hookBase -= 0.4;
  if (hasIntro) hookBase -= 0.4;
  hookBase = clamp01(hookBase);

  const hasDanglingEnd = raw.endsWithPunctuation
    ? DANGLING_PUNCTUATED_REGEX.test(trimmed)
    : DANGLING_UNPUNCTUATED_REGEX.test(trimmed);
  const hasPayoffKeyword = PAYOFF_KEYWORD_REGEX.test(trimmed);

  let payoffBase = 0;
  if (raw.endsWithPunctuation) payoffBase += 0.3;
  if (hasCleanPostGap) payoffBase += 0.2;
  if (explicitMetricCount > 0) payoffBase += 0.25;
  if (hasPayoffKeyword) payoffBase += 0.25;
  if (hasDanglingEnd) payoffBase -= 0.5;
  if (hasOutro) payoffBase -= 0.4;
  payoffBase = clamp01(payoffBase);

  const totalNumbers = hasIntro ? 0 : countMatches(PLAIN_NUMBER_REGEX, trimmed);
  const plainNumberCount = Math.max(0, totalNumbers - explicitMetricCount);
  const fillerCount = countMatches(FILLER_NOISE_REGEX, trimmed);

  return {
    ...raw,
    hasCleanPreGap,
    hasCleanPostGap,
    prevEndedSentence,
    hookBase,
    hasQuestionHook,
    hasTopicShiftHook,
    hasUnresolvedStart,
    startsLowercase,
    payoffBase,
    hasDanglingEnd,
    hasPayoffKeyword,
    explicitMetricCount,
    plainNumberCount,
    fillerCount,
    hasIntro,
    hasOutro,
  };
}

function groupIntoSentenceUnits(
  cues: readonly CaptionCue[],
  pauseThresholdMs: number,
  maxMergedWords: number,
): SentenceUnit[] {
  if (cues.length === 0) return [];

  const rawUnits: RawSentenceUnit[] = [];
  let currentStart = 0;
  let currentEnd = 0;
  let cueStartIndex = -1;
  let cueEndIndex = -1;
  let parts: string[] = [];
  let currentWords = 0;

  const flush = (): void => {
    if (parts.length === 0 || cueStartIndex < 0) return;
    const text = parts.join(" ").replace(/\s+/g, " ").trim();
    if (text.length === 0) return;
    rawUnits.push({
      startMs: currentStart,
      endMs: currentEnd,
      cueStartIndex,
      cueEndIndex,
      text,
      wordCount: countWords(text),
      endsWithPunctuation: SENTENCE_END_REGEX.test(text),
    });
  };

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]!;
    const trimmed = cue.text.trim();
    if (trimmed.length === 0) continue;

    const cueWords = countWords(trimmed);
    if (cueStartIndex < 0) {
      currentStart = cue.startMs;
      currentEnd = cue.endMs;
      cueStartIndex = i;
      cueEndIndex = i;
      parts = [trimmed];
      currentWords = cueWords;
      continue;
    }

    const prevText = parts[parts.length - 1]!;
    const gapMs = cue.startMs - currentEnd;
    const prevEndedSentence = SENTENCE_END_REGEX.test(prevText);
    const exceedsMaxWords = currentWords > 0 && currentWords + cueWords > maxMergedWords;

    if (prevEndedSentence || gapMs >= pauseThresholdMs || exceedsMaxWords) {
      flush();
      currentStart = cue.startMs;
      currentEnd = cue.endMs;
      cueStartIndex = i;
      cueEndIndex = i;
      parts = [trimmed];
      currentWords = cueWords;
    } else {
      currentEnd = Math.max(currentEnd, cue.endMs);
      cueEndIndex = i;
      parts.push(trimmed);
      currentWords += cueWords;
    }
  }

  flush();

  const analyzed: SentenceUnit[] = new Array(rawUnits.length);
  for (let i = 0; i < rawUnits.length; i++) {
    analyzed[i] = analyzeUnit(rawUnits[i]!, i, rawUnits);
  }
  return analyzed;
}

function buildPrefixSums(units: readonly SentenceUnit[]): PrefixSums {
  const n = units.length;
  const words = new Int32Array(n + 1);
  const explicitMetrics = new Int32Array(n + 1);
  const plainNumbers = new Int32Array(n + 1);
  const fillers = new Int32Array(n + 1);
  const intros = new Int32Array(n + 1);
  const outros = new Int32Array(n + 1);

  for (let i = 0; i < n; i++) {
    const u = units[i]!;
    words[i + 1] = words[i]! + u.wordCount;
    explicitMetrics[i + 1] = explicitMetrics[i]! + u.explicitMetricCount;
    plainNumbers[i + 1] = plainNumbers[i]! + u.plainNumberCount;
    fillers[i + 1] = fillers[i]! + u.fillerCount;
    intros[i + 1] = intros[i]! + (u.hasIntro ? 1 : 0);
    outros[i + 1] = outros[i]! + (u.hasOutro ? 1 : 0);
  }

  return { words, explicitMetrics, plainNumbers, fillers, intros, outros };
}

function evaluateSpan(
  units: readonly SentenceUnit[],
  prefix: PrefixSums,
  startIdx: number,
  endIdx: number,
  targetDurationMs: number,
  halfDurationRange: number,
  out: MutableSignals,
): number {
  const startUnit = units[startIdx]!;
  const endUnit = units[endIdx]!;
  const durationMs = endUnit.endMs - startUnit.startMs;

  const totalWords = prefix.words[endIdx + 1]! - prefix.words[startIdx]!;
  const spanExplicitMetrics = prefix.explicitMetrics[endIdx + 1]! - prefix.explicitMetrics[startIdx]!;
  const spanPlainNumbers = prefix.plainNumbers[endIdx + 1]! - prefix.plainNumbers[startIdx]!;
  const spanFillers = prefix.fillers[endIdx + 1]! - prefix.fillers[startIdx]!;

  const hookScore = startUnit.hookBase;

  let payoffScore = endUnit.payoffBase;
  if (endUnit.explicitMetricCount === 0 && spanExplicitMetrics > 0) {
    payoffScore = payoffScore + 0.1 > 1 ? 1 : payoffScore + 0.1;
  }

  const wordsPerSec = totalWords / Math.max(durationMs / 1000, 0.001);
  let rateScore: number;
  if (wordsPerSec >= 2.0 && wordsPerSec <= 3.8) {
    rateScore = 0.45;
  } else if (wordsPerSec < 2.0) {
    rateScore = Math.max(0.05, 0.45 * (wordsPerSec / 2.0));
  } else {
    rateScore = Math.max(0.1, 0.45 - (wordsPerSec - 3.8) * 0.12);
  }
  const metricBoost = Math.min(0.5, spanExplicitMetrics * 0.22 + spanPlainNumbers * 0.08);
  const fillerPenalty = Math.min(0.45, spanFillers * 0.12);
  const densityScore = clamp01(rateScore + metricBoost - fillerPenalty);

  let boundaryScore = 0;
  if (startUnit.prevEndedSentence) boundaryScore += 0.35;
  if (startUnit.hasCleanPreGap) boundaryScore += 0.2;
  if (startUnit.startsLowercase) boundaryScore -= 0.2;
  if (startUnit.hasUnresolvedStart) boundaryScore -= 0.35;
  if (endUnit.endsWithPunctuation) boundaryScore += 0.3;
  if (endUnit.hasCleanPostGap) boundaryScore += 0.15;
  if (endUnit.hasDanglingEnd) boundaryScore -= 0.35;
  boundaryScore = clamp01(boundaryScore);

  const durationDiff = Math.abs(durationMs - targetDurationMs);
  const durationScore = clamp01(Math.max(0.15, 1 - 0.85 * (durationDiff / halfDurationRange)));

  let penalty = 0;
  if (startUnit.hasIntro) penalty += 0.6;
  if (prefix.intros[endIdx + 1]! - prefix.intros[startIdx + 1]! > 0) penalty += 0.35;
  if (endUnit.hasOutro) penalty += 0.6;
  if (prefix.outros[endIdx]! - prefix.outros[startIdx]! > 0) penalty += 0.35;
  const introOutroPenalty = clamp01(penalty);

  out.hookScore = hookScore;
  out.payoffScore = payoffScore;
  out.densityScore = densityScore;
  out.boundaryScore = boundaryScore;
  out.durationScore = durationScore;
  out.introOutroPenalty = introOutroPenalty;

  const raw =
    0.3 * hookScore +
    0.22 * payoffScore +
    0.18 * densityScore +
    0.2 * boundaryScore +
    0.1 * durationScore -
    0.55 * introOutroPenalty;
  return round4(clamp01(raw));
}

function buildReason(
  signals: CandidateClipSignals,
  startUnit: SentenceUnit,
  endUnit: SentenceUnit,
  hasMetrics: boolean,
): string {
  const parts: string[] = [];

  if (signals.hookScore >= 0.55) {
    parts.push(
      startUnit.hasQuestionHook
        ? "Strong question hook"
        : startUnit.hasTopicShiftHook
          ? "Strong topic-shift hook"
          : "Strong hook",
    );
  } else if (startUnit.hasUnresolvedStart) {
    parts.push("Weak unresolved opener");
  }

  if (hasMetrics) {
    parts.push("concrete stats");
  } else if (signals.densityScore >= 0.65) {
    parts.push("high pacing density");
  }

  if (signals.payoffScore >= 0.55) {
    parts.push(endUnit.hasPayoffKeyword ? "clean payoff" : "clean sentence payoff");
  } else if (signals.boundaryScore >= 0.7) {
    parts.push("clean boundaries");
  }

  if (parts.length === 0) {
    parts.push("Balanced speech span");
  }

  let reason = parts.join(" + ");
  if (signals.introOutroPenalty > 0) {
    reason += " (intro/outro penalty)";
  }
  return reason;
}

function computeIoU(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  const intersection = Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
  if (intersection === 0) return 0;
  const union = Math.max(aEnd, bEnd) - Math.min(aStart, bStart);
  return union > 0 ? intersection / union : 0;
}

function computeTargetDurationWindow(opts: ClipOptions): {
  readonly targetDurationMs: number;
  readonly halfDurationRange: number;
} {
  const targetDurationMs = Math.min(
    opts.maxDurationMs,
    Math.max(opts.minDurationMs, Math.round((opts.minDurationMs + opts.maxDurationMs) * 0.45)),
  );
  const halfDurationRange = Math.max(
    opts.maxDurationMs - targetDurationMs,
    targetDurationMs - opts.minDurationMs,
    1,
  );
  return { targetDurationMs, halfDurationRange };
}

function buildFullSpanText(units: readonly SentenceUnit[], startIdx: number, endIdx: number): string {
  const parts: string[] = [];
  for (let k = startIdx; k <= endIdx; k++) {
    parts.push(units[k]!.text);
  }
  return parts.join(" ");
}

const SCORE_BUCKETS = 100;

function selectTopNonOverlapping(
  scored: readonly CompactScoredSpan[],
  limit: number,
  mode: "strict" | "iou",
  strictSeedLimit = 0,
): CompactScoredSpan[] {
  const buckets: CompactScoredSpan[][] = Array.from({ length: SCORE_BUCKETS }, () => []);
  for (let i = 0; i < scored.length; i++) {
    const span = scored[i]!;
    const bucketIdx = Math.min(SCORE_BUCKETS - 1, Math.max(0, Math.floor(span.score * SCORE_BUCKETS)));
    buckets[bucketIdx]!.push(span);
  }

  for (const bucket of buckets) {
    if (bucket.length > 1) {
      bucket.sort((x, y) => y.score - x.score || x.startMs - y.startMs || x.endMs - y.endMs);
    }
  }

  const chosen: CompactScoredSpan[] = [];
  const chosenKeys = new Set<string>();
  const addPass = (strictOnly: boolean, passLimit: number): void => {
    for (let b = SCORE_BUCKETS - 1; b >= 0 && chosen.length < passLimit; b--) {
      const bucket = buckets[b]!;
      for (let i = 0; i < bucket.length && chosen.length < passLimit; i++) {
        const cand = bucket[i]!;
        const key = `${cand.startIdx}:${cand.endIdx}`;
        if (chosenKeys.has(key)) continue;
        const conflict = strictOnly
          ? chosen.some((c) => cand.startMs < c.endMs && cand.endMs > c.startMs)
          : chosen.some(
              (c) => computeIoU(cand.startMs, cand.endMs, c.startMs, c.endMs) > MAX_CANDIDATE_IOU,
            );
        if (!conflict) {
          chosen.push(cand);
          chosenKeys.add(key);
        }
      }
    }
  };

  if (mode === "strict") {
    addPass(true, limit);
    return chosen;
  }

  // Ensure every top non-overlapping region reaches Stage 2 before adding IoU variants.
  if (strictSeedLimit > 0) {
    addPass(true, Math.min(limit, strictSeedLimit));
  }
  addPass(false, limit);
  return chosen;
}

export class ViralHeuristicSegmenter implements ClipSegmenter {
  private readonly pauseThresholdMs: number;
  private readonly maxMergedWords: number;

  constructor(config: ViralHeuristicConfig = {}) {
    this.pauseThresholdMs = config.pauseThresholdMs ?? DEFAULT_PAUSE_THRESHOLD_MS;
    this.maxMergedWords = config.maxMergedWords ?? DEFAULT_MAX_MERGED_WORDS;
  }

  proposeCandidates(
    timeline: CaptionTimeline,
    opts: ClipOptions,
    maxCandidates = Math.max(opts.maxClips * 3, 10),
    telemetry?: TelemetryScope,
  ): CandidateClipSpan[] {
    return this.selectCandidates(timeline, opts, maxCandidates, "iou", telemetry);
  }

  async propose(
    timeline: CaptionTimeline,
    opts: ClipOptions,
    telemetry?: TelemetryScope,
  ): Promise<ClipProposal[]> {
    const selected = this.selectCandidates(timeline, opts, opts.maxClips, "strict", telemetry);
    selected.sort((a, b) => a.startMs - b.startMs);

    return selected.map((item, idx) => ({
      id: createClipId(timeline.videoId, idx),
      startMs: item.startMs,
      endMs: item.endMs,
      score: item.score,
      reason: item.reason,
    }));
  }

  private selectCandidates(
    timeline: CaptionTimeline,
    opts: ClipOptions,
    limit: number,
    mode: "strict" | "iou",
    telemetry?: TelemetryScope,
  ): CandidateClipSpan[] {
    if (
      timeline.cues.length === 0 ||
      limit <= 0 ||
      opts.maxDurationMs < opts.minDurationMs
    ) {
      return [];
    }

    const scope = telemetry ?? NOOP_TELEMETRY_SCOPE;
    const units = scope.measureSync(
      "clip.segment",
      "segment.groupUnits",
      () => groupIntoSentenceUnits(timeline.cues, this.pauseThresholdMs, this.maxMergedWords),
      { cueCount: timeline.cues.length },
    );
    if (units.length === 0) return [];

    const prefix = buildPrefixSums(units);
    const { targetDurationMs, halfDurationRange } = computeTargetDurationWindow(opts);

    const scored = scope.measureSync(
      "clip.segment",
      "segment.scoreCandidates",
      () => this.scoreAllCandidates(units, prefix, opts, targetDurationMs, halfDurationRange),
      { unitCount: units.length },
    );

    return scope.measureSync(
      "clip.segment",
      "segment.selectNonOverlapping",
      () =>
        selectTopNonOverlapping(
          scored,
          limit,
          mode,
          mode === "iou" ? Math.min(limit, opts.maxClips) : 0,
        ).map((cand) =>
          this.hydrateCandidate(units, prefix, cand, targetDurationMs, halfDurationRange),
        ),
      {
        candidateCount: scored.length,
        ...(mode === "iou" ? { maxCandidates: limit } : { maxClips: limit }),
        mode,
      },
    );
  }

  private scoreAllCandidates(
    units: readonly SentenceUnit[],
    prefix: PrefixSums,
    opts: ClipOptions,
    targetDurationMs: number,
    halfDurationRange: number,
  ): CompactScoredSpan[] {
    const spans: CompactScoredSpan[] = [];
    const n = units.length;
    const scratch: MutableSignals = {
      hookScore: 0,
      payoffScore: 0,
      densityScore: 0,
      boundaryScore: 0,
      durationScore: 0,
      introOutroPenalty: 0,
    };

    for (let i = 0; i < n; i++) {
      const startUnit = units[i]!;
      const startMs = startUnit.startMs;

      for (let j = i; j < n; j++) {
        const endUnit = units[j]!;
        const endMs = endUnit.endMs;
        const durationMs = endMs - startMs;

        if (durationMs < opts.minDurationMs) continue;
        if (durationMs > opts.maxDurationMs) break;

        const score = evaluateSpan(
          units,
          prefix,
          i,
          j,
          targetDurationMs,
          halfDurationRange,
          scratch,
        );
        spans.push({
          startIdx: i,
          endIdx: j,
          startMs,
          endMs,
          score,
        });
      }
    }

    return spans;
  }

  private hydrateCandidate(
    units: readonly SentenceUnit[],
    prefix: PrefixSums,
    span: CompactScoredSpan,
    targetDurationMs: number,
    halfDurationRange: number,
  ): CandidateClipSpan {
    const startUnit = units[span.startIdx]!;
    const endUnit = units[span.endIdx]!;
    const rawSignals: MutableSignals = {
      hookScore: 0,
      payoffScore: 0,
      densityScore: 0,
      boundaryScore: 0,
      durationScore: 0,
      introOutroPenalty: 0,
    };
    const score = evaluateSpan(
      units,
      prefix,
      span.startIdx,
      span.endIdx,
      targetDurationMs,
      halfDurationRange,
      rawSignals,
    );
    const signals: CandidateClipSignals = {
      hookScore: round4(rawSignals.hookScore),
      payoffScore: round4(rawSignals.payoffScore),
      densityScore: round4(rawSignals.densityScore),
      boundaryScore: round4(rawSignals.boundaryScore),
      durationScore: round4(rawSignals.durationScore),
      introOutroPenalty: round4(rawSignals.introOutroPenalty),
    };
    const hasMetrics =
      prefix.explicitMetrics[span.endIdx + 1]! - prefix.explicitMetrics[span.startIdx]! > 0;

    return {
      startMs: span.startMs,
      endMs: span.endMs,
      score,
      reason: buildReason(signals, startUnit, endUnit, hasMetrics),
      text: buildFullSpanText(units, span.startIdx, span.endIdx),
      cueStartIndex: startUnit.cueStartIndex,
      cueEndIndex: endUnit.cueEndIndex,
      signals,
    };
  }
}
