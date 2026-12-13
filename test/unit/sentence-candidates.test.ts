import { describe, expect, it } from "vitest";
import { scoreWindow } from "../../src/server/adapters/local-caption-score.js";
import spaceExercise from "./fixtures/space-exercise-transcript.json" with { type: "json" };
import { selectSentenceCandidates } from "../../src/server/adapters/sentence-candidates.js";

const first = { startSec: 10, endSec: 18, text: "Why do most Shorts fail in the first three seconds?" };
const second = { startSec: 18, endSec: 28, text: "Show the result first, then explain exactly how viewers can repeat it." };
const third = { startSec: 29, endSec: 46, text: "The next example walks through a different decision." };
const input = {
  cues: [third, second, first, first], timeframeStartSec: 10, timeframeEndSec: 46,
  durationMinSec: 15, durationMaxSec: 30, firstCueMayStartSentence: true
};

describe("sentence candidates", () => {
  it("keeps complete, source-relative and disjoint windows and maps all five scores", () => {
    const clips = selectSentenceCandidates(input);
    expect(clips.map(({ startSec, endSec }) => [startSec, endSec])).toEqual([[10, 28], [29, 46]]);
    const excerpt = first.text + " " + second.text;
    const scores = scoreWindow({ startSec: 10, endSec: 28, text: excerpt, openingLine: first.text });
    expect(clips[0]).toMatchObject({
      transcriptExcerpt: excerpt, overallScore: scores.overall, hookScore: scores.subScores.curiosity,
      retentionScore: scores.subScores.retention, emotionScore: scores.subScores.emotion,
      clarityScore: scores.subScores.clarity, trendScore: scores.subScores.trend
    });
  });

  it("does not cut a sentence to fit a time or duration selection", () => {
    expect(selectSentenceCandidates({ ...input, timeframeStartSec: 11, timeframeEndSec: 35 })).toEqual([]);
    expect(selectSentenceCandidates({ ...input, durationMinSec: 19, durationMaxSec: 25 })).toEqual([]);
    expect(selectSentenceCandidates({ ...input, timeframeEndSec: 28, durationMaxSec: 17 })).toEqual([]);
    expect(selectSentenceCandidates({ ...input, timeframeEndSec: 28, firstCueMayStartSentence: false })).toEqual([]);
  });

  it("keeps silence, unfinished speech, long gaps and >60 second sentences at zero", () => {
    expect(selectSentenceCandidates({ ...input, cues: [] })).toEqual([]);
    expect(selectSentenceCandidates({ ...input, cues: [{ startSec: 10, endSec: 46, text: "an unfinished fragment" }] })).toEqual([]);
    expect(selectSentenceCandidates({ ...input, cues: [
      { startSec: 10, endSec: 14, text: "First part." }, { startSec: 28, endSec: 34, text: "Different part." }
    ] })).toEqual([]);
    expect(selectSentenceCandidates({ ...input, timeframeEndSec: 100, durationMaxSec: 90,
      cues: [{ startSec: 10, endSec: 71, text: "An intact but sixty-one second utterance." }]
    })).toEqual([]);
  });
});

describe("editorial ranking", () => {
  it("puts the actual fix ahead of a polished introduction or a promise to explain", () => {
    const cues = [
      { startSec: 0, endSec: 8, text: "How did you find your way into the field of software engineering?" },
      { startSec: 8, endSec: 16, text: "I started as an intern and stayed with the same group for years." },
      { startSec: 28, endSec: 35, text: "Our workers couldn't finish a deploy when the queue hit its limit." },
      { startSec: 35, endSec: 44, text: "So we had to compensate for that." },
      { startSec: 44, endSec: 51, text: "We switched to short, checkpointed batches instead of restarting every job." },
      { startSec: 51, endSec: 57, text: "And also, what did the next team build?" }
    ];
    const clips = selectSentenceCandidates({ ...input, cues, timeframeStartSec: 0, timeframeEndSec: 57 });
    expect(clips[0]).toMatchObject({ startSec: 28, endSec: 51 });
    expect(clips[0]?.overallScore).toBeGreaterThan(clips[1]?.overallScore ?? Infinity);
  });

  it("finds both concrete payoffs in the space-exercise regression excerpt", () => {
    const clips = selectSentenceCandidates({
      ...input, cues: spaceExercise.cues, timeframeStartSec: 0, timeframeEndSec: 473.091, durationMaxSec: 60
    });
    const top = clips.slice(0, 3);
    expect(top).toEqual(expect.arrayContaining([
      expect.objectContaining({ transcriptExcerpt: expect.stringMatching(/pull-ups[\s\S]*bench press and bent over row/iu) }),
      expect.objectContaining({ transcriptExcerpt: expect.stringMatching(/riding a unicycle[\s\S]*350 watts/iu) })
    ]));
    expect(top[0]?.transcriptExcerpt).not.toMatch(/found your way/iu);
  });
});
