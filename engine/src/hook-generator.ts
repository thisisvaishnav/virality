import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  HOOK_STYLES,
  type GeneratedHook,
  type HookStyle,
  type HookStyleSelection,
  type HookSubScores,
  type TranscriptCue
} from "./types.js";

export interface HookGenerationInput {
  title?: string;
  topic?: string;
  cues?: TranscriptCue[];
  rawTranscript?: string;
  durationSec?: number;
  speechWindows?: Array<{ startSec: number; endSec: number }>;
  maxClips: number;
  minDurationSec: number;
  maxDurationSec: number;
  hookStyle: HookStyleSelection;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface HookGenerationResult {
  engineMode: "openai" | "gemini" | "heuristic";
  hooks: GeneratedHook[];
  cues: TranscriptCue[];
}

const CURIOSITY_PATTERNS = [
  /\b(secret|nobody|never|truth|hidden|actually|wait|why|how|what if|stop|mistake|before you)\b/i,
  /\?/
];
const EMOTION_PATTERNS = [
  /\b(insane|crazy|shocking|lost|destroyed|love|hate|wild|huge|worst|best|amazing|terrifying|whoa)\b/i,
  /!/
];
const CLARITY_PATTERNS = [
  /\b(step|steps|first|second|third|three|five|framework|rule|system|exact|here is|how to)\b/i,
  /\b\d+\b/
];
const TREND_PATTERNS = [
  /\b(youtube|shorts|viral|hook|retention|algorithm|ai|creator|growth|money|client|views)\b/i
];

function clampScore(value: number): number {
  return Math.max(35, Math.min(99, Math.round(value)));
}

function parseTimestampToSec(raw: string): number {
  const cleaned = raw.trim().replace(",", ".");
  const parts = cleaned.split(":").map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) {
    return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
  }
  if (parts.length === 2) {
    return (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
  }
  return parts[0] ?? 0;
}

/**
 * Parses SRT, VTT, or plain text into timed transcript cues.
 */
export function parseTranscriptText(
  rawText: string,
  totalDurationSec = 180
): TranscriptCue[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  // SRT / VTT cue detection
  const timeRangeRegex =
    /(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)/;
  if (timeRangeRegex.test(trimmed)) {
    const blocks = trimmed.replace(/\r\n/g, "\n").split(/\n{2,}/);
    const cues: TranscriptCue[] = [];
    for (const block of blocks) {
      const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
      const timingIdx = lines.findIndex((l) => timeRangeRegex.test(l));
      if (timingIdx === -1) continue;
      const timingLine = lines[timingIdx] ?? "";
      const match = timingLine.match(timeRangeRegex);
      if (!match) continue;
      const startSec = parseTimestampToSec(match[1] ?? "0");
      const endSec = Math.max(startSec + 0.5, parseTimestampToSec(match[2] ?? "0"));
      const text = lines
        .slice(timingIdx + 1)
        .join(" ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (text) {
        cues.push({
          startSec: Number(startSec.toFixed(2)),
          endSec: Number(endSec.toFixed(2)),
          text
        });
      }
    }
    if (cues.length > 0) return cues;
  }

  // Plain text fallback: split sentences evenly across totalDurationSec
  const sentences = trimmed
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length === 0) return [];
  const step = Math.max(3, totalDurationSec / sentences.length);
  return sentences.map((text, idx) => ({
    startSec: Number((idx * step).toFixed(2)),
    endSec: Number(((idx + 1) * step).toFixed(2)),
    text
  }));
}

interface CandidateWindow {
  startSec: number;
  endSec: number;
  text: string;
  openingLine: string;
}

function buildCandidateWindows(
  cues: TranscriptCue[],
  durationSec: number,
  minDurationSec: number,
  maxDurationSec: number,
  speechWindows?: Array<{ startSec: number; endSec: number }>
): CandidateWindow[] {
  const safeDuration = Math.max(
    minDurationSec,
    durationSec > 0 ? durationSec : (cues[cues.length - 1]?.endSec ?? maxDurationSec)
  );

  if (cues.length > 0) {
    const windows: CandidateWindow[] = [];
    const stepCues = Math.max(1, Math.floor(cues.length / 24));
    for (let i = 0; i < cues.length; i += stepCues) {
      const startCue = cues[i];
      if (!startCue) continue;
      const startSec = Math.max(0, startCue.startSec);
      const parts: string[] = [];
      let endSec = startCue.endSec;

      for (let j = i; j < cues.length; j++) {
        const cue = cues[j];
        if (!cue) break;
        const proposedEnd = Math.min(safeDuration, cue.endSec);
        if (proposedEnd - startSec > maxDurationSec && parts.length > 0) {
          break;
        }
        parts.push(cue.text);
        endSec = proposedEnd;
        if (endSec - startSec >= minDurationSec && /[.!?]$/.test(cue.text.trim())) {
          break;
        }
      }

      if (endSec - startSec < minDurationSec) {
        endSec = Math.min(safeDuration, startSec + minDurationSec);
      }
      if (endSec - startSec < Math.min(5, safeDuration)) continue;

      const text = parts.join(" ").replace(/\s+/g, " ").trim();
      if (!text) continue;
      windows.push({
        startSec: Number(startSec.toFixed(2)),
        endSec: Number(endSec.toFixed(2)),
        text,
        openingLine: startCue.text
      });
    }
    if (windows.length > 0) return windows;
  }

  // Speech / silence-aware windows if no transcript cues exist
  if (speechWindows && speechWindows.length > 0) {
    const merged: CandidateWindow[] = [];
    let currentStart = speechWindows[0]?.startSec ?? 0;
    let currentEnd = speechWindows[0]?.endSec ?? Math.min(safeDuration, minDurationSec);

    for (let i = 1; i < speechWindows.length; i++) {
      const win = speechWindows[i];
      if (!win) continue;
      if (win.endSec - currentStart <= maxDurationSec) {
        currentEnd = win.endSec;
      } else {
        if (currentEnd - currentStart >= Math.min(5, safeDuration)) {
          merged.push({
            startSec: Number(currentStart.toFixed(2)),
            endSec: Number(Math.min(safeDuration, currentEnd).toFixed(2)),
            text: `Audio energy segment ${merged.length + 1}`,
            openingLine: `Audio segment starting at ${Math.round(currentStart)}s`
          });
        }
        currentStart = win.startSec;
        currentEnd = win.endSec;
      }
    }
    if (currentEnd - currentStart >= Math.min(5, safeDuration)) {
      merged.push({
        startSec: Number(currentStart.toFixed(2)),
        endSec: Number(Math.min(safeDuration, currentEnd).toFixed(2)),
        text: `Audio energy segment ${merged.length + 1}`,
        openingLine: `Audio segment starting at ${Math.round(currentStart)}s`
      });
    }
    if (merged.length > 0) return merged;
  }

  // Uniform split fallback across the video duration
  const targetClipLen = Math.min(
    maxDurationSec,
    Math.max(minDurationSec, Math.min(30, safeDuration))
  );
  const count = Math.max(1, Math.min(12, Math.floor(safeDuration / Math.max(5, targetClipLen * 0.85))));
  const windows: CandidateWindow[] = [];
  const stride = count > 1 ? Math.max(5, (safeDuration - targetClipLen) / (count - 1)) : 0;
  for (let i = 0; i < count; i++) {
    const startSec = Number(Math.min(Math.max(0, safeDuration - 5), i * stride).toFixed(2));
    const endSec = Number(Math.min(safeDuration, startSec + targetClipLen).toFixed(2));
    if (endSec - startSec < 3) continue;
    windows.push({
      startSec,
      endSec,
      text: `Video highlight window #${i + 1}`,
      openingLine: `Highlight starting at ${Math.round(startSec)}s`
    });
  }
  return windows;
}

export function scoreWindow(window: CandidateWindow): {
  subScores: HookSubScores;
  overall: number;
  bestStyle: HookStyle;
  whyItWorks: string;
} {
  const text = window.text;
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  const firstSentence = window.openingLine;

  let curiosity = 62;
  let clarity = 64;
  let emotion = 60;
  let retention = 65;
  let trend = 62;

  for (const pat of CURIOSITY_PATTERNS) {
    if (pat.test(text)) curiosity += 12;
    if (pat.test(firstSentence)) curiosity += 8;
  }
  for (const pat of EMOTION_PATTERNS) {
    if (pat.test(text)) emotion += 13;
  }
  for (const pat of CLARITY_PATTERNS) {
    if (pat.test(text)) clarity += 12;
  }
  for (const pat of TREND_PATTERNS) {
    if (pat.test(text)) trend += 14;
  }

  if (wordCount >= 18 && wordCount <= 95) {
    clarity += 10;
    retention += 10;
  }
  if (firstSentence.length >= 20 && firstSentence.length <= 120) {
    retention += 10;
  }
  if (/[.!?]$/.test(text.trim())) {
    retention += 6;
  }

  const subScores: HookSubScores = {
    curiosity: clampScore(curiosity),
    clarity: clampScore(clarity),
    emotion: clampScore(emotion),
    retention: clampScore(retention),
    trend: clampScore(trend)
  };

  const overall = clampScore(
    subScores.curiosity * 0.28 +
      subScores.retention * 0.25 +
      subScores.emotion * 0.18 +
      subScores.clarity * 0.17 +
      subScores.trend * 0.12
  );

  let bestStyle: HookStyle = "curiosity_gap";
  let whyItWorks = "Opens with a strong curiosity loop and self-contained payoff.";

  if (/\?/.test(firstSentence)) {
    bestStyle = "question";
    whyItWorks = "Question opener forces viewers to stay for the immediate answer.";
  } else if (/\b(most|nobody|never|stop|actually|wrong|myth)\b/i.test(text)) {
    bestStyle = "contrarian";
    whyItWorks = "Challenges a common assumption in the first 3 seconds to stop the scroll.";
  } else if (/\b(step|steps|three|3|five|5|framework|rule|1\.)\b/i.test(text)) {
    bestStyle = "numbered";
    whyItWorks = "Structured framework promises clear, scannable value with high retention.";
  } else if (subScores.emotion >= 80) {
    bestStyle = "story";
    whyItWorks = "High emotional energy creates immediate narrative tension.";
  } else if (subScores.clarity >= 80) {
    bestStyle = "authority";
    whyItWorks = "Direct, actionable insight builds instant creator credibility.";
  }

  return { subScores, overall, bestStyle, whyItWorks };
}

function extractTopicCore(text: string, fallbackTitle: string): string {
  const cleaned = text
    .replace(/^(so|well|and|but|okay|yeah|actually|basically|wait)\b[\s,—-]*/i, "")
    .replace(/[.!?]+$/, "")
    .trim();
  const firstClause = cleaned.split(/[.!?\n]/)[0]?.trim() ?? "";
  if (firstClause.length >= 16 && !/^audio energy segment|^video highlight window/i.test(firstClause)) {
    const words = firstClause.split(/\s+/).slice(0, 11);
    return words.join(" ");
  }
  const titleWords = fallbackTitle.replace(/\|.*$/, "").trim().split(/\s+/).slice(0, 9);
  return titleWords.length > 0 ? titleWords.join(" ") : "this strategy";
}

function formatHookInStyle(core: string, style: HookStyle, index: number): string {
  const cleanCore = core.replace(/^["']|["']$/g, "").trim();
  const lowerStart =
    cleanCore.length > 1
      ? cleanCore.charAt(0).toLowerCase() + cleanCore.slice(1)
      : cleanCore.toLowerCase();

  switch (style) {
    case "contrarian":
      return `Stop doing this wrong: ${lowerStart}`;
    case "curiosity_gap":
      return `What nobody tells you about ${lowerStart}`;
    case "question":
      return cleanCore.endsWith("?")
        ? cleanCore
        : `Why does ${lowerStart} actually work?`;
    case "numbered":
      return `The ${((index % 3) + 2)}-step breakdown behind ${lowerStart}`;
    case "story":
      return `The exact moment ${lowerStart} changed everything`;
    case "authority":
      return `Here is the exact rule for ${lowerStart}`;
  }
}

function selectNonOverlappingWindows<T extends { startSec: number; endSec: number; score: number }>(
  scored: T[],
  maxClips: number
): T[] {
  const sorted = [...scored].sort((a, b) => b.score - a.score);
  const chosen: T[] = [];

  for (const item of sorted) {
    if (chosen.length >= maxClips) break;
    const overlaps = chosen.some((picked) => {
      const overlapStart = Math.max(picked.startSec, item.startSec);
      const overlapEnd = Math.min(picked.endSec, item.endSec);
      const overlapSec = Math.max(0, overlapEnd - overlapStart);
      const minLen = Math.min(picked.endSec - picked.startSec, item.endSec - item.startSec);
      return overlapSec > Math.max(2, minLen * 0.35);
    });
    if (!overlaps) {
      chosen.push(item);
    }
  }

  return chosen.sort((a, b) => a.startSec - b.startSec);
}

const llmHookResponseSchema = z.object({
  hooks: z
    .array(
      z.object({
        hookText: z.string().min(4),
        hookStyle: z.enum(HOOK_STYLES),
        whyItWorks: z.string().min(4),
        startSec: z.number().min(0),
        endSec: z.number().positive(),
        score: z.number().min(0).max(100).optional()
      })
    )
    .min(1)
});

async function tryGenerateHooksWithLlm(
  input: HookGenerationInput,
  cues: TranscriptCue[],
  title: string
): Promise<{ mode: "openai" | "gemini"; hooks: GeneratedHook[] } | null> {
  const env = input.env ?? process.env;
  const openAiKey = env.OPENAI_API_KEY?.trim();
  const geminiKey = env.GEMINI_API_KEY?.trim();
  if (!openAiKey && !geminiKey) return null;

  const fetchImpl = input.fetchImpl ?? fetch;
  const compactTranscript = cues
    .slice(0, 80)
    .map((c) => `[${c.startSec.toFixed(1)}-${c.endSec.toFixed(1)}] ${c.text}`)
    .join("\n");

  const prompt = [
    `Generate ${input.maxClips} high-retention YouTube Shorts/video hooks from this video.`,
    `Title: ${title}`,
    `Requested hook style: ${input.hookStyle}`,
    `Clip duration range: ${input.minDurationSec}s to ${input.maxDurationSec}s.`,
    compactTranscript ? `Transcript:\n${compactTranscript}` : `Topic: ${input.topic ?? title}`,
    `Return ONLY valid JSON matching: {"hooks":[{"hookText":"...","hookStyle":"contrarian|curiosity_gap|question|numbered|story|authority","whyItWorks":"...","startSec":0,"endSec":25,"score":90}]}`
  ].join("\n\n");

  try {
    let rawJsonText = "";
    let mode: "openai" | "gemini" = "openai";

    if (openAiKey) {
      mode = "openai";
      const res = await fetchImpl("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${openAiKey}`
        },
        body: JSON.stringify({
          model: env.OPENAI_MODEL ?? "gpt-4o-mini",
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }],
          temperature: 0.7
        }),
        signal: AbortSignal.timeout(20_000)
      });
      if (!res.ok) return null;
      const body = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      rawJsonText = body.choices?.[0]?.message?.content ?? "";
    } else if (geminiKey) {
      mode = "gemini";
      const model = env.GEMINI_MODEL ?? "gemini-2.0-flash";
      const res = await fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json" }
          }),
          signal: AbortSignal.timeout(20_000)
        }
      );
      if (!res.ok) return null;
      const body = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      rawJsonText = body.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    }

    const parsed = llmHookResponseSchema.safeParse(JSON.parse(rawJsonText));
    if (!parsed.success) return null;

    const totalDur = input.durationSec ?? (cues[cues.length - 1]?.endSec ?? input.maxDurationSec);
    const hooks: GeneratedHook[] = parsed.data.hooks.slice(0, input.maxClips).map((h, idx) => {
      const startSec = Number(Math.max(0, Math.min(totalDur - 5, h.startSec)).toFixed(2));
      const endSec = Number(
        Math.max(startSec + 5, Math.min(totalDur, h.endSec)).toFixed(2)
      );
      const score = clampScore(h.score ?? 86 - idx * 3);
      const matchingCueText = cues
        .filter((c) => c.endSec >= startSec && c.startSec <= endSec)
        .map((c) => c.text)
        .join(" ")
        .trim();
      return {
        id: randomUUID(),
        index: idx + 1,
        hookText: h.hookText.trim(),
        hookStyle: h.hookStyle,
        score,
        subScores: {
          curiosity: score,
          clarity: clampScore(score - 2),
          emotion: clampScore(score - 4),
          retention: clampScore(score + 1),
          trend: clampScore(score - 3)
        },
        whyItWorks: h.whyItWorks.trim(),
        openingLine: matchingCueText.split(/[.!?]/)[0]?.trim() || h.hookText.trim(),
        startSec,
        endSec,
        transcriptExcerpt: matchingCueText || h.hookText.trim()
      };
    });

    return { mode, hooks };
  } catch {
    return null;
  }
}

/**
 * Generates scored YouTube video hooks and optimal clip boundaries from transcript cues,
 * audio speech windows, or a video title/topic.
 */
export async function generateYouTubeHooks(
  input: HookGenerationInput
): Promise<HookGenerationResult> {
  const fallbackTitle = input.title?.trim() || input.topic?.trim() || "YouTube Video";
  const resolvedDuration = input.durationSec ?? 180;
  const cues =
    input.cues && input.cues.length > 0
      ? input.cues
      : input.rawTranscript
        ? parseTranscriptText(input.rawTranscript, resolvedDuration)
        : [];

  if (cues.length > 0 || (input.speechWindows && input.speechWindows.length > 0)) {
    const llmResult = await tryGenerateHooksWithLlm(input, cues, fallbackTitle);
    if (llmResult && llmResult.hooks.length > 0) {
      return { engineMode: llmResult.mode, hooks: llmResult.hooks, cues };
    }
  }

  // Topic-only hook generation when neither transcript nor video timeline exists
  if (
    cues.length === 0 &&
    (!input.speechWindows || input.speechWindows.length === 0) &&
    !input.durationSec
  ) {
    const llmResult = await tryGenerateHooksWithLlm(input, [], fallbackTitle);
    if (llmResult && llmResult.hooks.length > 0) {
      return { engineMode: llmResult.mode, hooks: llmResult.hooks, cues: [] };
    }

    const stylesToUse: HookStyle[] =
      input.hookStyle === "auto"
        ? [...HOOK_STYLES]
        : [input.hookStyle];

    const hooks: GeneratedHook[] = Array.from({ length: input.maxClips }, (_, idx) => {
      const style = stylesToUse[idx % stylesToUse.length] ?? "curiosity_gap";
      const hookText = formatHookInStyle(fallbackTitle, style, idx);
      const score = clampScore(92 - idx * 3);
      return {
        id: randomUUID(),
        index: idx + 1,
        hookText,
        hookStyle: style,
        score,
        subScores: {
          curiosity: clampScore(score + 2),
          clarity: clampScore(score - 1),
          emotion: clampScore(score - 4),
          retention: clampScore(score),
          trend: clampScore(score - 2)
        },
        whyItWorks: `Uses a ${style.replace(/_/g, " ")} opener tailored to "${fallbackTitle}".`,
        openingLine: hookText,
        startSec: idx * 30,
        endSec: idx * 30 + Math.min(30, input.maxDurationSec),
        transcriptExcerpt: fallbackTitle
      };
    });

    return { engineMode: "heuristic", hooks, cues: [] };
  }

  const windows = buildCandidateWindows(
    cues,
    resolvedDuration,
    input.minDurationSec,
    input.maxDurationSec,
    input.speechWindows
  );

  const scoredCandidates = windows.map((win, idx) => {
    const evaluation = scoreWindow(win);
    const chosenStyle =
      input.hookStyle === "auto" ? evaluation.bestStyle : input.hookStyle;
    const core = extractTopicCore(win.text, fallbackTitle);
    const hookText = formatHookInStyle(core, chosenStyle, idx);
    return {
      ...win,
      score: evaluation.overall,
      subScores: evaluation.subScores,
      hookStyle: chosenStyle,
      whyItWorks: evaluation.whyItWorks,
      hookText
    };
  });

  const selected = selectNonOverlappingWindows(scoredCandidates, input.maxClips);

  const hooks: GeneratedHook[] = selected.map((item, idx) => ({
    id: randomUUID(),
    index: idx + 1,
    hookText: item.hookText,
    hookStyle: item.hookStyle,
    score: item.score,
    subScores: item.subScores,
    whyItWorks: item.whyItWorks,
    openingLine: item.openingLine,
    startSec: item.startSec,
    endSec: item.endSec,
    transcriptExcerpt: item.text
  }));

  return { engineMode: "heuristic", hooks, cues };
}
