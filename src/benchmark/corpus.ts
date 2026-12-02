import type { CaptionCue, CaptionTimeline } from "../caption/types.ts";
import { parseVideoId } from "../caption/video-id.ts";
import type { ClipOptions, ClipProposal } from "../clip/types.ts";

export interface LabeledTranscriptSpan {
  readonly startMs: number;
  readonly endMs: number;
  readonly label: string;
}

export interface BenchmarkCorpusCase {
  readonly name: string;
  readonly timeline: CaptionTimeline;
  readonly goldViralSpans: readonly LabeledTranscriptSpan[];
  readonly trapSpans: readonly LabeledTranscriptSpan[];
  readonly options: ClipOptions;
}

export interface ProposalAccuracyMetrics {
  readonly clipCount: number;
  readonly cleanBoundaryRate: number;
  readonly introOutroFreeRate: number;
  readonly viralHitRate: number;
}

const CORPUS_VIDEO_ID = parseVideoId("https://www.youtube.com/watch?v=3FGRgi9QxwY");
const SCALE_VIDEO_ID = parseVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ");

const SENTENCE_END_REGEX = /[.!?]["')\]]*$/;
const UNRESOLVED_START_REGEX =
  /^(?:it|this|that|they|these|those|which|because|and|but|or|so|also|until|for example)\b/i;
const DANGLING_END_REGEX =
  /\b(?:and|or|but|because|which|so|for example|including)[.!?,"')\]]*$/i;

const VIRAL_GOLD_IOU_THRESHOLD = 0.45;
const TRAP_OVERLAP_RATIO_THRESHOLD = 0.1;
const BOUNDARY_ALIGNMENT_TOLERANCE_MS = 50;
const CLEAN_PRE_GAP_MS = 250;

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function computeSpanIoU(
  aStartMs: number,
  aEndMs: number,
  bStartMs: number,
  bEndMs: number,
): number {
  const intersection = Math.max(0, Math.min(aEndMs, bEndMs) - Math.max(aStartMs, bStartMs));
  if (intersection === 0) return 0;
  const union = Math.max(aEndMs, bEndMs) - Math.min(aStartMs, bStartMs);
  return union > 0 ? intersection / union : 0;
}

function hasCleanBoundaries(
  cues: readonly CaptionCue[],
  proposal: ClipProposal,
): boolean {
  let firstIdx = -1;
  let lastIdx = -1;

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]!;
    if (cue.endMs > proposal.startMs && cue.startMs < proposal.endMs) {
      if (firstIdx < 0) firstIdx = i;
      lastIdx = i;
    }
  }

  if (firstIdx < 0 || lastIdx < 0) {
    return false;
  }

  const firstCue = cues[firstIdx]!;
  const lastCue = cues[lastIdx]!;
  const prevCue = firstIdx > 0 ? cues[firstIdx - 1] : undefined;

  const firstText = firstCue.text.trim();
  const lastText = lastCue.text.trim();
  if (firstText.length === 0 || lastText.length === 0) {
    return false;
  }

  const alignedStart = Math.abs(proposal.startMs - firstCue.startMs) <= BOUNDARY_ALIGNMENT_TOLERANCE_MS;
  const alignedEnd = Math.abs(proposal.endMs - lastCue.endMs) <= BOUNDARY_ALIGNMENT_TOLERANCE_MS;
  if (!alignedStart || !alignedEnd) {
    return false;
  }

  const preGapMs = prevCue ? Math.max(0, firstCue.startMs - prevCue.endMs) : CLEAN_PRE_GAP_MS;
  const prevEndedSentence = prevCue ? SENTENCE_END_REGEX.test(prevCue.text.trim()) : true;
  const startIsClean =
    (prevEndedSentence || preGapMs >= CLEAN_PRE_GAP_MS) &&
    !/^[a-z]/.test(firstText) &&
    !UNRESOLVED_START_REGEX.test(firstText);

  const endIsClean =
    SENTENCE_END_REGEX.test(lastText) && !DANGLING_END_REGEX.test(lastText);

  return startIsClean && endIsClean;
}

function overlapsTrapSpan(
  proposal: ClipProposal,
  trapSpans: readonly LabeledTranscriptSpan[],
): boolean {
  const proposalDuration = Math.max(1, proposal.endMs - proposal.startMs);
  for (const trap of trapSpans) {
    const overlapMs = Math.max(
      0,
      Math.min(proposal.endMs, trap.endMs) - Math.max(proposal.startMs, trap.startMs),
    );
    if (overlapMs === 0) continue;
    const trapDuration = Math.max(1, trap.endMs - trap.startMs);
    const minSpanDuration = Math.min(proposalDuration, trapDuration);
    if (overlapMs / minSpanDuration >= TRAP_OVERLAP_RATIO_THRESHOLD) {
      return true;
    }
  }
  return false;
}

function matchesGoldSpan(
  proposal: ClipProposal,
  goldSpans: readonly LabeledTranscriptSpan[],
): boolean {
  for (const gold of goldSpans) {
    if (
      computeSpanIoU(proposal.startMs, proposal.endMs, gold.startMs, gold.endMs) >=
      VIRAL_GOLD_IOU_THRESHOLD
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluates observable segmentation quality from proposed clips against a labeled timeline.
 */
export function evaluateProposals(
  timeline: CaptionTimeline,
  proposals: readonly ClipProposal[],
  goldSpans: readonly LabeledTranscriptSpan[],
  trapSpans: readonly LabeledTranscriptSpan[],
): ProposalAccuracyMetrics {
  if (proposals.length === 0) {
    return {
      clipCount: 0,
      cleanBoundaryRate: 0,
      introOutroFreeRate: 0,
      viralHitRate: 0,
    };
  }

  let cleanCount = 0;
  let trapFreeCount = 0;
  let viralHitCount = 0;

  for (const proposal of proposals) {
    if (hasCleanBoundaries(timeline.cues, proposal)) {
      cleanCount += 1;
    }
    if (!overlapsTrapSpan(proposal, trapSpans)) {
      trapFreeCount += 1;
    }
    if (matchesGoldSpan(proposal, goldSpans)) {
      viralHitCount += 1;
    }
  }

  const total = proposals.length;
  return {
    clipCount: total,
    cleanBoundaryRate: round4(cleanCount / total),
    introOutroFreeRate: round4(trapFreeCount / total),
    viralHitRate: round4(viralHitCount / total),
  };
}

const DEFAULT_CORPUS_CUES: readonly CaptionCue[] = [
  // Intro greeting trap (0..38800ms, ~38.8s fluent intro right near duration midpoint)
  {
    text: "Welcome back to episode 14 of the systems engineering breakdown with your hosts.",
    startMs: 0,
    endMs: 9200,
  },
  {
    text: "Before we dive in, thank you all for joining us on the live stream from every time zone today.",
    startMs: 9300,
    endMs: 19100,
  },
  {
    text: "Thanks for watching last week's deep dive into storage engines, consensus logs, and replication.",
    startMs: 19200,
    endMs: 29000,
  },
  {
    text: "Welcome to the show everyone, grab a coffee while we share a quick housekeeping update first.",
    startMs: 29100,
    endMs: 38800,
  },

  // Mid-sentence unresolved pronoun + dangling fragment trap (39400..77600ms, ~38.2s)
  {
    text: "and they kept restarting every background worker whenever the queue backed up",
    startMs: 39400,
    endMs: 48600,
  },
  {
    text: "Because it never flushed pending frames before closing the socket connection.",
    startMs: 48700,
    endMs: 58100,
  },
  {
    text: "which meant nearly half the batch jobs stalled during peak traffic",
    startMs: 58200,
    endMs: 67900,
  },
  {
    text: "until the allocator ran out of memory completely for example",
    startMs: 68000,
    endMs: 77600,
  },

  // Gold viral span 1: Question hook + stats + complete payoff (78300..107100ms, ~28.8s)
  {
    text: "Why do 90% of AI video clippers cut speakers off mid-sentence?",
    startMs: 78300,
    endMs: 84200,
  },
  {
    text: "Most tools slice blindly every 30 seconds or guess cut points from raw audio volume alone.",
    startMs: 84350,
    endMs: 92100,
  },
  {
    text: "Instead, parsing YouTube word-level timedtext first finds exact sentence boundaries in 300ms with zero video download.",
    startMs: 92250,
    endMs: 100400,
  },
  {
    text: "That single change cut broken boundaries by 82% and saved $3,400 a month completely offline.",
    startMs: 100550,
    endMs: 107100,
  },

  // Short transitional bridge (107800..121800ms)
  {
    text: "That brings us to the second bottleneck where media downloading dominates pipeline latency.",
    startMs: 107800,
    endMs: 114800,
  },
  {
    text: "Let's look at what actually runs inside the encoder worker when clips are exported.",
    startMs: 114950,
    endMs: 121800,
  },

  // Gold viral span 2: Topic-shift hook + portrait parallelism nugget (122500..150900ms, ~28.4s)
  {
    text: "Here is the biggest mistake teams make when building 9:16 portrait video pipelines.",
    startMs: 122500,
    endMs: 128800,
  },
  {
    text: "They fetch an entire 4K stream first and encode every vertical clip sequentially on one core.",
    startMs: 128950,
    endMs: 136200,
  },
  {
    text: "Under the hood, capping downloads at 720p H.264 and running 3 ffmpeg portrait workers in parallel runs 2.6x faster.",
    startMs: 136350,
    endMs: 144100,
  },
  {
    text: "Your pipeline skips videos without captions in milliseconds and exports 9:16 clips in seconds.",
    startMs: 144250,
    endMs: 150900,
  },

  // Gold viral span 3: Story hook + prefix-sum speedup payoff (151600..179600ms, ~28.0s)
  {
    text: "Stop trusting fixed silence thresholds when guests speak rapidly without pausing.",
    startMs: 151600,
    endMs: 157900,
  },
  {
    text: "Last month our caption scorer spiked to 18 seconds because nested regex scans re-walked the whole transcript.",
    startMs: 158050,
    endMs: 165600,
  },
  {
    text: "Switching to prefix sums over sentence units dropped 1,500-cue scoring from 400ms to 4ms automatically.",
    startMs: 165750,
    endMs: 173100,
  },
  {
    text: "Every edit stays instant and proven without touching an external GPU cluster.",
    startMs: 173250,
    endMs: 179600,
  },

  // Outro CTA trap (180300..219100ms, ~38.8s)
  {
    text: "That wraps up today's architecture breakdown from start to finish with all benchmark numbers.",
    startMs: 180300,
    endMs: 189800,
  },
  {
    text: "Subscribe and follow us for next week's episode on distributed telemetry and profiling.",
    startMs: 189900,
    endMs: 199600,
  },
  {
    text: "Check the description for the benchmark scripts and leave your detailed questions in the comments.",
    startMs: 199700,
    endMs: 209400,
  },
  {
    text: "Thanks for watching everyone, and see you in the next episode right here next Tuesday.",
    startMs: 209500,
    endMs: 219100,
  },
];

export const DEFAULT_VIRAL_CORPUS: BenchmarkCorpusCase = {
  name: "youtube-systems-podcast-v1",
  timeline: {
    videoId: CORPUS_VIDEO_ID,
    language: "en",
    isAutoGenerated: false,
    cues: DEFAULT_CORPUS_CUES,
  },
  goldViralSpans: [
    { startMs: 78300, endMs: 107100, label: "hook-stat-timedtext-nugget" },
    { startMs: 122500, endMs: 150900, label: "topic-shift-portrait-parallel-nugget" },
    { startMs: 151600, endMs: 179600, label: "story-prefix-sums-payoff" },
  ],
  trapSpans: [
    { startMs: 0, endMs: 38800, label: "intro-greeting-trap" },
    { startMs: 180300, endMs: 219100, label: "outro-cta-trap" },
  ],
  options: {
    minDurationMs: 20_000,
    maxDurationMs: 60_000,
    maxClips: 3,
    language: "en",
  },
};

const SCALE_CUE_PATTERNS: readonly string[] = [
  "Why does synchronous I/O stall multi-tenant workers under bursty load?",
  "Most services serialize parsing and network calls on one event loop",
  "Instead, streaming word boundaries cut tail latency by 64% offline.",
  "Because they never bounded candidate search per sentence window",
  "Here is how prefix sums keep 1,500-cue scoring under 5ms automatically.",
  "Every clip ships with exact millisecond timestamps and zero wasted copies.",
];

/**
 * Generates a realistic multi-cue CaptionTimeline for throughput scaling benchmarks.
 */
export function buildScaleTimeline(cueCount: number): CaptionTimeline {
  const safeCount = Math.max(0, Math.floor(cueCount));
  const cues: CaptionCue[] = [];
  let cursorMs = 0;

  for (let i = 0; i < safeCount; i++) {
    const text = SCALE_CUE_PATTERNS[i % SCALE_CUE_PATTERNS.length]!;
    const endsSentence = /[.!?]$/.test(text);
    const durationMs = 1150 + ((i % 4) * 150);
    cues.push({
      text,
      startMs: cursorMs,
      endMs: cursorMs + durationMs,
    });
    cursorMs += durationMs + (endsSentence ? 420 : 90);
  }

  return {
    videoId: SCALE_VIDEO_ID,
    language: "en",
    isAutoGenerated: true,
    cues,
  };
}
