type HookSubScores = { curiosity: number; retention: number; emotion: number; clarity: number; trend: number };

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

export function scoreWindow(window: { startSec: number; endSec: number; text: string; openingLine: string }): {
  subScores: HookSubScores;
  overall: number;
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

  return { subScores, overall };
}
