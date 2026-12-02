import type { CaptionTimeline } from "../../caption/types.ts";
import { NOOP_TELEMETRY_SCOPE } from "../../telemetry/collector.ts";
import type { TelemetryScope } from "../../telemetry/types.ts";
import type { ClipSegmenter } from "../ports.ts";
import { createClipId, type ClipOptions, type ClipProposal } from "../types.ts";

export interface LlmClient {
  readonly name: string;
  completeJson(systemPrompt: string, userPrompt: string): Promise<unknown>;
}

export class LlmSegmentationError extends Error {
  readonly code = "LlmSegmentationError" as const;
  constructor(message: string) {
    super(message);
    this.name = "LlmSegmentationError";
  }
}

export interface OpenAiCompatibleConfig {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export class OpenAiCompatibleLlmClient implements LlmClient {
  readonly name = "openai-compatible";
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(config: OpenAiCompatibleConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = (config.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    this.model = config.model ?? "gpt-4o-mini";
    this.timeoutMs = config.timeoutMs ?? 20_000;
  }

  async completeJson(systemPrompt: string, userPrompt: string): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      throw new LlmSegmentationError(`LLM HTTP ${res.status}`);
    }

    const payload: unknown = await res.json();
    if (!isRecord(payload) || !Array.isArray(payload["choices"])) {
      throw new LlmSegmentationError("Invalid chat completions response shape");
    }

    const first = payload["choices"][0];
    if (!isRecord(first) || !isRecord(first["message"]) || typeof first["message"]["content"] !== "string") {
      throw new LlmSegmentationError("Missing message.content in LLM response");
    }

    try {
      return JSON.parse(first["message"]["content"]) as unknown;
    } catch {
      throw new LlmSegmentationError("LLM content was not valid JSON");
    }
  }
}

interface ValidatedLlmSpan {
  readonly startCueIndex: number;
  readonly endCueIndex: number;
  readonly score: number;
  readonly reason: string;
}

function parseLlmSpans(raw: unknown, cueCount: number): ValidatedLlmSpan[] {
  if (!isRecord(raw) || !Array.isArray(raw["clips"])) {
    throw new LlmSegmentationError("Expected JSON object with 'clips' array");
  }

  const spans: ValidatedLlmSpan[] = [];
  for (const item of raw["clips"]) {
    if (!isRecord(item)) continue;
    const startCueIndex = item["startCueIndex"];
    const endCueIndex = item["endCueIndex"];
    const score = item["score"];
    const reason = item["reason"];

    if (
      typeof startCueIndex !== "number" ||
      typeof endCueIndex !== "number" ||
      !Number.isInteger(startCueIndex) ||
      !Number.isInteger(endCueIndex) ||
      startCueIndex < 0 ||
      endCueIndex < startCueIndex ||
      endCueIndex >= cueCount
    ) {
      continue;
    }

    const normalizedScore =
      typeof score === "number" && Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : 0.5;
    const normalizedReason =
      typeof reason === "string" && reason.trim().length > 0 ? reason.trim() : "Semantic hook-to-payoff span";

    spans.push({
      startCueIndex,
      endCueIndex,
      score: normalizedScore,
      reason: normalizedReason,
    });
  }

  return spans;
}

export class LlmSemanticSegmenter implements ClipSegmenter {
  private readonly client: LlmClient;
  private readonly fallback?: ClipSegmenter;

  constructor(client: LlmClient, fallback?: ClipSegmenter) {
    this.client = client;
    if (fallback !== undefined) {
      this.fallback = fallback;
    }
  }

  async propose(
    timeline: CaptionTimeline,
    opts: ClipOptions,
    telemetry?: TelemetryScope,
  ): Promise<ClipProposal[]> {
    if (timeline.cues.length === 0) return [];
    const scope = telemetry ?? NOOP_TELEMETRY_SCOPE;

    const { systemPrompt, userPrompt } = scope.measureSync(
      "clip.segment",
      "llm.buildPrompt",
      () => {
        const indexedLines = timeline.cues
          .map((cue, idx) => `[${idx} | ${cue.startMs}-${cue.endMs}] ${cue.text}`)
          .join("\n");

        const sys = [
          "You are a video editor selecting self-contained, high-retention short clips from a transcript.",
          "Pick spans that start on a strong hook/question/topic shift and end on a complete payoff/conclusion.",
          "Never start mid-sentence or end before the payoff.",
          `Each clip must be between ${opts.minDurationMs}ms and ${opts.maxDurationMs}ms.`,
          `Return up to ${opts.maxClips} non-overlapping clips as JSON:`,
          '{"clips":[{"startCueIndex":number,"endCueIndex":number,"score":number,"reason":string}]}',
        ].join(" ");

        const user = `Transcript cues (index | startMs-endMs):\n${indexedLines}`;
        return { systemPrompt: sys, userPrompt: user };
      },
      { cueCount: timeline.cues.length },
    );

    let raw: unknown;
    try {
      raw = await scope.measure(
        "clip.segment",
        "llm.completeJson",
        () => this.client.completeJson(systemPrompt, userPrompt),
        { provider: this.client.name },
      );
    } catch (err) {
      if (this.fallback) {
        return this.fallback.propose(timeline, opts, telemetry);
      }
      throw err;
    }

    const selected = scope.measureSync(
      "clip.segment",
      "llm.selectNonOverlapping",
      () => {
        const parsed = parseLlmSpans(raw, timeline.cues.length)
          .map((span) => {
            const startMs = timeline.cues[span.startCueIndex]!.startMs;
            const endMs = timeline.cues[span.endCueIndex]!.endMs;
            return { startMs, endMs, score: span.score, reason: span.reason };
          })
          .filter((span) => {
            const duration = span.endMs - span.startMs;
            return duration >= opts.minDurationMs && duration <= opts.maxDurationMs;
          })
          .sort((a, b) => b.score - a.score);

        const chosenSpans: typeof parsed = [];
        for (const candidate of parsed) {
          if (chosenSpans.length >= opts.maxClips) break;
          const overlaps = chosenSpans.some(
            (chosen) => candidate.startMs < chosen.endMs && candidate.endMs > chosen.startMs,
          );
          if (!overlaps) {
            chosenSpans.push(candidate);
          }
        }
        return chosenSpans;
      },
      { maxClips: opts.maxClips },
    );

    if (selected.length === 0 && this.fallback) {
      return this.fallback.propose(timeline, opts, telemetry);
    }

    selected.sort((a, b) => a.startMs - b.startMs);

    return selected.map((item, idx) => ({
      id: createClipId(timeline.videoId, idx),
      startMs: item.startMs,
      endMs: item.endMs,
      score: item.score,
      reason: item.reason,
    }));
  }
}
