import type { CaptionTimeline } from "../../caption/types.ts";
import { NOOP_TELEMETRY_SCOPE } from "../../telemetry/collector.ts";
import type { TelemetryScope } from "../../telemetry/types.ts";
import type { ClipSegmenter } from "../ports.ts";
import { createClipId, type ClipOptions, type ClipProposal } from "../types.ts";
import { isRecord, type LlmClient } from "./llm-semantic.ts";
import { type CandidateClipSpan, ViralHeuristicSegmenter } from "./viral-heuristic.ts";

interface RerankedPick {
  readonly startMs: number;
  readonly endMs: number;
  readonly score: number;
  readonly reason: string;
}

const MAX_SNIPPET_CHARS = 900;

function formatCandidateDigest(candidates: readonly CandidateClipSpan[]): string {
  return candidates
    .map((candidate, idx) => {
      const durationSec = Math.round((candidate.endMs - candidate.startMs) / 1000);
      const snippet =
        candidate.text.length > MAX_SNIPPET_CHARS
          ? `${candidate.text.slice(0, MAX_SNIPPET_CHARS - 3)}...`
          : candidate.text;
      return `[C${idx} | ${durationSec}s | heur=${candidate.score.toFixed(2)}] ${snippet}`;
    })
    .join("\n\n");
}

function parseHybridPicks(
  raw: unknown,
  candidates: readonly CandidateClipSpan[],
): RerankedPick[] {
  if (!isRecord(raw) || !Array.isArray(raw["picks"])) {
    return [];
  }

  const parsed: Array<RerankedPick & { readonly rank: number }> = [];
  const rawPicks = raw["picks"];

  for (let rank = 0; rank < rawPicks.length; rank++) {
    const item = rawPicks[rank];
    if (!isRecord(item)) continue;

    const candidateIndex = item["candidate"];
    if (
      typeof candidateIndex !== "number" ||
      !Number.isInteger(candidateIndex) ||
      candidateIndex < 0 ||
      candidateIndex >= candidates.length
    ) {
      continue;
    }

    const span = candidates[candidateIndex]!;
    const rawScore = item["score"];
    const score =
      typeof rawScore === "number" && Number.isFinite(rawScore)
        ? Math.round(Math.min(1, Math.max(0, rawScore)) * 10_000) / 10_000
        : span.score;

    const rawReason = item["reason"];
    const reason =
      typeof rawReason === "string" && rawReason.trim().length > 0
        ? rawReason.trim()
        : span.reason;

    parsed.push({
      startMs: span.startMs,
      endMs: span.endMs,
      score,
      reason,
      rank,
    });
  }

  parsed.sort((a, b) => b.score - a.score || a.rank - b.rank);
  return parsed;
}

function selectStrictNonOverlapping(
  items: readonly RerankedPick[],
  maxClips: number,
): RerankedPick[] {
  const selected: RerankedPick[] = [];
  for (const candidate of items) {
    if (selected.length >= maxClips) break;
    const overlaps = selected.some(
      (chosen) => chosen.startMs < candidate.endMs && chosen.endMs > candidate.startMs,
    );
    if (!overlaps) {
      selected.push(candidate);
    }
  }
  selected.sort((a, b) => a.startMs - b.startMs);
  return selected;
}

function toClipProposals(
  timeline: CaptionTimeline,
  picks: readonly RerankedPick[],
): ClipProposal[] {
  return picks.map((pick, idx) => ({
    id: createClipId(timeline.videoId, idx),
    startMs: pick.startMs,
    endMs: pick.endMs,
    score: pick.score,
    reason: pick.reason,
  }));
}

export class HybridViralSegmenter implements ClipSegmenter {
  private readonly client: LlmClient;
  private readonly heuristic: ViralHeuristicSegmenter;
  private readonly fallback?: ClipSegmenter;

  constructor(
    client: LlmClient,
    heuristic: ViralHeuristicSegmenter = new ViralHeuristicSegmenter(),
    fallback?: ClipSegmenter,
  ) {
    this.client = client;
    this.heuristic = heuristic;
    if (fallback !== undefined) {
      this.fallback = fallback;
    }
  }

  async propose(
    timeline: CaptionTimeline,
    opts: ClipOptions,
    telemetry?: TelemetryScope,
  ): Promise<ClipProposal[]> {
    if (timeline.cues.length === 0 || opts.maxClips <= 0) {
      return [];
    }

    const maxCandidates = Math.max(opts.maxClips * 3, 10);
    const candidates = this.heuristic.proposeCandidates(
      timeline,
      opts,
      maxCandidates,
      telemetry,
    );

    if (candidates.length === 0) {
      if (this.fallback !== undefined && this.fallback !== this.heuristic) {
        return this.fallback.propose(timeline, opts, telemetry);
      }
      return [];
    }

    if (candidates.length <= 1) {
      return toClipProposals(timeline, selectStrictNonOverlapping(candidates, opts.maxClips));
    }

    const systemPrompt = [
      "You are a viral short-form video editor reranking pre-screened transcript clip candidates.",
      "Pick candidates with the strongest viral potential: compelling opening hook, standalone clarity without prior context, curiosity or novelty, and a complete payoff.",
      `Select up to ${opts.maxClips} non-overlapping candidates from C0..C${candidates.length - 1}.`,
      "Return ONLY JSON matching:",
      '{"picks":[{"candidate":number,"score":number,"reason":string}]}',
    ].join(" ");

    const userPrompt = `Pre-screened clip candidates:\n\n${formatCandidateDigest(candidates)}`;
    const scope = telemetry ?? NOOP_TELEMETRY_SCOPE;

    let raw: unknown;
    try {
      raw = await scope.measure(
        "clip.segment",
        "segment.hybridLlmRerank",
        () => this.client.completeJson(systemPrompt, userPrompt),
        {
          provider: this.client.name,
          candidateCount: candidates.length,
          maxClips: opts.maxClips,
        },
      );
    } catch {
      return this.fallbackProposals(timeline, opts, candidates, telemetry);
    }

    const llmPicks = parseHybridPicks(raw, candidates);
    if (llmPicks.length === 0) {
      return this.fallbackProposals(timeline, opts, candidates, telemetry);
    }

    const validPicks = selectStrictNonOverlapping(
      [...llmPicks, ...candidates],
      opts.maxClips,
    );

    return toClipProposals(timeline, validPicks);
  }

  private async fallbackProposals(
    timeline: CaptionTimeline,
    opts: ClipOptions,
    candidates: readonly CandidateClipSpan[],
    telemetry?: TelemetryScope,
  ): Promise<ClipProposal[]> {
    if (this.fallback !== undefined && this.fallback !== this.heuristic) {
      return this.fallback.propose(timeline, opts, telemetry);
    }
    return toClipProposals(timeline, selectStrictNonOverlapping(candidates, opts.maxClips));
  }
}
