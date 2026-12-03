import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  InHouseInnertubeProvider,
  parseTimedtextWithWords,
  parseTimedtextXml,
} from "../src/caption/providers/innertube-android.ts";
import type { CaptionProvider } from "../src/caption/providers/port.ts";
import { CaptionService } from "../src/caption/service.ts";
import { InvalidVideoUrlError, type CaptionTimeline, type VideoId } from "../src/caption/types.ts";
import { parseVideoId } from "../src/caption/video-id.ts";
import { TelemetryCollector } from "../src/telemetry/collector.ts";

describe("parseVideoId", () => {
  it("parses standard watch, short, embed, and raw IDs", () => {
    assert.equal(parseVideoId("https://www.youtube.com/watch?v=3FGRgi9QxwY"), "3FGRgi9QxwY");
    assert.equal(parseVideoId("https://youtu.be/3FGRgi9QxwY?t=42"), "3FGRgi9QxwY");
    assert.equal(parseVideoId("https://www.youtube.com/shorts/3FGRgi9QxwY"), "3FGRgi9QxwY");
    assert.equal(parseVideoId("https://www.youtube.com/embed/3FGRgi9QxwY"), "3FGRgi9QxwY");
    assert.equal(parseVideoId("3FGRgi9QxwY"), "3FGRgi9QxwY");
  });

  it("throws InvalidVideoUrlError on malformed input", () => {
    assert.throws(() => parseVideoId("https://example.com/watch?v=3FGRgi9QxwY"), InvalidVideoUrlError);
    assert.throws(() => parseVideoId("not-a-valid-id"), InvalidVideoUrlError);
  });
});

describe("parseTimedtextXml", () => {
  it("parses srv3 <p t d> format and decodes entities", () => {
    const xml = `<timedtext><body><p t="1200" d="2500">Hello &amp; welcome&#39;s</p><p t="4000" d="1500">Next line</p></body></timedtext>`;
    const cues = parseTimedtextXml(xml);
    assert.deepEqual(cues, [
      { text: "Hello & welcome's", startMs: 1200, endMs: 3700 },
      { text: "Next line", startMs: 4000, endMs: 5500 },
    ]);
  });

  it("parses standard <text start dur> format into integer ms", () => {
    const xml = `<transcript><text start="1.25" dur="2.5">First &quot;quote&quot;</text></transcript>`;
    const cues = parseTimedtextXml(xml);
    assert.deepEqual(cues, [{ text: 'First "quote"', startMs: 1250, endMs: 3750 }]);
  });

  it("splits srv3 <s> word tokens on sentence boundaries, drops non-speech markers, and clamps overlapping blocks", () => {
    const xml = `
      <timedtext format="3">
        <body>
          <p t="1000" d="4500" w="1"><s ac="0">Keep</s><s t="300"> going</s><s t="600"> on.</s><s t="1100"> But</s><s t="1400"> this</s><s t="1700"> also</s></p>
          <p t="2750" d="10" w="1" a="1">\n</p>
          <p t="2800" d="3500" w="1"><s ac="0"> [music]</s><s t="200"> works &amp;</s><s t="500"> [Applause]</s><s t="800"> wins!</s></p>
          <p t="6400" d="3000" w="1"><s ac="0">Pause</s><s t="1100"> [laughter]</s><s t="1400"> break</s></p>
        </body>
      </timedtext>
    `;

    const cues = parseTimedtextXml(xml);

    assert.deepEqual(cues, [
      { text: "Keep going on.", startMs: 1000, endMs: 2100 },
      { text: "But this also works & wins!", startMs: 2100, endMs: 6300 },
      { text: "Pause", startMs: 6400, endMs: 7800 },
      { text: "break", startMs: 7800, endMs: 9400 },
    ]);

    for (let i = 1; i < cues.length; i++) {
      assert.ok(
        cues[i - 1]!.endMs <= cues[i]!.startMs,
        `Expected non-overlapping cues: ${cues[i - 1]!.endMs} <= ${cues[i]!.startMs}`,
      );
    }
  });

  it("returns empty array when srv3 word tokens contain only non-speech markers", () => {
    const xml = `<timedtext><body><p t="0" d="2000"><s>[Music]</s><s t="500"> ♪ </s></p></body></timedtext>`;
    assert.deepEqual(parseTimedtextXml(xml), []);
  });

  it("never produces overlapping cues even with tight word gaps under 50ms", () => {
    const xml = `<timedtext><body><p t="100" d="1000"><s>Wait.</s><s t="25"> Go!</s></p></body></timedtext>`;
    const cues = parseTimedtextXml(xml);
    assert.equal(cues.length, 2);
    assert.ok(cues[0]!.endMs > cues[0]!.startMs);
    assert.ok(cues[0]!.endMs <= cues[1]!.startMs);
  });

  it("caps cue spans on continuous unpunctuated srv3 word streams so downstream segmenters still find clips", () => {
    const paragraphs: string[] = [];
    for (let p = 0; p < 18; p++) {
      const startMs = p * 5000;
      const words: string[] = [];
      for (let w = 0; w < 10; w++) {
        words.push(`<s t="${w * 500}">word${p * 10 + w}</s>`);
      }
      paragraphs.push(`<p t="${startMs}" d="5500">${words.join("")}</p>`);
    }
    const xml = `<timedtext><body>${paragraphs.join("")}</body></timedtext>`;
    const cues = parseTimedtextXml(xml);

    assert.ok(cues.length >= 10, `Expected unpunctuated 90s stream to split into >=10 cues, got ${cues.length}`);
    for (let i = 0; i < cues.length; i++) {
      assert.ok(cues[i]!.endMs - cues[i]!.startMs <= 11_000);
      if (i > 0) {
        assert.ok(cues[i - 1]!.endMs <= cues[i]!.startMs);
      }
    }
  });
});

describe("parseTimedtextWithWords", () => {
  it("extracts single-word non-overlapping words from srv3 <s> tokens while keeping sentence cues", () => {
    const xml = `
      <timedtext format="3">
        <body>
          <p t="1000" d="4500"><s ac="0">Keep</s><s t="300"> going</s><s t="600"> on.</s><s t="1100"> But</s><s t="1400"> this</s><s t="1700"> also</s></p>
          <p t="2800" d="3500"><s ac="0"> [music]</s><s t="200"> works &amp;</s><s t="500"> [Applause]</s><s t="800"> wins!</s></p>
          <p t="6400" d="3000"><s ac="0">Pause</s><s t="1100"> [laughter]</s><s t="1400"> break</s></p>
        </body>
      </timedtext>
    `;

    const { cues, words } = parseTimedtextWithWords(xml);

    assert.deepEqual(cues, parseTimedtextXml(xml));
    assert.deepEqual(
      words.map((w) => w.text),
      ["Keep", "going", "on.", "But", "this", "also", "works", "&", "wins!", "Pause", "break"],
    );

    for (let i = 0; i < words.length; i++) {
      const word = words[i]!;
      assert.ok(!/\s/.test(word.text), `Expected single word token, got "${word.text}"`);
      assert.ok(word.startMs < word.endMs, `Expected startMs < endMs for ${word.text}`);
      if (i > 0) {
        assert.ok(
          words[i - 1]!.endMs <= word.startMs,
          `Expected non-overlapping words: ${words[i - 1]!.endMs} <= ${word.startMs}`,
        );
      }
    }
    assert.equal(words[8]!.endMs, 6300);
    assert.equal(words[9]!.startMs, 6400);
  });

  it("clamps tight multi-word and colliding <s> tokens so startMs < endMs <= nextWord.startMs", () => {
    const xml = `
      <timedtext format="3">
        <body>
          <p t="100" d="1000"><s>Wait.</s><s t="25"> Go right now!</s><s t="30"> Fast</s></p>
          <p t="100" d="500"><s>Collision</s></p>
        </body>
      </timedtext>
    `;

    const { cues, words } = parseTimedtextWithWords(xml);
    assert.deepEqual(cues, parseTimedtextXml(xml));
    assert.deepEqual(
      words.map((w) => w.text),
      ["Wait.", "Collision", "Go", "right", "now!", "Fast"],
    );

    for (let i = 0; i < words.length; i++) {
      const word = words[i]!;
      assert.ok(word.startMs < word.endMs);
      if (i > 0) {
        assert.ok(words[i - 1]!.endMs <= word.startMs);
      }
    }
  });

  it("returns empty words array for non-srv3-word timedtext formats", () => {
    const srv3Plain = `<timedtext><body><p t="1200" d="2500">Hello world</p></body></timedtext>`;
    const standardXml = `<transcript><text start="1.25" dur="2.5">First quote</text></transcript>`;

    const plainResult = parseTimedtextWithWords(srv3Plain);
    assert.deepEqual(plainResult.cues, [{ text: "Hello world", startMs: 1200, endMs: 3700 }]);
    assert.deepEqual(plainResult.words, []);

    const standardResult = parseTimedtextWithWords(standardXml);
    assert.deepEqual(standardResult.cues, [{ text: "First quote", startMs: 1250, endMs: 3750 }]);
    assert.deepEqual(standardResult.words, []);
  });
});

describe("CaptionService", () => {
  it("caches timelines by (videoId, language)", async () => {
    let calls = 0;
    const stubProvider: CaptionProvider = {
      name: "stub",
      async fetch(videoId: VideoId, language: string): Promise<CaptionTimeline> {
        calls++;
        return {
          videoId,
          language,
          isAutoGenerated: false,
          cues: [{ text: "Test cue", startMs: 0, endMs: 1000 }],
        };
      },
    };

    const service = new CaptionService(stubProvider);
    const first = await service.getCaptions("https://www.youtube.com/watch?v=3FGRgi9QxwY");
    const second = await service.getCaptions("3FGRgi9QxwY");

    assert.equal(calls, 1);
    assert.equal(first, second);
  });

  it("records caption.parseVideoId and caption.cacheLookup into TelemetryScope", async () => {
    const stubProvider: CaptionProvider = {
      name: "stub",
      async fetch(videoId: VideoId, language: string): Promise<CaptionTimeline> {
        return {
          videoId,
          language,
          isAutoGenerated: false,
          cues: [{ text: "Cue", startMs: 0, endMs: 500 }],
        };
      },
    };

    const collector = new TelemetryCollector("3FGRgi9QxwY");
    const service = new CaptionService(stubProvider);
    await service.getCaptions("3FGRgi9QxwY", { telemetry: collector.scope() });
    await service.getCaptions("3FGRgi9QxwY", { telemetry: collector.scope() });

    const telemetry = collector.summarize();
    const fnNames = telemetry.functions.map((f) => f.fn);
    assert.deepEqual(fnNames, [
      "caption.parseVideoId",
      "caption.cacheLookup",
      "caption.parseVideoId",
      "caption.cacheLookup",
    ]);
  });
});

describe("InHouseInnertubeProvider telemetry", () => {
  it("records fine-grained innertube function timings via TelemetryScope", async () => {
    const originalFetch = globalThis.fetch;
    let callIdx = 0;
    const mockFetch: typeof fetch = async () => {
      callIdx++;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  {
                    baseUrl: "https://www.youtube.com/api/timedtext?v=3FGRgi9QxwY&fmt=srv3",
                    languageCode: "en",
                    kind: "asr",
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        `<timedtext><body><p t="0" d="1000"><s>Hello</s><s t="200"> world.</s></p></body></timedtext>`,
        { status: 200, headers: { "Content-Type": "text/xml" } },
      );
    };
    globalThis.fetch = mockFetch;

    try {
      const provider = new InHouseInnertubeProvider();
      const collector = new TelemetryCollector("3FGRgi9QxwY");
      const videoId = parseVideoId("3FGRgi9QxwY");
      const timeline = await provider.fetch(videoId, "en", collector.scope());

      assert.equal(timeline.isAutoGenerated, true);
      assert.deepEqual(timeline.cues, [{ text: "Hello world.", startMs: 0, endMs: 1000 }]);
      assert.deepEqual(timeline.words, [
        { text: "Hello", startMs: 0, endMs: 200 },
        { text: "world.", startMs: 200, endMs: 1000 },
      ]);

      const telemetry = collector.summarize();
      assert.deepEqual(
        telemetry.functions.map((f) => f.fn),
        [
          "innertube.playerRequest",
          "innertube.extractAndSelectTrack",
          "innertube.timedtextDownload",
          "innertube.parseTimedtextXml",
        ],
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("omits timeline.words when timedtext has no <s> word tokens", async () => {
    const originalFetch = globalThis.fetch;
    let callIdx = 0;
    globalThis.fetch = async () => {
      callIdx++;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  {
                    baseUrl: "https://www.youtube.com/api/timedtext?v=3FGRgi9QxwY",
                    languageCode: "en",
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        `<transcript><text start="0.5" dur="1.5">Plain sentence cue</text></transcript>`,
        { status: 200, headers: { "Content-Type": "text/xml" } },
      );
    };

    try {
      const provider = new InHouseInnertubeProvider();
      const timeline = await provider.fetch(parseVideoId("3FGRgi9QxwY"), "en");
      assert.deepEqual(timeline.cues, [{ text: "Plain sentence cue", startMs: 500, endMs: 2000 }]);
      assert.equal(timeline.words, undefined);
      assert.equal("words" in timeline, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("TelemetryCollector sub-ms functions and summary", () => {
  it("aggregates functionSummary grouped by (stage, fn) sorted by totalMs desc and tracks errors", async () => {
    const collector = new TelemetryCollector("3FGRgi9QxwY");
    const scope = collector.scope();

    await collector.measure("caption.fetch", { fn: "stage.captionFetch" }, async () => {
      scope.measureSync("caption.fetch", "fastSync", () => 1 + 1);
      scope.measureSync("caption.fetch", "fastSync", () => 2 + 2);
      await scope.measure("caption.fetch", "slowAsync", async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
      });
    });

    await assert.rejects(
      () =>
        scope.measure("clip.cut", "failingStep", async () => {
          throw new Error("boom");
        }),
      /boom/,
    );

    const summary = collector.summarize();
    assert.ok(summary.totalMs >= summary.captionFetchMs);
    assert.equal(summary.functions.length, 5);

    const errorMetric = summary.functions.find((m) => m.fn === "failingStep");
    assert.equal(errorMetric?.status, "error");
    assert.equal(errorMetric?.stage, "clip.cut");

    const fastGroup = summary.functionSummary.find((g) => g.fn === "fastSync");
    assert.ok(fastGroup);
    assert.equal(fastGroup.calls, 2);
    assert.equal(fastGroup.stage, "caption.fetch");
    assert.ok(fastGroup.minMs <= fastGroup.avgMs && fastGroup.avgMs <= fastGroup.maxMs);
    assert.ok(fastGroup.pctOfTotal >= 0);

    for (let i = 1; i < summary.functionSummary.length; i++) {
      assert.ok(
        summary.functionSummary[i - 1]!.totalMs >= summary.functionSummary[i]!.totalMs,
        "Expected functionSummary sorted by totalMs descending",
      );
    }
  });
});
