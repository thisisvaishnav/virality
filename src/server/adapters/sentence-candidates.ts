import { scoreWindow } from "../../../engine/src/hook-generator.js";
import type { ScoredCandidate, TranscriptCue } from "./ports.js";

type Selection = {
  cues: readonly TranscriptCue[];
  timeframeStartSec: number;
  timeframeEndSec: number;
  durationMinSec: number;
  durationMaxSec: number;
  firstCueMayStartSentence: boolean;
};
const terminal = /[.!?。！？।]["'”’»」』）)\]]*$/u;
const abbreviation = /(?:\b(?:mr|mrs|ms|dr|prof|vs|etc|e\.g|i\.e)|\b[A-Z])\.$/iu;
const epsilon = 1e-6;

export function selectSentenceCandidates(input: Selection): ScoredCandidate[] {
  const { timeframeStartSec: from, timeframeEndSec: to } = input;
  if (![from, to, input.durationMinSec, input.durationMaxSec].every(Number.isFinite)) return [];
  const min = Math.max(15, input.durationMinSec);
  const max = Math.min(60, input.durationMaxSec);
  if (from < 0 || min > max || to - from < min - epsilon) return [];

  const unique = new Map<string, TranscriptCue>();
  for (const cue of input.cues) {
    const text = cue.text.replace(/\s+/gu, " ").trim();
    if (!text || !Number.isFinite(cue.startSec) || !Number.isFinite(cue.endSec) ||
        cue.startSec < 0 || cue.endSec <= cue.startSec) continue;
    unique.set(JSON.stringify([cue.startSec, cue.endSec, text]), { ...cue, text });
  }
  const cues = [...unique.values()].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const endsSentence = cues.map(({ text }) => terminal.test(text) && !abbreviation.test(text));
  let earlierEnd = -Infinity;
  const cleanStart = cues.map((cue, i) => {
    const valid = cue.startSec >= earlierEnd - epsilon && (i === 0 ? input.firstCueMayStartSentence : endsSentence[i - 1]);
    earlierEnd = Math.max(earlierEnd, cue.endSec);
    return valid;
  });

  const ranked: ScoredCandidate[] = [];
  for (const [i, first] of cues.entries()) {
    if (!cleanStart[i] || first.startSec < from || first.startSec > to - min + epsilon) continue;
    let excerpt = "";
    let endSec = first.startSec;
    let openingLine = "";
    let best: ScoredCandidate | undefined;
    for (let j = i; j < cues.length; j++) {
      const cue = cues[j]!;
      if (cue.startSec >= to || (j > i && cue.startSec - endSec > 2.5)) break;
      endSec = Math.max(endSec, cue.endSec);
      if (endSec > to || endSec - first.startSec > max + epsilon) break;
      excerpt += (excerpt ? " " : "") + cue.text;
      if (excerpt.length > 4_000) break;
      if (!endsSentence[j] || (cues[j + 1]?.startSec ?? Infinity) < endSec - epsilon) continue;
      if (!openingLine) openingLine = excerpt;
      if (endSec - first.startSec < min - epsilon) continue;

      const { overall, subScores } = scoreWindow({ startSec: first.startSec, endSec, text: excerpt, openingLine });
      if (best && best.overallScore >= overall) continue;
      best = {
        startSec: first.startSec, endSec,
        suggestedStartSec: null, suggestedEndSec: null, autoFixed: false, fixConfidence: "none", fixNote: null,
        summary: excerpt.slice(0, 180), oneLineReason: "Starts and ends at timed sentence boundaries; ranked by transcript signals.",
        weakTraitWarning: null, overallScore: overall,
        strengthLabel: overall >= 80 ? "strong" : overall >= 65 ? "medium" : "weak",
        hookScore: subScores.curiosity, retentionScore: subScores.retention, emotionScore: subScores.emotion,
        clarityScore: subScores.clarity, trendScore: subScores.trend,
        isWeakerCandidate: false, transcriptExcerpt: excerpt
      };
    }
    if (best) ranked.push(best);
  }
  ranked.sort((a, b) => b.overallScore - a.overallScore || a.startSec - b.startSec || a.endSec - b.endSec);
  const accepted: ScoredCandidate[] = [];
  for (const next of ranked) {
    if (accepted.some((kept) => Math.min(next.endSec, kept.endSec) - Math.max(next.startSec, kept.startSec) > epsilon)) continue;
    accepted.push(next);
    if (accepted.length === 20) break;
  }
  return accepted;
}
