import { describe, expect, it } from "vitest";
import {
  LANDING_DEMO_SAMPLES,
  SCORE_FACTOR_LABELS,
  formatClipClock,
  getActiveCueAtTime,
  getDemoMomentById,
  getDemoSampleById,
  getTimelineMarkerStyle
} from "../../src/shared/fixtures/landing-demo.js";

describe("Landing demo preprocessed fixtures", () => {
  it("provides three rights-cleared preprocessed Sample video formats (podcast, interview, stream)", () => {
    expect(LANDING_DEMO_SAMPLES.map((sample) => sample.id)).toEqual([
      "podcast",
      "interview",
      "stream"
    ]);

    for (const sample of LANDING_DEMO_SAMPLES) {
      expect(sample.sampleBadgeLabel).toMatch(/^Sample video\b/i);
      expect(sample.rightsNotice).toMatch(/rights-cleared/i);
      expect(sample.durationSec).toBeGreaterThan(0);
      expect(sample.moments.length).toBeGreaterThanOrEqual(3);
    }

    expect(getDemoSampleById("interview").id).toBe("interview");
    expect(getDemoSampleById("stream").id).toBe("stream");
    expect(getDemoSampleById("unknown-format").id).toBe("podcast");
  });

  it("exposes ranked moments with 5-factor Viral Potential sub-scores, timeline markers, and spec-compliant copy", () => {
    expect(SCORE_FACTOR_LABELS.map((item) => item.label)).toEqual([
      "Hook",
      "Retention",
      "Emotion",
      "Clarity",
      "Trend signals"
    ]);

    for (const sample of LANDING_DEMO_SAMPLES) {
      let prevRank = 0;
      let prevScore = 101;
      for (const moment of sample.moments) {
        expect(moment.rank).toBeGreaterThan(prevRank);
        expect(moment.overallScore).toBeLessThanOrEqual(prevScore);
        expect(moment.overallScore).toBeGreaterThanOrEqual(70);
        expect(moment.overallScore).toBeLessThanOrEqual(100);
        prevRank = moment.rank;
        prevScore = moment.overallScore;

        expect(moment.timestampLabel).toMatch(/\d+:\d{2}\s*[–-]\s*(?:\d+:)?\d+:\d{2}/);
        expect(moment.predictedLengthLabel).toMatch(/^\d+s$/);
        expect(moment.summary.length).toBeGreaterThan(15);
        expect(moment.whyThisClipWorks.length).toBeGreaterThan(15);

        for (const factor of SCORE_FACTOR_LABELS) {
          const val = moment.subScores[factor.key];
          expect(val).toBeGreaterThanOrEqual(0);
          expect(val).toBeLessThanOrEqual(100);
        }

        const marker = getTimelineMarkerStyle(moment, sample.durationSec);
        expect(marker.leftPct).toBeGreaterThanOrEqual(1);
        expect(marker.widthPct).toBeGreaterThanOrEqual(4);
        expect(marker.leftPct + marker.widthPct).toBeLessThanOrEqual(99);

        const combinedCopy = `${sample.title} ${moment.title} ${moment.summary} ${moment.oneLineReason} ${moment.whyThisClipWorks}`;
        expect(combinedCopy).not.toMatch(/go viral|predicts what will go viral|in 2 minutes|tiktok/i);
      }

      const fallbackMoment = getDemoMomentById(sample, "missing-id");
      expect(fallbackMoment.rank).toBe(1);
      const secondMoment = getDemoMomentById(sample, sample.moments[1]!.id);
      expect(secondMoment.rank).toBe(2);
    }
  });

  it("resolves self-contained clip preview cues and playback clock deterministically", () => {
    const podcast = getDemoSampleById("podcast");
    const topMoment = getDemoMomentById(podcast);
    const cues = topMoment.clipPreview.cues;

    expect(cues.length).toBeGreaterThanOrEqual(2);
    expect(getActiveCueAtTime(cues, 0).id).toBe(cues[0]!.id);
    expect(getActiveCueAtTime(cues, 10).id).toBe(cues[1]!.id);
    expect(getActiveCueAtTime(cues, 999).id).toBe(cues[cues.length - 1]!.id);

    expect(formatClipClock(0)).toBe("0:00");
    expect(formatClipClock(9)).toBe("0:09");
    expect(formatClipClock(36)).toBe("0:36");
  });
});
