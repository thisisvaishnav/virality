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

const dependentOpening = /^(?:okay[, ]|(?:yeah|well|right)[, ]+(?:and|we also|you know)\b|but\s+(?:we|they|it)\b|and\s+(?:so|also|then)\b|so\s+(?:that brings|what we|what with|when we|yeah)\b|(?:this|that|they|it|he|she)\s+(?:was|were|is|are|does|do|did|works?|had|would|could|will|said|likes?|wants?)\b|like in (?:this|the) video\b)/iu;
const conversationalSetup = /^(?:[-–—>]+\s*)?(?:(?:so|and|now)\s+)?(?:let['’]s (?:first )?(?:talk|move)|before we (?:get|go)|can you (?:tell|explain)|tell me (?:briefly|a little))\b/iu;
const housekeeping = /\b(?:thanks? for (?:joining|watching|having)|(?:next|another) question|on social media|found your way|back in (?:high school|college)|always been an avid)\b/iu;
const obstacle = /\b(?:can(?:not|['’]t)|couldn['’]t|didn['’]t work|not possible|the problem|the constraint|there(?: is|['’]s) no|without)\b/iu;
const response = /\b(?:instead(?: of)?|switch(?:ed)? to|replac(?:e|ed|ing) .+? with|substitut\w*|so (?:we|they|you|I) (?:(?:had|need(?:ed)?) to )?(?:did|use[d]?|built|chose|chang\w+|swap\w+|start\w+)|the solution was)\b/iu;
const postponedResolution = /\b(?:had|need(?:ed)?) to (?:compensate|adapt|change|adjust|do something)(?: for that)?[.!]$/iu;
const detail = /\b(?:because|which means|for example|the result was|that (?:cut|saved|reduced)|otherwise)\b/iu;
const measured = /\b\d+(?:\.\d+)?\s*(?:%|ms\b|seconds?\b|minutes?\b|watts?\b|kilograms?\b|pounds?\b|times\b)/iu;
const analogy = /\b(?:like (?:riding|running|driving|trying) |similar to |imagine )/iu;
const continuation = /^(?:[-–—]\s*)?(?:so (?:that brings|what we did)|and also|the next (?:step|question)|let['’]s move on)\b/iu;
const unfinishedAnswer = /^(?:[-–—]\s*)?(?:(?:well|okay|so)[, ]+)*(?:yes|no|sure|absolutely|exactly)[, .!]*$/iu;

function editorialScore(opening: string, sentences: readonly string[], duration: number) {
  const lead = opening.replace(/^[-–—]+\s*/u, "");
  const tail = sentences.at(-1)!;
  let payoff = 0;
  let sawObstacle = false;
  for (const sentence of sentences) {
    const hasObstacle = obstacle.test(sentence);
    if ((sawObstacle || hasObstacle) && response.test(sentence)) payoff = Math.max(payoff, 16);
    else if (response.test(sentence) && (detail.test(sentence) || measured.test(sentence))) payoff = Math.max(payoff, 9);
    if (measured.test(sentence) && analogy.test(sentence)) payoff = Math.max(payoff, 20);
    else if (measured.test(sentence) && detail.test(sentence)) payoff = Math.max(payoff, 15);
    else if (detail.test(sentence) && !continuation.test(sentence)) payoff = Math.max(payoff, 3);
    sawObstacle ||= hasObstacle;
  }
  const opensQuestion = /[?？]["'”’]*$/u.test(lead);
  const answer = sentences.slice(1).filter(sentence => !unfinishedAnswer.test(sentence));
  const unsupportedQuestion = opensQuestion && (answer.length === 0 || answer.join(" ").split(/\s+/u).length < 12);
  const danglingEnding = /[?？]["'”’]*$/u.test(tail) || continuation.test(tail) || conversationalSetup.test(tail) || unfinishedAnswer.test(tail);
  const detour = sentences.slice(1, -1).filter(sentence => /[?？]["'”’]*$/u.test(sentence) || continuation.test(sentence) || conversationalSetup.test(sentence)).length;
  const penalties = Number(dependentOpening.test(lead)) * 6 + Number(housekeeping.test(lead)) * 9
    + Number(conversationalSetup.test(lead)) * 7
    + Number(unsupportedQuestion) * 12 + Number(danglingEnding) * 12 + Number(postponedResolution.test(tail)) * 8 + detour * 4
    + Math.max(0, Math.round((duration - 24) * 0.65));
  return { adjustment: payoff - penalties, hasPayoff: payoff >= 9 };
}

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
    let sentence = "";
    const sentences: string[] = [];
    let best: ScoredCandidate | undefined;
    for (let j = i; j < cues.length; j++) {
      const cue = cues[j]!;
      if (cue.startSec >= to || (j > i && cue.startSec - endSec > 2.5)) break;
      endSec = Math.max(endSec, cue.endSec);
      if (endSec > to || endSec - first.startSec > max + epsilon) break;
      excerpt += (excerpt ? " " : "") + cue.text;
      sentence += (sentence ? " " : "") + cue.text;
      if (excerpt.length > 4_000) break;
      if (!endsSentence[j] || (cues[j + 1]?.startSec ?? Infinity) < endSec - epsilon) continue;
      sentences.push(sentence);
      sentence = "";
      if (!openingLine) openingLine = excerpt;
      if (endSec - first.startSec < min - epsilon) continue;

      const baseline = scoreWindow({ startSec: first.startSec, endSec, text: excerpt, openingLine });
      const editorial = editorialScore(openingLine, sentences, endSec - first.startSec);
      const overall = Math.max(35, Math.min(99, baseline.overall + editorial.adjustment));
      const { subScores } = baseline;
      if (best && best.overallScore >= overall) continue;
      best = {
        startSec: first.startSec, endSec,
        suggestedStartSec: null, suggestedEndSec: null, autoFixed: false, fixConfidence: "none", fixNote: null,
        summary: excerpt.slice(0, 180), oneLineReason: editorial.hasPayoff
          ? "The transcript contains a concrete explanation or payoff."
          : "Starts and ends at timed sentence boundaries; ranked by transcript signals.",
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
