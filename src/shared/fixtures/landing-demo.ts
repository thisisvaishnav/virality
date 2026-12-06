export type DemoSampleFormat = "podcast" | "interview" | "stream";

export type ScoreFactorKey =
  | "hook"
  | "retention"
  | "emotion"
  | "clarity"
  | "trendSignals";

export interface DemoScoreBreakdown {
  hook: number;
  retention: number;
  emotion: number;
  clarity: number;
  trendSignals: number;
}

export interface DemoCaptionCue {
  id: string;
  startOffsetSec: number;
  endOffsetSec: number;
  speaker: string;
  text: string;
  highlightPhrase?: string;
}

export interface DemoClipPreview {
  aspectRatio: "9:16";
  resolutionLabel: string;
  captionStyleLabel: string;
  hookOverlay: string;
  speakerLabel: string;
  backdropTheme: "studio" | "desk" | "stream";
  durationSec: number;
  cues: readonly DemoCaptionCue[];
}

export interface DemoMoment {
  id: string;
  rank: number;
  title: string;
  startSec: number;
  endSec: number;
  timestampLabel: string;
  predictedLengthLabel: string;
  summary: string;
  oneLineReason: string;
  whyThisClipWorks: string;
  overallScore: number;
  strengthLabel: "Strong" | "Medium";
  subScores: DemoScoreBreakdown;
  clipPreview: DemoClipPreview;
}

export interface LandingDemoSample {
  id: DemoSampleFormat;
  formatLabel: string;
  sampleBadgeLabel: string;
  rightsNotice: string;
  title: string;
  workspaceContext: string;
  durationSec: number;
  durationLabel: string;
  clipTypeLabel: string;
  moments: readonly DemoMoment[];
}

export const SCORE_FACTOR_LABELS: readonly { key: ScoreFactorKey; label: string }[] = [
  { key: "hook", label: "Hook" },
  { key: "retention", label: "Retention" },
  { key: "emotion", label: "Emotion" },
  { key: "clarity", label: "Clarity" },
  { key: "trendSignals", label: "Trend signals" }
] as const;

export const LANDING_DEMO_SAMPLES: readonly LandingDemoSample[] = [
  {
    id: "podcast",
    formatLabel: "Podcast",
    sampleBadgeLabel: "Sample video · Podcast",
    rightsNotice: "Rights-cleared Virality Studio sample fixture",
    title: "Builder Roundtable Ep. 18 — Cutting Podcast Fluff",
    workspaceContext: "Workspace: Studio North · Viral Clips · 9:16",
    durationSec: 2700,
    durationLabel: "45:00",
    clipTypeLabel: "Viral Clips",
    moments: [
      {
        id: "podcast-m1",
        rank: 1,
        title: "Why the first 3 seconds decide whether a clip holds",
        startSec: 258,
        endSec: 294,
        timestampLabel: "04:18 – 04:54",
        predictedLengthLabel: "36s",
        summary:
          "Host breaks down why cutting warm-up banter raises average short-form completion across client channels.",
        oneLineReason: "Opens with a concrete stake and closes on a repeatable rule.",
        whyThisClipWorks:
          "Starts mid-claim with zero intro throat-clearing, pairs a clear before/after contrast in seconds 8–22, and ends on a self-contained takeaway.",
        overallScore: 93,
        strengthLabel: "Strong",
        subScores: {
          hook: 95,
          retention: 92,
          emotion: 88,
          clarity: 96,
          trendSignals: 90
        },
        clipPreview: {
          aspectRatio: "9:16",
          resolutionLabel: "1080p · Ready to approve",
          captionStyleLabel: "Bold Lime Highlight",
          hookOverlay: "Cut the first 12 seconds of setup",
          speakerLabel: "Devon Patel · Host",
          backdropTheme: "studio",
          durationSec: 36,
          cues: [
            {
              id: "pod-m1-c1",
              startOffsetSec: 0,
              endOffsetSec: 9,
              speaker: "Devon",
              text: "Most podcast clips fail before the guest even finishes their setup.",
              highlightPhrase: "fail before the guest"
            },
            {
              id: "pod-m1-c2",
              startOffsetSec: 9,
              endOffsetSec: 20,
              speaker: "Devon",
              text: "Start directly on the disagreement, then backfill context in one sentence.",
              highlightPhrase: "directly on the disagreement"
            },
            {
              id: "pod-m1-c3",
              startOffsetSec: 20,
              endOffsetSec: 36,
              speaker: "Devon",
              text: "That single edit turns a 45-minute episode into three clips worth approving.",
              highlightPhrase: "worth approving"
            }
          ]
        }
      },
      {
        id: "podcast-m2",
        rank: 2,
        title: "The two-bucket rule for multi-client brand presets",
        startSec: 980,
        endSec: 1022,
        timestampLabel: "16:20 – 17:02",
        predictedLengthLabel: "42s",
        summary:
          "Explains separating caption fonts, safe margins, and destination accounts per creator workspace.",
        oneLineReason: "Numbered framework keeps retention steady through the payoff.",
        whyThisClipWorks:
          "High clarity for agency clippers—speaks to an immediate workflow pain and lands cleanly without needing earlier episode context.",
        overallScore: 88,
        strengthLabel: "Strong",
        subScores: {
          hook: 86,
          retention: 90,
          emotion: 82,
          clarity: 93,
          trendSignals: 87
        },
        clipPreview: {
          aspectRatio: "9:16",
          resolutionLabel: "1080p · Ready to approve",
          captionStyleLabel: "Bold Lime Highlight",
          hookOverlay: "Never mix client styles again",
          speakerLabel: "Devon Patel · Host",
          backdropTheme: "studio",
          durationSec: 42,
          cues: [
            {
              id: "pod-m2-c1",
              startOffsetSec: 0,
              endOffsetSec: 14,
              speaker: "Devon",
              text: "If you clip for four creators, your biggest risk isn't editing speed.",
              highlightPhrase: "isn't editing speed"
            },
            {
              id: "pod-m2-c2",
              startOffsetSec: 14,
              endOffsetSec: 28,
              speaker: "Devon",
              text: "It's shipping Client A's captions onto Client B's Shorts channel.",
              highlightPhrase: "Client B's Shorts"
            },
            {
              id: "pod-m2-c3",
              startOffsetSec: 28,
              endOffsetSec: 42,
              speaker: "Devon",
              text: "Lock each workspace to its own look and destination label upfront.",
              highlightPhrase: "destination label"
            }
          ]
        }
      },
      {
        id: "podcast-m3",
        rank: 3,
        title: "Why 12 sharp clips beat 50 padded exports",
        startSec: 1945,
        endSec: 1979,
        timestampLabel: "32:25 – 32:59",
        predictedLengthLabel: "34s",
        summary:
          "Breaks down why dumping weak filler clips slows human review and burns publishing momentum.",
        oneLineReason: "Strong conviction and concise runtime with clean ending.",
        whyThisClipWorks:
          "Contrarian stance in the opening line holds attention, and vocal conviction boosts emotion and clarity scores.",
        overallScore: 83,
        strengthLabel: "Strong",
        subScores: {
          hook: 84,
          retention: 82,
          emotion: 86,
          clarity: 85,
          trendSignals: 79
        },
        clipPreview: {
          aspectRatio: "9:16",
          resolutionLabel: "1080p · Ready to approve",
          captionStyleLabel: "Bold Lime Highlight",
          hookOverlay: "Stop padding weak clip lists",
          speakerLabel: "Devon Patel · Host",
          backdropTheme: "studio",
          durationSec: 34,
          cues: [
            {
              id: "pod-m3-c1",
              startOffsetSec: 0,
              endOffsetSec: 12,
              speaker: "Devon",
              text: "Nobody wants fifty mediocre clips sitting in an approval folder.",
              highlightPhrase: "fifty mediocre clips"
            },
            {
              id: "pod-m3-c2",
              startOffsetSec: 12,
              endOffsetSec: 24,
              speaker: "Devon",
              text: "Give a creator twelve strong candidates and approval takes five minutes.",
              highlightPhrase: "twelve strong candidates"
            },
            {
              id: "pod-m3-c3",
              startOffsetSec: 24,
              endOffsetSec: 34,
              speaker: "Devon",
              text: "Quality ceiling is a feature, not a limitation.",
              highlightPhrase: "Quality ceiling"
            }
          ]
        }
      }
    ]
  },
  {
    id: "interview",
    formatLabel: "Interview",
    sampleBadgeLabel: "Sample video · Interview",
    rightsNotice: "Rights-cleared Virality Studio sample fixture",
    title: "Founder Desk Interview — Shipping Under Tight Margins",
    workspaceContext: "Workspace: Clara Vance · Topic Clips · 9:16",
    durationSec: 2160,
    durationLabel: "36:00",
    clipTypeLabel: "Topic Clips",
    moments: [
      {
        id: "interview-m1",
        rank: 1,
        title: "The pricing mistake that stalled our second year",
        startSec: 312,
        endSec: 353,
        timestampLabel: "05:12 – 05:53",
        predictedLengthLabel: "41s",
        summary:
          "Guest shares the exact moment usage-based billing mismatch forced a full pricing reset.",
        oneLineReason: "Candid admission paired with concrete numbers and resolution.",
        whyThisClipWorks:
          "Direct personal story with a clear turning point at second 15; stands completely alone without interviewer setup.",
        overallScore: 91,
        strengthLabel: "Strong",
        subScores: {
          hook: 90,
          retention: 91,
          emotion: 92,
          clarity: 94,
          trendSignals: 88
        },
        clipPreview: {
          aspectRatio: "9:16",
          resolutionLabel: "1080p · Ready to approve",
          captionStyleLabel: "High-Contrast Broadcast",
          hookOverlay: "The pricing mistake we fixed late",
          speakerLabel: "Clara Vance · Guest",
          backdropTheme: "desk",
          durationSec: 41,
          cues: [
            {
              id: "int-m1-c1",
              startOffsetSec: 0,
              endOffsetSec: 13,
              speaker: "Clara",
              text: "We were charging per output even though compute scaled with input length.",
              highlightPhrase: "input length"
            },
            {
              id: "int-m1-c2",
              startOffsetSec: 13,
              endOffsetSec: 27,
              speaker: "Clara",
              text: "Once we priced by source minutes, customers stopped guessing their bill.",
              highlightPhrase: "source minutes"
            },
            {
              id: "int-m1-c3",
              startOffsetSec: 27,
              endOffsetSec: 41,
              speaker: "Clara",
              text: "Transparency upfront beats every clever discount you can run.",
              highlightPhrase: "Transparency upfront"
            }
          ]
        }
      },
      {
        id: "interview-m2",
        rank: 2,
        title: "How we decide when to cut an unscripted tangent",
        startSec: 1090,
        endSec: 1126,
        timestampLabel: "18:10 – 18:46",
        predictedLengthLabel: "36s",
        summary:
          "Explains the self-containment test used before approving any interview excerpt.",
        oneLineReason: "Crisp 3-question test gives high standalone clarity.",
        whyThisClipWorks:
          "Actionable checklist structure boosts mid-clip retention and works well for founder/operator short-form feeds.",
        overallScore: 86,
        strengthLabel: "Strong",
        subScores: {
          hook: 85,
          retention: 87,
          emotion: 79,
          clarity: 92,
          trendSignals: 85
        },
        clipPreview: {
          aspectRatio: "9:16",
          resolutionLabel: "1080p · Ready to approve",
          captionStyleLabel: "High-Contrast Broadcast",
          hookOverlay: "The 3-question clip check",
          speakerLabel: "Clara Vance · Guest",
          backdropTheme: "desk",
          durationSec: 36,
          cues: [
            {
              id: "int-m2-c1",
              startOffsetSec: 0,
              endOffsetSec: 12,
              speaker: "Clara",
              text: "If a stranger needs the interviewer's question to care, cut it.",
              highlightPhrase: "needs the interviewer's question"
            },
            {
              id: "int-m2-c2",
              startOffsetSec: 12,
              endOffsetSec: 24,
              speaker: "Clara",
              text: "Every clip has to earn its own beginning, tension, and landing.",
              highlightPhrase: "beginning, tension, and landing"
            },
            {
              id: "int-m2-c3",
              startOffsetSec: 24,
              endOffsetSec: 36,
              speaker: "Clara",
              text: "That filter saves hours of polishing moments that never stood alone.",
              highlightPhrase: "never stood alone"
            }
          ]
        }
      },
      {
        id: "interview-m3",
        rank: 3,
        title: "Why human approval still beats blind auto-posting",
        startSec: 1715,
        endSec: 1748,
        timestampLabel: "28:35 – 29:08",
        predictedLengthLabel: "33s",
        summary:
          "Discusses why tone checks and client sign-off protect creator trust.",
        oneLineReason: "Clear stance with balanced pacing and strong vocal emphasis.",
        whyThisClipWorks:
          "Frames automation vs human judgment clearly without hype, resonating strongly with agency teams.",
        overallScore: 80,
        strengthLabel: "Strong",
        subScores: {
          hook: 81,
          retention: 79,
          emotion: 83,
          clarity: 84,
          trendSignals: 76
        },
        clipPreview: {
          aspectRatio: "9:16",
          resolutionLabel: "1080p · Ready to approve",
          captionStyleLabel: "High-Contrast Broadcast",
          hookOverlay: "Automate discovery, not sign-off",
          speakerLabel: "Clara Vance · Guest",
          backdropTheme: "desk",
          durationSec: 33,
          cues: [
            {
              id: "int-m3-c1",
              startOffsetSec: 0,
              endOffsetSec: 11,
              speaker: "Clara",
              text: "Never hand final publishing keys to a blind batch script.",
              highlightPhrase: "final publishing keys"
            },
            {
              id: "int-m3-c2",
              startOffsetSec: 11,
              endOffsetSec: 22,
              speaker: "Clara",
              text: "Let software surface the best moments, then let a human approve.",
              highlightPhrase: "let a human approve"
            },
            {
              id: "int-m3-c3",
              startOffsetSec: 22,
              endOffsetSec: 33,
              speaker: "Clara",
              text: "One off-brand clip costs way more than ten seconds of review.",
              highlightPhrase: "ten seconds of review"
            }
          ]
        }
      }
    ]
  },
  {
    id: "stream",
    formatLabel: "Stream",
    sampleBadgeLabel: "Sample video · Stream",
    rightsNotice: "Rights-cleared Virality Studio sample fixture",
    title: "Live Design & Build Stream — 90m VOD Review",
    workspaceContext: "Workspace: Leo Park Live · Memorable Phrases · 9:16",
    durationSec: 5400,
    durationLabel: "1:30:00",
    clipTypeLabel: "Memorable Phrases",
    moments: [
      {
        id: "stream-m1",
        rank: 1,
        title: "Catching the layout bug live in front of chat",
        startSec: 1140,
        endSec: 1168,
        timestampLabel: "19:00 – 19:28",
        predictedLengthLabel: "28s",
        summary:
          "Streamer spots a hidden responsive break during a live teardown and turns it into a crisp rule.",
        oneLineReason: "Instant reaction hook with tight 28-second arc and payoff.",
        whyThisClipWorks:
          "High vocal energy in the opening 2 seconds captures stream spontaneity while staying focused on one concrete visual fix.",
        overallScore: 90,
        strengthLabel: "Strong",
        subScores: {
          hook: 93,
          retention: 89,
          emotion: 94,
          clarity: 86,
          trendSignals: 88
        },
        clipPreview: {
          aspectRatio: "9:16",
          resolutionLabel: "1080p · Ready to approve",
          captionStyleLabel: "Boxed Word Pop",
          hookOverlay: "Wait—check mobile width first",
          speakerLabel: "Leo Park · Live Stream",
          backdropTheme: "stream",
          durationSec: 28,
          cues: [
            {
              id: "str-m1-c1",
              startOffsetSec: 0,
              endOffsetSec: 9,
              speaker: "Leo",
              text: "Hold on—look what happens the second we drop this panel to 375 pixels.",
              highlightPhrase: "375 pixels"
            },
            {
              id: "str-m1-c2",
              startOffsetSec: 9,
              endOffsetSec: 19,
              speaker: "Leo",
              text: "That horizontal scroll right there is why half your mobile visitors bounce.",
              highlightPhrase: "horizontal scroll"
            },
            {
              id: "str-m1-c3",
              startOffsetSec: 19,
              endOffsetSec: 28,
              speaker: "Leo",
              text: "One minmax grid fix, zero overflow, ship it.",
              highlightPhrase: "zero overflow"
            }
          ]
        }
      },
      {
        id: "stream-m2",
        rank: 2,
        title: "Why scrubbing a 90-minute VOD ruins clipping flow",
        startSec: 2820,
        endSec: 2855,
        timestampLabel: "47:00 – 47:35",
        predictedLengthLabel: "35s",
        summary:
          "Answers a viewer question about finding quotable moments inside long livestreams.",
        oneLineReason: "Relatable Q&A exchange with punchy, quotable phrasing.",
        whyThisClipWorks:
          "Viewer prompt provides instant context in 3 seconds, followed by an energetic explanation with strong retention.",
        overallScore: 85,
        strengthLabel: "Strong",
        subScores: {
          hook: 86,
          retention: 84,
          emotion: 88,
          clarity: 87,
          trendSignals: 81
        },
        clipPreview: {
          aspectRatio: "9:16",
          resolutionLabel: "1080p · Ready to approve",
          captionStyleLabel: "Boxed Word Pop",
          hookOverlay: "Stop scrubbing 90-minute VODs",
          speakerLabel: "Leo Park · Live Stream",
          backdropTheme: "stream",
          durationSec: 35,
          cues: [
            {
              id: "str-m2-c1",
              startOffsetSec: 0,
              endOffsetSec: 12,
              speaker: "Leo",
              text: "Chat asks how I pull clips from ninety-minute streams without losing my evening.",
              highlightPhrase: "without losing my evening"
            },
            {
              id: "str-m2-c2",
              startOffsetSec: 12,
              endOffsetSec: 24,
              speaker: "Leo",
              text: "I never scrub at 2x speed anymore—I jump straight to ranked timestamps.",
              highlightPhrase: "ranked timestamps"
            },
            {
              id: "str-m2-c3",
              startOffsetSec: 24,
              endOffsetSec: 35,
              speaker: "Leo",
              text: "Five minutes reviewing the top three moments beats an hour of timeline hunting.",
              highlightPhrase: "top three moments"
            }
          ]
        }
      },
      {
        id: "stream-m3",
        rank: 3,
        title: "One clean caption rule for fast-talking streams",
        startSec: 4380,
        endSec: 4411,
        timestampLabel: "1:13:00 – 1:13:31",
        predictedLengthLabel: "31s",
        summary:
          "Demonstrates why two-line high-contrast captions outperform rapid single-word flashes.",
        oneLineReason: "Clear visual tip with immediate before/after takeaway.",
        whyThisClipWorks:
          "Strong clarity and practical framing make this easy to digest for viewers scrolling on mute.",
        overallScore: 79,
        strengthLabel: "Medium",
        subScores: {
          hook: 78,
          retention: 80,
          emotion: 76,
          clarity: 86,
          trendSignals: 75
        },
        clipPreview: {
          aspectRatio: "9:16",
          resolutionLabel: "1080p · Ready to approve",
          captionStyleLabel: "Boxed Word Pop",
          hookOverlay: "Readable captions on mute",
          speakerLabel: "Leo Park · Live Stream",
          backdropTheme: "stream",
          durationSec: 31,
          cues: [
            {
              id: "str-m3-c1",
              startOffsetSec: 0,
              endOffsetSec: 11,
              speaker: "Leo",
              text: "When you talk fast on stream, single-word strobe captions become unreadable.",
              highlightPhrase: "single-word strobe"
            },
            {
              id: "str-m3-c2",
              startOffsetSec: 11,
              endOffsetSec: 21,
              speaker: "Leo",
              text: "Keep two clean lines locked in the lower safe zone and highlight one key phrase.",
              highlightPhrase: "two clean lines"
            },
            {
              id: "str-m3-c3",
              startOffsetSec: 21,
              endOffsetSec: 31,
              speaker: "Leo",
              text: "Viewers stay with the story instead of fighting the text.",
              highlightPhrase: "stay with the story"
            }
          ]
        }
      }
    ]
  }
] as const;

export function getDemoSampleById(id: string): LandingDemoSample {
  return (
    LANDING_DEMO_SAMPLES.find((sample) => sample.id === id) ??
    LANDING_DEMO_SAMPLES[0]!
  );
}

export function getDemoMomentById(
  sample: LandingDemoSample,
  momentId?: string | null
): DemoMoment {
  if (momentId) {
    const matched = sample.moments.find((moment) => moment.id === momentId);
    if (matched) {
      return matched;
    }
  }
  return sample.moments[0]!;
}

export function getTimelineMarkerStyle(
  moment: DemoMoment,
  totalDurationSec: number
): { leftPct: number; widthPct: number } {
  if (totalDurationSec <= 0) {
    return { leftPct: 0, widthPct: 6 };
  }
  const rawLeft = (moment.startSec / totalDurationSec) * 100;
  const rawWidth = ((moment.endSec - moment.startSec) / totalDurationSec) * 100;
  const widthPct = Math.max(4, Math.min(25, Number(rawWidth.toFixed(2))));
  const leftPct = Math.max(1, Math.min(100 - widthPct - 1, Number(rawLeft.toFixed(2))));
  return { leftPct, widthPct };
}

export function getActiveCueAtTime(
  cues: readonly DemoCaptionCue[],
  elapsedSec: number
): DemoCaptionCue {
  if (cues.length === 0) {
    return {
      id: "empty",
      startOffsetSec: 0,
      endOffsetSec: 1,
      speaker: "",
      text: ""
    };
  }
  const safeTime = Math.max(0, elapsedSec);
  const found = cues.find(
    (cue) => safeTime >= cue.startOffsetSec && safeTime < cue.endOffsetSec
  );
  return found ?? cues[cues.length - 1]!;
}

export function formatClipClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}
