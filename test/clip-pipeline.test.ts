import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { after, describe, it } from "node:test";
import { promisify } from "node:util";
import { parseTimedtextWithWords } from "../src/caption/providers/innertube-android.ts";
import type { CaptionProvider } from "../src/caption/providers/port.ts";
import { CaptionService } from "../src/caption/service.ts";
import type { CaptionCue, CaptionTimeline, VideoId } from "../src/caption/types.ts";
import { parseVideoId } from "../src/caption/video-id.ts";
import {
  normalizeOverlayCues,
  renderCaptionOverlayPlan,
} from "../src/clip/cutter/caption-burn.ts";
import {
  FfmpegVideoCutter,
  VideoCutError,
} from "../src/clip/cutter/ffmpeg.ts";
import { buildClipSrt, buildClipVtt } from "../src/clip/cutter/srt.ts";
import { FfmpegSilenceBoundaryRefiner } from "../src/clip/refiner/ffmpeg-silence.ts";
import { PauseSemanticSegmenter } from "../src/clip/segmenter/pause-semantic.ts";
import { ClipService } from "../src/clip/service.ts";
import { createClipId, type ClipProposal } from "../src/clip/types.ts";
import { probeDurationMs, probeVideoStream } from "../src/media/ffprobe.ts";
import { MediaAcquisitionError, type MediaAsset, type MediaProvider } from "../src/media/port.ts";
import {
  YouTubeYtDlpMediaProvider,
  resolveYtDlpCommand,
} from "../src/media/youtube-ytdlp.ts";
import { InMemoryTelemetrySink, TelemetryCollector } from "../src/telemetry/collector.ts";

const execFileAsync = promisify(execFile);

async function probeStreams(filePath: string): Promise<Array<{ codec_type: string; codec_name: string }>> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "stream=codec_type,codec_name",
    "-of",
    "json",
    filePath,
  ]);
  const parsed = JSON.parse(stdout) as { streams: Array<{ codec_type: string; codec_name: string }> };
  return parsed.streams;
}

function parseTimestampMs(raw: string): number {
  const match = /^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/.exec(raw.trim());
  assert.ok(match, `Invalid subtitle timestamp: "${raw}"`);
  const hours = Number.parseInt(match[1]!, 10);
  const minutes = Number.parseInt(match[2]!, 10);
  const seconds = Number.parseInt(match[3]!, 10);
  const millis = Number.parseInt(match[4]!, 10);
  return hours * 3_600_000 + minutes * 60_000 + seconds * 1_000 + millis;
}

function parseSubtitleBlocks(content: string, format: "srt" | "vtt"): CaptionCue[] {
  const normalized = content.replace(/\r\n/g, "\n").trim();
  if (normalized.length === 0) return [];

  let body = normalized;
  if (format === "vtt") {
    assert.ok(normalized.startsWith("WEBVTT"), `Missing WEBVTT header:\n${content}`);
    body = normalized.replace(/^WEBVTT\s*/, "").trim();
  }
  if (body.length === 0) return [];

  const blocks = body.split(/\n{2,}/);
  return blocks.map((block) => {
    const lines = block.split("\n").map((line) => line.trimEnd());
    const timingIdx = format === "srt" ? 1 : 0;
    const timingLine = lines[timingIdx];
    assert.ok(timingLine, `Missing timing line in ${format} block:\n${block}`);
    const arrowIdx = timingLine.indexOf(" --> ");
    assert.notEqual(arrowIdx, -1, `Expected --> in ${format} timing line: ${timingLine}`);
    const startMs = parseTimestampMs(timingLine.slice(0, arrowIdx));
    const endMs = parseTimestampMs(timingLine.slice(arrowIdx + 5));
    const text = lines
      .slice(timingIdx + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .trim();
    return { text, startMs, endMs };
  });
}

function assertValidMaxWordSubtitles(
  cues: readonly CaptionCue[],
  maxWords = 3,
  maxEndMs?: number,
): void {
  assert.ok(cues.length > 0, "Expected at least one emitted subtitle cue");
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]!;
    const words = cue.text.trim().split(/\s+/).filter(Boolean);
    assert.ok(
      words.length >= 1 && words.length <= maxWords,
      `Expected 1..${maxWords} words in cue "${cue.text}", got ${words.length}`,
    );
    assert.ok(cue.startMs >= 0, `Expected non-negative startMs, got ${cue.startMs}`);
    assert.ok(cue.startMs < cue.endMs, `Expected startMs < endMs for "${cue.text}"`);
    if (maxEndMs !== undefined) {
      assert.ok(cue.endMs <= maxEndMs, `Expected endMs ${cue.endMs} <= ${maxEndMs}`);
    }
    if (i > 0) {
      assert.ok(
        cues[i - 1]!.endMs <= cue.startMs,
        `Expected non-overlapping cues: ${cues[i - 1]!.endMs} <= ${cue.startMs}`,
      );
    }
  }
}

describe("Shape B ClipPipeline (real ffmpeg)", () => {
  let workDir = "";

  after(async () => {
    if (workDir) {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it("cuts multiple natural portrait 9:16 clips, writes srt+vtt captions, supports blur-pad & landscape, and records telemetry", async () => {
    workDir = await mkdtemp(join(tmpdir(), "virality-test-"));
    const sourceVideo = join(workDir, "source.mp4");
    const outDir = join(workDir, "clips");
    const blurOutDir = join(workDir, "clips-blur");
    const landscapeOutDir = join(workDir, "clips-landscape");
    const videoId = parseVideoId("https://www.youtube.com/watch?v=3FGRgi9QxwY");

    // Generate a real 10s video with audio tones separated by silence at 4.0-5.0s:
    // Segment 1 audio: 0..4s (440Hz), silence: 4..5s, Segment 2 audio: 5..10s (520Hz)
    await execFileAsync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=10:size=320x180:rate=24",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=4",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=channel_layout=mono:sample_rate=44100:d=1",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=520:duration=5",
      "-filter_complex",
      "[1:a][2:a][3:a]concat=n=3:v=0:a=1[aout]",
      "-map",
      "0:v",
      "-map",
      "[aout]",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-c:a",
      "aac",
      "-shortest",
      sourceVideo,
    ]);

    const fixtureTimeline: CaptionTimeline = {
      videoId,
      language: "en",
      isAutoGenerated: false,
      cues: [
        { text: "Why do most clips fail?", startMs: 200, endMs: 1900 },
        { text: "Because they cut mid-sentence.", startMs: 2000, endMs: 3900 },
        // 600ms+ pause gap matching the silence in the audio
        { text: "Instead, snap to silence.", startMs: 5100, endMs: 7400 },
        { text: "That makes every cut feel natural.", startMs: 7500, endMs: 9600 },
      ],
    };

    const captionProvider: CaptionProvider = {
      name: "fixture",
      async fetch(id: VideoId): Promise<CaptionTimeline> {
        assert.equal(id, videoId);
        return fixtureTimeline;
      },
    };

    const mediaProvider: MediaProvider = {
      name: "test-fixture",
      async acquire(id: VideoId): Promise<MediaAsset> {
        assert.equal(id, videoId);
        return {
          videoId: id,
          filePath: sourceVideo,
          durationMs: await probeDurationMs(sourceVideo),
        };
      },
    };

    const telemetrySink = new InMemoryTelemetrySink();
    const cutter = new FfmpegVideoCutter();
    const service = new ClipService({
      captionService: new CaptionService(captionProvider),
      mediaProvider,
      segmenter: new PauseSemanticSegmenter(400),
      refiner: new FfmpegSilenceBoundaryRefiner(1000),
      cutter,
      telemetrySink,
    });

    const result = await service.createClips({
      urlOrId: "https://www.youtube.com/watch?v=3FGRgi9QxwY",
      outDir,
      options: {
        minDurationMs: 2500,
        maxDurationMs: 5000,
        maxClips: 2,
        captionMode: "auto",
      },
    });

    assert.equal(result.clips.length, 2);

    const [clip1, clip2] = result.clips;
    assert.ok(clip1 && clip2);
    assert.ok(clip1.endMs <= clip2.startMs, `Expected non-overlapping clips: ${clip1.endMs} <= ${clip2.startMs}`);

    for (const clip of result.clips) {
      const streams = await probeStreams(clip.filePath);
      const types = streams.map((s) => s.codec_type);
      assert.ok(types.includes("video"));
      assert.ok(types.includes("audio"));
      assert.ok(types.includes("subtitle"), `Expected embedded subtitle stream in ${clip.filePath}`);

      assert.equal(clip.aspect, "portrait");
      assert.equal(clip.width, 720);
      assert.equal(clip.height, 1280);
      const videoStream = await probeVideoStream(clip.filePath);
      assert.equal(videoStream.width, 720);
      assert.equal(videoStream.height, 1280);
      assert.equal(videoStream.codecName, "h264");

      const srt = await readFile(clip.captionFilePath, "utf8");
      assert.ok(srt.includes("00:00:00,"), `Expected clip-relative SRT starting near 0s:\n${srt}`);
      assertValidMaxWordSubtitles(parseSubtitleBlocks(srt, "srt"), 3, clip.durationMs);

      assert.ok(clip.vttFilePath, "Expected vttFilePath to be populated");
      const vtt = await readFile(clip.vttFilePath, "utf8");
      assert.ok(vtt.startsWith("WEBVTT\n\n"), `Expected WebVTT header:\n${vtt}`);
      assert.ok(vtt.includes("00:00:00."), `Expected VTT dot millisecond separator:\n${vtt}`);
      assertValidMaxWordSubtitles(parseSubtitleBlocks(vtt, "vtt"), 3, clip.durationMs);
    }

    const t = result.telemetry;
    assert.equal(t.videoId, videoId);
    assert.ok(t.captionFetchMs >= 0);
    assert.ok(t.segmentationMs >= 0);
    assert.ok(t.mediaAcquisitionMs >= 0);
    assert.ok(t.boundaryRefinementMs >= 0);
    assert.ok(t.videoCutAndCaptionMs > 0);
    assert.ok(t.totalMs >= t.videoCutAndCaptionMs);
    assert.equal(t.perClip.length, 2);
    assert.ok(telemetrySink.events.some((e) => e.stage === "pipeline.total" && e.status === "ok"));

    const fnNames = new Set(t.functions.map((f) => f.fn));
    const summaryFnNames = new Set(t.functionSummary.map((s) => s.fn));
    for (const expectedFn of [
      "refine.detectSilenceWindow",
      "refine.snapBoundaries",
      "cut.resolveCaptionMode",
      "cut.buildSubtitles",
      "cut.ffmpegEncode",
    ]) {
      assert.ok(fnNames.has(expectedFn), `Expected ${expectedFn} in telemetry.functions`);
      assert.ok(summaryFnNames.has(expectedFn), `Expected ${expectedFn} in telemetry.functionSummary`);
    }

    const blurCollector = new TelemetryCollector(videoId);
    const blurRendered = await cutter.cut(
      sourceVideo,
      fixtureTimeline,
      [
        {
          id: clip1.id,
          startMs: clip1.startMs,
          endMs: clip1.endMs,
          preRollFadeMs: 20,
          postRollFadeMs: 20,
        },
      ],
      {
        outDir: blurOutDir,
        captionMode: "auto",
        aspect: "portrait",
        framing: "blur-pad",
        telemetry: blurCollector.scope(),
      },
    );
    assert.equal(blurRendered.length, 1);
    const blurClip = blurRendered[0]!;
    const blurStream = await probeVideoStream(blurClip.filePath);
    assert.equal(blurStream.width, 720);
    assert.equal(blurStream.height, 1280);
    assert.equal(blurStream.codecName, "h264");
    assert.ok(blurClip.vttFilePath);
    const blurVtt = await readFile(blurClip.vttFilePath, "utf8");
    assert.ok(blurVtt.startsWith("WEBVTT\n\n"));

    const blurSummary = blurCollector.summarize();
    const encodeMetric = blurSummary.functions.find((f) => f.fn === "cut.ffmpegEncode");
    assert.equal(encodeMetric?.metadata?.["framing"], "blur-pad");
    assert.equal(encodeMetric?.metadata?.["width"], 720);
    assert.equal(encodeMetric?.metadata?.["height"], 1280);

    const landscapeRendered = await cutter.cut(
      sourceVideo,
      fixtureTimeline,
      [
        {
          id: clip1.id,
          startMs: clip1.startMs,
          endMs: clip1.endMs,
          preRollFadeMs: 20,
          postRollFadeMs: 20,
        },
      ],
      {
        outDir: landscapeOutDir,
        captionMode: "sidecar",
        aspect: "landscape",
      },
    );
    assert.equal(landscapeRendered[0]?.aspect, "landscape");
    assert.equal(landscapeRendered[0]?.width, 320);
    assert.equal(landscapeRendered[0]?.height, 180);
    const landscapeStream = await probeVideoStream(landscapeRendered[0]!.filePath);
    assert.equal(landscapeStream.width, 320);
    assert.equal(landscapeStream.height, 180);

    const videoOnlyPath = join(workDir, "video-only.mp4");
    await execFileAsync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=3:size=640x360:rate=24",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      videoOnlyPath,
    ]);
    const videoOnlyOutDir = join(workDir, "video-only-blur");
    const videoOnlyRendered = await cutter.cut(
      videoOnlyPath,
      fixtureTimeline,
      [
        {
          id: createClipId(videoId, 3),
          startMs: 0,
          endMs: 2500,
          preRollFadeMs: 20,
          postRollFadeMs: 20,
        },
      ],
      {
        outDir: videoOnlyOutDir,
        captionMode: "sidecar",
        aspect: "portrait",
        framing: "blur-pad",
      },
    );
    const videoOnlyStream = await probeVideoStream(videoOnlyRendered[0]!.filePath);
    assert.equal(videoOnlyStream.width, 720);
    assert.equal(videoOnlyStream.height, 1280);
  });
});

describe("buildClipSrt and buildClipVtt", () => {
  it("slices overlapping cues and shifts timestamps to clip-relative SRT", () => {
    const srt = buildClipSrt(
      [
        { text: "Before", startMs: 0, endMs: 1000 },
        { text: "Inside", startMs: 2500, endMs: 4000 },
        { text: "After", startMs: 6000, endMs: 7000 },
      ],
      2000,
      5000,
    );
    assert.equal(srt.trim(), "1\n00:00:00,500 --> 00:00:02,000\nInside");
  });

  it("formats valid WebVTT with dot separators and avoids overlapping cue timestamps", () => {
    const vtt = buildClipVtt(
      [
        { text: "Lead in", startMs: 1500, endMs: 2500 },
        { text: "First line", startMs: 2500, endMs: 4200 },
        { text: "Overlapping second", startMs: 3800, endMs: 5500 },
      ],
      2000,
      5000,
    );

    assert.equal(
      vtt,
      [
        "WEBVTT",
        "",
        "00:00:00.000 --> 00:00:00.500",
        "Lead in",
        "",
        "00:00:00.500 --> 00:00:02.200",
        "First line",
        "",
        "00:00:02.200 --> 00:00:03.000",
        "Overlapping second",
        "",
      ].join("\n"),
    );

    assert.equal(buildClipVtt([], 0, 3000), "WEBVTT\n\n");
  });

  it("splits long cues into balanced <=3-word chunks, breaking at sentence punctuation first", () => {
    const cues: CaptionCue[] = [
      { text: "One two three four", startMs: 1000, endMs: 3000 },
      { text: "Five words in this cue", startMs: 3000, endMs: 5000 },
      { text: "Seven word long phrase right over here", startMs: 5000, endMs: 8500 },
      { text: "Wait! Here is a long sentence.", startMs: 8500, endMs: 11500 },
    ];

    const srt = buildClipSrt(cues, 1000, 11500);
    const vtt = buildClipVtt(cues, 1000, 11500);
    const srtBlocks = parseSubtitleBlocks(srt, "srt");
    const vttBlocks = parseSubtitleBlocks(vtt, "vtt");

    assert.deepEqual(
      srtBlocks.map((b) => b.text),
      [
        "One two",
        "three four",
        "Five words in",
        "this cue",
        "Seven word long",
        "phrase right",
        "over here",
        "Wait!",
        "Here is a",
        "long sentence.",
      ],
    );
    assert.deepEqual(vttBlocks, srtBlocks);
    assertValidMaxWordSubtitles(srtBlocks, 3, 10500);

    assert.equal(srtBlocks[0]!.startMs, 0);
    assert.equal(srtBlocks[0]!.endMs, srtBlocks[1]!.startMs);
    assert.equal(srtBlocks[1]!.endMs, 2000);
    assert.ok(srtBlocks[0]!.endMs < 1000, "Shorter char chunk should get proportionally less time");
  });

  it("groups wordCues into <=3-word chunks, breaking on sentence punctuation and >=450ms pauses", () => {
    const wordCues: CaptionCue[] = [
      { text: "First", startMs: 1000, endMs: 1200 },
      { text: "second", startMs: 1200, endMs: 1400 },
      { text: "third", startMs: 1849, endMs: 2050 },
      { text: "Pause", startMs: 2500, endMs: 2700 },
      { text: "break", startMs: 3150, endMs: 3400 },
      { text: "here!\"", startMs: 3420, endMs: 3700 },
      { text: "Next four words", startMs: 3700, endMs: 4900 },
    ];

    const srt = buildClipSrt([], 1000, 5000, { wordCues });
    const vtt = buildClipVtt([], 1000, 5000, { wordCues });
    const blocks = parseSubtitleBlocks(srt, "srt");

    assert.deepEqual(
      blocks.map((b) => b.text),
      [
        "First second third",
        "Pause",
        "break here!\"",
        "Next four words",
      ],
    );
    assert.deepEqual(parseSubtitleBlocks(vtt, "vtt"), blocks);
    assertValidMaxWordSubtitles(blocks, 3, 4000);

    const twoWordBlocks = parseSubtitleBlocks(
      buildClipSrt([], 1000, 5000, { wordCues, maxWordsPerCue: 2 }),
      "srt",
    );
    assert.deepEqual(
      twoWordBlocks.map((b) => b.text),
      ["First second", "third", "Pause", "break here!\"", "Next four", "words"],
    );
    assertValidMaxWordSubtitles(twoWordBlocks, 2, 4000);
  });
});

describe("FfmpegVideoCutter 3-word subtitle output (real ffmpeg)", () => {
  let subWorkDir = "";

  after(async () => {
    if (subWorkDir) {
      await rm(subWorkDir, { recursive: true, force: true });
    }
  });

  it("writes <=3-word non-overlapping SRT, VTT, and embedded mov_text tracks using timeline.words and cue fallback", async () => {
    subWorkDir = await mkdtemp(join(tmpdir(), "virality-3word-cut-"));
    const sourceVideo = join(subWorkDir, "source.mp4");
    const videoId = parseVideoId("3FGRgi9QxwY");

    await execFileAsync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=6:size=320x180:rate=24",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=6",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      sourceVideo,
    ]);

    const xml = `
      <timedtext format="3">
        <body>
          <p t="200" d="1800"><s>Why</s><s t="250"> do</s><s t="500"> most</s><s t="800"> clips</s><s t="1100"> fail?</s></p>
          <p t="2500" d="500"><s>Wait</s><s t="200"> now</s></p>
          <p t="3500" d="1500"><s>cut right</s><s t="600"> mid-sentence!</s></p>
        </body>
      </timedtext>
    `;
    const parsed = parseTimedtextWithWords(xml);
    assert.equal(parsed.cues.length, 2);

    const timelineWithWords: CaptionTimeline = {
      videoId,
      language: "en",
      isAutoGenerated: true,
      cues: parsed.cues,
      words: parsed.words,
    };
    const timelineWithoutWords: CaptionTimeline = {
      videoId,
      language: "en",
      isAutoGenerated: false,
      cues: [
        { text: "This long sentence needs splitting cleanly.", startMs: 200, endMs: 2800 },
        { text: "And this second cue too!", startMs: 2900, endMs: 5200 },
      ],
    };

    const clip = {
      id: createClipId(videoId, 0),
      startMs: 0,
      endMs: 5500,
      preRollFadeMs: 20,
      postRollFadeMs: 20,
    };

    const cutter = new FfmpegVideoCutter();
    const [wordRendered] = await cutter.cut(sourceVideo, timelineWithWords, [clip], {
      outDir: join(subWorkDir, "with-words"),
      captionMode: "soft",
      aspect: "portrait",
    });
    assert.ok(wordRendered && wordRendered.vttFilePath);

    const wordSrt = parseSubtitleBlocks(await readFile(wordRendered.captionFilePath, "utf8"), "srt");
    const wordVtt = parseSubtitleBlocks(await readFile(wordRendered.vttFilePath, "utf8"), "vtt");
    assert.deepEqual(
      wordSrt.map((c) => c.text),
      ["Why do most", "clips fail?", "Wait now", "cut right mid-sentence!"],
    );
    assert.deepEqual(wordVtt, wordSrt);
    assertValidMaxWordSubtitles(wordSrt, 3, 5500);

    const { stdout: extractedWordSrt } = await execFileAsync("ffmpeg", [
      "-hide_banner",
      "-i",
      wordRendered.filePath,
      "-map",
      "0:s:0",
      "-f",
      "srt",
      "-",
    ]);
    const embeddedWordCues = parseSubtitleBlocks(extractedWordSrt, "srt");
    assert.deepEqual(
      embeddedWordCues.map((c) => c.text),
      ["Why do most", "clips fail?", "Wait now", "cut right mid-sentence!"],
    );
    assertValidMaxWordSubtitles(embeddedWordCues, 3, 5500);

    const [fallbackRendered] = await cutter.cut(sourceVideo, timelineWithoutWords, [clip], {
      outDir: join(subWorkDir, "fallback-cues"),
      captionMode: "soft",
      aspect: "portrait",
    });
    assert.ok(fallbackRendered && fallbackRendered.vttFilePath);

    const fallbackSrt = parseSubtitleBlocks(
      await readFile(fallbackRendered.captionFilePath, "utf8"),
      "srt",
    );
    const fallbackVtt = parseSubtitleBlocks(
      await readFile(fallbackRendered.vttFilePath, "utf8"),
      "vtt",
    );
    assert.deepEqual(
      fallbackSrt.map((c) => c.text),
      ["This long sentence", "needs splitting cleanly.", "And this second", "cue too!"],
    );
    assert.deepEqual(fallbackVtt, fallbackSrt);
    assertValidMaxWordSubtitles(fallbackSrt, 3, 5500);
  });
});

describe("FfmpegSilenceBoundaryRefiner non-overlap clamping", () => {
  it("clamps startMs to previousClip.endMs and preserves >500ms duration without overlaps", async () => {
    const videoId = parseVideoId("3FGRgi9QxwY");
    const proposals: ClipProposal[] = [
      { id: createClipId(videoId, 0), startMs: 0, endMs: 4000, score: 0.9, reason: "Hook" },
      { id: createClipId(videoId, 1), startMs: 4300, endMs: 5200, score: 0.85, reason: "Follow-up" },
      { id: createClipId(videoId, 2), startMs: 5500, endMs: 8500, score: 0.8, reason: "Payoff" },
    ];

    const refiner = new FfmpegSilenceBoundaryRefiner(1000, async (_path, winStart, winEnd) => {
      if (winStart === 3000 && winEnd === 5000) {
        return [{ startMs: 4400, endMs: 4600 }];
      }
      if (winStart === 3300 && winEnd === 5300) {
        return [{ startMs: 3900, endMs: 4100 }];
      }
      if (winStart === 4200 && winEnd === 6200) {
        return [{ startMs: 4500, endMs: 4700 }];
      }
      return [];
    });

    const collector = new TelemetryCollector(videoId);
    const refined = await refiner.refine("unused.mp4", 10_000, proposals, collector.scope());

    assert.equal(refined.length, 3);
    const [c1, c2, c3] = refined;
    assert.ok(c1 && c2 && c3);
    assert.equal(c1.endMs, 4500);
    assert.equal(c2.startMs, 4500);
    assert.equal(c2.endMs, 5200);
    assert.ok(c2.endMs > c2.startMs + 500, `Expected c2 duration > 500ms, got ${c2.startMs}..${c2.endMs}`);
    assert.ok(c2.endMs <= c3.startMs, `Expected c2 (${c2.endMs}) <= c3 (${c3.startMs})`);

    const summary = collector.summarize();
    assert.ok(
      summary.functions.some((f) => f.fn === "refine.detectSilenceWindow" && f.clipId === c1.id),
    );
    assert.ok(summary.functions.some((f) => f.fn === "refine.snapBoundaries" && f.clipId === c2.id));
  });

  it("handles tight proposals without creating overlaps or negative durations", async () => {
    const videoId = parseVideoId("3FGRgi9QxwY");
    const proposals: ClipProposal[] = [
      { id: createClipId(videoId, 0), startMs: 0, endMs: 4000, score: 0.9, reason: "Hook" },
      { id: createClipId(videoId, 1), startMs: 4000, endMs: 4700, score: 0.85, reason: "Tight bridge" },
      { id: createClipId(videoId, 2), startMs: 5000, endMs: 8500, score: 0.8, reason: "Payoff" },
    ];

    const refiner = new FfmpegSilenceBoundaryRefiner(1000, async (_path, winStart, winEnd) => {
      if (winStart <= 4500 && winEnd >= 4600) {
        return [{ startMs: 4400, endMs: 4600 }];
      }
      return [];
    });

    const refined = await refiner.refine("unused.mp4", 10_000, proposals);
    assert.equal(refined.length, 3);
    const [c1, c2, c3] = refined;
    assert.ok(c1 && c2 && c3);
    assert.equal(c1.endMs, 4500);
    assert.equal(c2.startMs, 4500);
    assert.ok(c2.endMs > c2.startMs && c2.endMs <= c3.startMs);
  });
});

describe("YouTubeYtDlpMediaProvider and resolveYtDlpCommand", () => {
  let mediaTestDir = "";

  after(async () => {
    if (mediaTestDir) {
      await rm(mediaTestDir, { recursive: true, force: true });
    }
  });

  it("falls back from yt-dlp to uvx yt-dlp and throws MediaAcquisitionError if neither exists", async () => {
    const calls: string[] = [];
    const cmd = await resolveYtDlpCommand({
      probe: async (executable, args) => {
        calls.push(`${executable} ${args.join(" ")}`);
        if (executable === "yt-dlp") {
          throw new Error("ENOENT");
        }
      },
    });

    assert.deepEqual(cmd, { executable: "uvx", baseArgs: ["yt-dlp"] });
    assert.deepEqual(calls, ["yt-dlp --version", "uvx yt-dlp --version"]);

    await assert.rejects(
      () =>
        resolveYtDlpCommand({
          probe: async () => {
            throw new Error("missing");
          },
        }),
      (err: unknown) => err instanceof MediaAcquisitionError,
    );
  });

  it("coalesces concurrent acquire calls, uses 720p H.264 selector + fast flags, and records media telemetry", async () => {
    mediaTestDir = await mkdtemp(join(tmpdir(), "virality-media-test-"));
    const sampleMp4 = join(mediaTestDir, "sample.mp4");
    const cacheDir = join(mediaTestDir, "cache");
    const videoId = parseVideoId("3FGRgi9QxwY");

    await execFileAsync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=2:size=320x180:rate=24",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      sampleMp4,
    ]);

    let downloadCalls = 0;
    let capturedArgs: readonly string[] = [];
    const provider = new YouTubeYtDlpMediaProvider({
      cacheDir,
      resolveCommand: async () => ({ executable: "uvx", baseArgs: ["yt-dlp"] }),
      runCommand: async (_executable, args) => {
        downloadCalls += 1;
        capturedArgs = args;
        const outIdx = args.indexOf("-o");
        const target = outIdx >= 0 ? args[outIdx + 1] : undefined;
        assert.ok(target);
        await new Promise((r) => setTimeout(r, 40));
        await copyFile(sampleMp4, target);
      },
    });

    const collector1 = new TelemetryCollector(videoId);
    const collector2 = new TelemetryCollector(videoId);
    const [asset1, asset2] = await Promise.all([
      provider.acquire(videoId, collector1.scope()),
      provider.acquire(videoId, collector2.scope()),
    ]);

    assert.equal(downloadCalls, 1, "Concurrent acquire calls for same videoId must coalesce");
    assert.equal(asset1.filePath, asset2.filePath);
    assert.ok(asset1.durationMs >= 1900);

    assert.ok(capturedArgs.includes("--no-warnings"));
    assert.ok(capturedArgs.includes("--concurrent-fragments"));
    assert.equal(capturedArgs[capturedArgs.indexOf("--concurrent-fragments") + 1], "4");
    const fmt = capturedArgs[capturedArgs.indexOf("-f") + 1] ?? "";
    assert.ok(fmt.includes("height<=720") && fmt.includes("vcodec^=avc1"));

    const missFns = collector1.summarize().functions.map((f) => f.fn);
    assert.ok(missFns.includes("media.cacheCheck"));
    assert.ok(missFns.includes("media.resolveDownloader"));
    assert.ok(missFns.includes("media.ytdlpDownload"));
    assert.ok(missFns.includes("media.probeDuration"));

    const collector3 = new TelemetryCollector(videoId);
    const cachedAsset = await provider.acquire(videoId, collector3.scope());
    assert.equal(downloadCalls, 1);
    assert.equal(cachedAsset.filePath, asset1.filePath);
    const hitFns = collector3.summarize().functions.map((f) => f.fn);
    assert.ok(hitFns.includes("media.cacheCheck"));
    assert.ok(hitFns.includes("media.probeDuration"));
    assert.ok(!hitFns.includes("media.ytdlpDownload"));
  });
});

async function hostSupportsSubtitlesFilter(): Promise<boolean> {
  const { stdout } = await execFileAsync("ffmpeg", ["-hide_banner", "-filters"]);
  return /^\s*[T.][S.][C.]?\s+subtitles\s+/m.test(stdout);
}

function extractSubtitlesFilterArg(args: readonly string[], flag: "-vf" | "-filter_complex"): string {
  const flagIdx = args.indexOf(flag);
  assert.notEqual(flagIdx, -1, `Expected ${flag} flag in ffmpeg args`);
  const value = args[flagIdx + 1];
  assert.ok(value, `Expected filter expression after ${flag}`);
  const idx = value.indexOf("subtitles=");
  assert.notEqual(idx, -1, `Expected subtitles= inside ${flag}: ${value}`);
  const tail = value.slice(idx + "subtitles=".length);
  return flag === "-filter_complex" ? tail.replace(/\[vout\]$/, "") : tail;
}

describe("FfmpegVideoCutter subtitle filter escaping and burn guard (real ffmpeg)", () => {
  let escapingWorkDir = "";

  after(async () => {
    if (escapingWorkDir) {
      await rm(escapingWorkDir, { recursive: true, force: true });
    }
  });

  it("emits two-level escaped filter paths from cut() accepted by real ffmpeg across tricky, backslash, spaced, and relative colon directories", async () => {
    escapingWorkDir = await mkdtemp(join(tmpdir(), "virality-ffesc-test-"));
    const sampleMp4 = join(escapingWorkDir, "sample.mp4");
    await execFileAsync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=0.2:size=64x64:rate=10",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      sampleMp4,
    ]);

    const sourceVideo = join(escapingWorkDir, "source.mp4");
    await execFileAsync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=1.0:size=320x180:rate=24",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      sourceVideo,
    ]);

    const videoId = parseVideoId("3FGRgi9QxwY");
    const timeline: CaptionTimeline = {
      videoId,
      language: "en",
      isAutoGenerated: false,
      cues: [{ text: "It's working!", startMs: 100, endMs: 900 }],
    };
    const clip = {
      id: createClipId(videoId, 0),
      startMs: 0,
      endMs: 900,
      preRollFadeMs: 20,
      postRollFadeMs: 20,
    };

    let capturedArgs: readonly string[] = [];
    const burnDryCutter = new FfmpegVideoCutter({
      hasSubtitlesFilter: async () => true,
      runFfmpeg: async (args) => {
        capturedArgs = args;
      },
    });

    const absTrickyDirs = [
      join(escapingWorkDir, "a:b,[c] it's;x"),
      join(escapingWorkDir, "k=v it's [two]"),
      join(escapingWorkDir, "back\\slash it's"),
      join(escapingWorkDir, "  lead-and-trail  "),
    ];

    for (const outDir of absTrickyDirs) {
      const rendered = await burnDryCutter.cut(sourceVideo, timeline, [clip], {
        outDir,
        captionMode: "burn",
        aspect: "portrait",
        framing: "crop",
      });
      const [firstRendered] = rendered;
      assert.ok(firstRendered);
      const escapedToken = extractSubtitlesFilterArg(capturedArgs, "-vf");
      await copyFile(sampleMp4, firstRendered.captionFilePath);

      await assert.doesNotReject(() =>
        execFileAsync("ffmpeg", [
          "-hide_banner",
          "-f",
          "lavfi",
          "-i",
          "testsrc=duration=0.1:size=64x64:rate=10",
          "-filter_complex",
          `[0:v]scale=64:64[bg];movie=${escapedToken}[m];[bg][m]overlay[vout]`,
          "-map",
          "[vout]",
          "-frames:v",
          "1",
          "-f",
          "null",
          "-",
        ]),
      );
    }

    const blurRendered = await burnDryCutter.cut(sourceVideo, timeline, [clip], {
      outDir: join(escapingWorkDir, "blur-pad it's:ok"),
      captionMode: "burn",
      aspect: "portrait",
      framing: "blur-pad",
    });
    const [firstBlur] = blurRendered;
    assert.ok(firstBlur);
    const escapedBlurToken = extractSubtitlesFilterArg(capturedArgs, "-filter_complex");
    await copyFile(sampleMp4, firstBlur.captionFilePath);

    await assert.doesNotReject(() =>
      execFileAsync("ffmpeg", [
        "-hide_banner",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=0.1:size=64x64:rate=10",
        "-filter_complex",
        `[0:v]scale=64:64[bg];movie=${escapedBlurToken}[m];[bg][m]overlay[vout]`,
        "-map",
        "[vout]",
        "-frames:v",
        "1",
        "-f",
        "null",
        "-",
      ]),
    );

    const prevCwd = process.cwd();
    try {
      process.chdir(escapingWorkDir);
      await mkdir("rel:src", { recursive: true });
      await copyFile(sourceVideo, join("rel:src", "source.mp4"));

      const relOutDir = "rel:out it's;x";
      const relRendered = await burnDryCutter.cut("rel:src/source.mp4", timeline, [clip], {
        outDir: relOutDir,
        captionMode: "burn",
      });
      const [firstRel] = relRendered;
      assert.ok(firstRel);
      assert.ok(isAbsolute(firstRel.filePath));
      const inputFlagIdx = capturedArgs.indexOf("-i");
      assert.notEqual(inputFlagIdx, -1);
      const resolvedInputArg = capturedArgs[inputFlagIdx + 1];
      assert.ok(resolvedInputArg && isAbsolute(resolvedInputArg));
      const outputArg = capturedArgs[capturedArgs.length - 1];
      assert.ok(outputArg && isAbsolute(outputArg));

      const relEscapedToken = extractSubtitlesFilterArg(capturedArgs, "-vf");
      assert.ok(isAbsolute(firstRel.captionFilePath));
      assert.ok(!relEscapedToken.startsWith("'rel:"));
      await copyFile(sampleMp4, firstRel.captionFilePath);

      await assert.doesNotReject(() =>
        execFileAsync("ffmpeg", [
          "-hide_banner",
          "-f",
          "lavfi",
          "-i",
          "testsrc=duration=0.1:size=64x64:rate=10",
          "-filter_complex",
          `movie=${relEscapedToken}[vout]`,
          "-map",
          "[vout]",
          "-frames:v",
          "1",
          "-f",
          "null",
          "-",
        ]),
      );

      const spaceRelCutter = new FfmpegVideoCutter();
      const spaceRelOut = " spaced-rel it's:ok ";
      const realRelRendered = await spaceRelCutter.cut("rel:src/source.mp4", timeline, [clip], {
        outDir: spaceRelOut,
        captionMode: "soft",
      });
      const [firstRealRel] = realRelRendered;
      assert.ok(firstRealRel);
      assert.ok(isAbsolute(firstRealRel.filePath));
      const relStream = await probeVideoStream(firstRealRel.filePath);
      assert.equal(relStream.width, 720);
      assert.equal(relStream.height, 1280);
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("guards explicit captionMode 'burn' when libass subtitles filter is missing and dispatches modes through cut()", async () => {
    if (!escapingWorkDir) {
      escapingWorkDir = await mkdtemp(join(tmpdir(), "virality-ffesc-test-"));
    }

    const sourceVideo = join(escapingWorkDir, "source-modes.mp4");
    await execFileAsync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=1.5:size=320x180:rate=24",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=1.5",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      sourceVideo,
    ]);

    const videoId = parseVideoId("3FGRgi9QxwY");
    const timeline: CaptionTimeline = {
      videoId,
      language: "en",
      isAutoGenerated: false,
      cues: [{ text: "It's working!", startMs: 100, endMs: 1200 }],
    };
    const clip = {
      id: createClipId(videoId, 0),
      startMs: 0,
      endMs: 1200,
      preRollFadeMs: 20,
      postRollFadeMs: 20,
    };

    const cutter = new FfmpegVideoCutter();
    const subtitlesSupported = await hostSupportsSubtitlesFilter();

    if (subtitlesSupported) {
      const burnOutDir = join(escapingWorkDir, "a:b,[c] it's;x-burn");
      const burned = await cutter.cut(sourceVideo, timeline, [clip], {
        outDir: burnOutDir,
        captionMode: "burn",
      });
      assert.equal(burned.length, 1);
      const [firstBurned] = burned;
      assert.ok(firstBurned);
      assert.equal(firstBurned.captionModeApplied, "burn");
      const burnedStream = await probeVideoStream(firstBurned.filePath);
      assert.equal(burnedStream.width, 720);
      assert.equal(burnedStream.height, 1280);
    } else {
      await assert.rejects(
        () =>
          cutter.cut(sourceVideo, timeline, [clip], {
            outDir: join(escapingWorkDir, "it's-burn-blocked"),
            captionMode: "burn",
          }),
        (err: unknown) =>
          err instanceof VideoCutError &&
          err.message.includes("libass") &&
          err.message.includes("subtitles"),
      );

      const autoOutDir = join(escapingWorkDir, "it's-auto-soft");
      const autoRendered = await cutter.cut(sourceVideo, timeline, [clip], {
        outDir: autoOutDir,
        captionMode: "auto",
      });
      assert.equal(autoRendered.length, 1);
      assert.equal(autoRendered[0]?.captionModeApplied, "soft");
    }

    const dryCalls: Array<readonly string[]> = [];
    const noLibassCutter = new FfmpegVideoCutter({
      hasSubtitlesFilter: async () => false,
      runFfmpeg: async (args) => {
        dryCalls.push(args);
      },
    });
    await assert.rejects(
      () =>
        noLibassCutter.cut(sourceVideo, timeline, [clip], {
          outDir: join(escapingWorkDir, "guard-check"),
          captionMode: "burn",
        }),
      (err: unknown) =>
        err instanceof VideoCutError &&
        err.message.includes("libass") &&
        err.message.includes("subtitles"),
    );
    assert.equal((await noLibassCutter.cut(sourceVideo, timeline, [clip], {
      outDir: join(escapingWorkDir, "dispatch-no-auto"),
      captionMode: "auto",
    }))[0]?.captionModeApplied, "soft");
    assert.equal((await noLibassCutter.cut(sourceVideo, timeline, [clip], {
      outDir: join(escapingWorkDir, "dispatch-no-soft"),
      captionMode: "soft",
    }))[0]?.captionModeApplied, "soft");
    assert.equal((await noLibassCutter.cut(sourceVideo, timeline, [clip], {
      outDir: join(escapingWorkDir, "dispatch-no-sidecar"),
      captionMode: "sidecar",
    }))[0]?.captionModeApplied, "sidecar");

    const withLibassCutter = new FfmpegVideoCutter({
      hasSubtitlesFilter: async () => true,
      runFfmpeg: async (args) => {
        dryCalls.push(args);
      },
    });
    const autoBurn = await withLibassCutter.cut(sourceVideo, timeline, [clip], {
      outDir: join(escapingWorkDir, "dispatch-yes-auto"),
      captionMode: "auto",
    });
    assert.equal(autoBurn[0]?.captionModeApplied, "burn");
    const explicitBurn = await withLibassCutter.cut(sourceVideo, timeline, [clip], {
      outDir: join(escapingWorkDir, "dispatch-yes-burn"),
      captionMode: "burn",
    });
    assert.equal(explicitBurn[0]?.captionModeApplied, "burn");
    assert.equal((await withLibassCutter.cut(sourceVideo, timeline, [clip], {
      outDir: join(escapingWorkDir, "dispatch-yes-soft"),
      captionMode: "soft",
    }))[0]?.captionModeApplied, "soft");
    assert.equal((await withLibassCutter.cut(sourceVideo, timeline, [clip], {
      outDir: join(escapingWorkDir, "dispatch-yes-sidecar"),
      captionMode: "sidecar",
    }))[0]?.captionModeApplied, "sidecar");

    assert.equal(dryCalls.length, 7);
    const hasSubtitlesVf = (args: readonly string[]) =>
      args[args.indexOf("-vf") + 1]?.includes("subtitles=") ?? false;

    const [noAuto, noSoft, noSidecar, yesAuto, yesBurn, yesSoft, yesSidecar] = dryCalls;
    assert.ok(noAuto && noAuto.includes("mov_text") && !hasSubtitlesVf(noAuto));
    assert.ok(noSoft && noSoft.includes("mov_text") && !hasSubtitlesVf(noSoft));
    assert.ok(noSidecar && !noSidecar.includes("mov_text") && !hasSubtitlesVf(noSidecar));
    assert.ok(yesAuto && hasSubtitlesVf(yesAuto) && !yesAuto.includes("mov_text"));
    assert.ok(yesBurn && hasSubtitlesVf(yesBurn) && !yesBurn.includes("mov_text"));
    assert.ok(yesSoft && yesSoft.includes("mov_text") && !hasSubtitlesVf(yesSoft));
    assert.ok(yesSidecar && !yesSidecar.includes("mov_text") && !hasSubtitlesVf(yesSidecar));
  });
});

async function extractBannerRgbPixels(
  videoPath: string,
  timestampSec: number,
  crop: { readonly w: number; readonly h: number; readonly x: number; readonly y: number },
): Promise<Buffer> {
  const { stdout } = await execFileAsync(
    "ffmpeg",
    [
      "-hide_banner",
      "-ss",
      timestampSec.toFixed(3),
      "-i",
      videoPath,
      "-frames:v",
      "1",
      "-vf",
      `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}`,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-",
    ],
    { encoding: "buffer", maxBuffer: 16 * 1024 * 1024 },
  );
  return stdout;
}

function countBannerPixels(rgb: Buffer): {
  readonly darkPill: number;
  readonly ivory: number;
  readonly lime: number;
} {
  let darkPill = 0;
  let ivory = 0;
  let lime = 0;
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    const r = rgb[i]!;
    const g = rgb[i + 1]!;
    const b = rgb[i + 2]!;
    if (r <= 48 && g <= 48 && b <= 48) {
      darkPill += 1;
    }
    if (r >= 210 && g >= 210 && b >= 200) {
      ivory += 1;
    }
    if (g >= 200 && r >= 140 && r <= 220 && b <= 115 && g - r >= 25) {
      lime += 1;
    }
  }
  return { darkPill, ivory, lime };
}

describe("normalizeOverlayCues and renderCaptionOverlayPlan", () => {
  it("normalizes cues monotonically, drops blanks/invalid spans, and escapes ffconcat paths", async () => {
    const normalized = normalizeOverlayCues(
      [
        { startMs: 1200, endMs: 2600, text: "  Second cue  " },
        { startMs: -200, endMs: 1500, text: "  First cue " },
        { startMs: 1600, endMs: 2000, text: "   \n  " },
        { startMs: 2000, endMs: 2200, text: "Swallowed overlap" },
        { startMs: 2500, endMs: 5000, text: "Clamped end" },
        { startMs: 4200, endMs: 4500, text: "Past end" },
      ],
      4000,
    );

    assert.deepEqual(normalized, [
      { startMs: 0, endMs: 1500, text: "First cue" },
      { startMs: 1500, endMs: 2600, text: "Second cue" },
      { startMs: 2600, endMs: 4000, text: "Clamped end" },
    ]);

    const tempRoot = await mkdtemp(join(tmpdir(), "virality-overlay-unit-"));
    try {
      const emptyPlan = await renderCaptionOverlayPlan({
        outDir: tempRoot,
        width: 720,
        height: 1280,
        clipDurationMs: 4000,
        cues: [{ startMs: 0, endMs: 1000, text: "   " }],
        style: "classic",
      });
      assert.equal(emptyPlan, null);

      const quotedOutDir = join(tempRoot, "it's quoted");
      await mkdir(quotedOutDir, { recursive: true });
      const plan = await renderCaptionOverlayPlan({
        outDir: quotedOutDir,
        width: 720,
        height: 1280,
        clipDurationMs: 4000,
        cues: [
          { startMs: 500, endMs: 1500, text: "Repeated" },
          { startMs: 2000, endMs: 3200, text: "Repeated" },
        ],
        style: "bold",
      });
      assert.ok(plan !== null);
      assert.equal(plan.overlayYOffset, Math.round(1280 * 0.14));

      const ffconcat = await readFile(plan.ffconcatPath, "utf8");
      assert.ok(ffconcat.startsWith("ffconcat version 1.0\n"));
      assert.ok(ffconcat.includes("it'\\''s quoted"));
      assert.ok(ffconcat.includes("duration 0.500"));
      assert.ok(ffconcat.includes("duration 1.000"));
      assert.ok(ffconcat.includes("duration 0.800"));
      const nonEmptyLines = ffconcat.trim().split("\n");
      assert.ok(nonEmptyLines[nonEmptyLines.length - 1]!.startsWith("file '"));

      const entries = await readdir(plan.cleanupDir);
      const cuePngs = entries.filter((name) => name.startsWith("cue-") && name.endsWith(".png"));
      assert.equal(cuePngs.length, 1, "Duplicate cue text should share one rendered PNG");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});

describe("FfmpegVideoCutter.exportEditedClip styled caption burn (real ffmpeg)", () => {
  let burnWorkDir = "";

  after(async () => {
    if (burnWorkDir) {
      await rm(burnWorkDir, { recursive: true, force: true });
    }
  });

  it("burns classic blur-pad portrait and bold landscape overlays, preserves sidecars, and cleans temp dirs", async () => {
    burnWorkDir = await mkdtemp(join(tmpdir(), "virality-burn-export-"));
    const sourceVideo = join(burnWorkDir, "solid-blue.mp4");
    const videoId = parseVideoId("3FGRgi9QxwY");

    await execFileAsync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-i",
      "color=c=#1e40af:size=1280x720:duration=4:rate=24",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=4",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      sourceVideo,
    ]);

    const cutter = new FfmpegVideoCutter();

    const classicOutDir = join(burnWorkDir, "classic-portrait");
    const classicClip = await cutter.exportEditedClip({
      mediaPath: sourceVideo,
      outDir: classicOutDir,
      clipId: createClipId(videoId, 0),
      startMs: 0,
      endMs: 4000,
      aspect: "portrait",
      framing: "blur-pad",
      style: "classic",
      cues: [
        { startMs: 500, endMs: 1800, text: "Classic multi-word edited caption" },
        { startMs: 2400, endMs: 3300, text: "Second classic line" },
      ],
    });

    assert.equal(classicClip.captionModeApplied, "burn");
    assert.equal(classicClip.width, 720);
    assert.equal(classicClip.height, 1280);
    const classicStream = await probeVideoStream(classicClip.filePath);
    assert.equal(classicStream.width, 720);
    assert.equal(classicStream.height, 1280);

    const classicFiles = await readdir(classicOutDir);
    assert.ok(!classicFiles.some((name) => name.startsWith(".overlay-")));

    const classicSrt = parseSubtitleBlocks(await readFile(classicClip.captionFilePath, "utf8"), "srt");
    const classicVtt = parseSubtitleBlocks(await readFile(classicClip.vttFilePath!, "utf8"), "vtt");
    assert.deepEqual(
      classicSrt.map((c) => c.text),
      ["Classic multi-word edited caption", "Second classic line"],
    );
    assert.deepEqual(classicVtt, classicSrt);

    const portraitCrop = { w: 720, h: 320, x: 0, y: 860 };
    const classicGap1 = countBannerPixels(
      await extractBannerRgbPixels(classicClip.filePath, 0.2, portraitCrop),
    );
    const classicActive1 = countBannerPixels(
      await extractBannerRgbPixels(classicClip.filePath, 1.1, portraitCrop),
    );
    const classicGap2 = countBannerPixels(
      await extractBannerRgbPixels(classicClip.filePath, 2.1, portraitCrop),
    );
    const classicActive2 = countBannerPixels(
      await extractBannerRgbPixels(classicClip.filePath, 2.8, portraitCrop),
    );

    assert.equal(classicGap1.darkPill, 0);
    assert.equal(classicGap1.ivory, 0);
    assert.equal(classicGap2.darkPill, 0);
    assert.equal(classicGap2.ivory, 0);
    assert.ok(classicActive1.darkPill > 5000, `Expected classic pill pixels, got ${classicActive1.darkPill}`);
    assert.ok(classicActive1.ivory > 300, `Expected classic ivory text pixels, got ${classicActive1.ivory}`);
    assert.ok(classicActive2.darkPill > 4000, `Expected cue 2 pill pixels, got ${classicActive2.darkPill}`);
    assert.ok(classicActive2.ivory > 200, `Expected cue 2 ivory pixels, got ${classicActive2.ivory}`);

    const boldOutDir = join(burnWorkDir, "bold-landscape");
    const boldClip = await cutter.exportEditedClip({
      mediaPath: sourceVideo,
      outDir: boldOutDir,
      clipId: createClipId(videoId, 1),
      startMs: 0,
      endMs: 3500,
      aspect: "landscape",
      framing: "crop",
      style: "bold",
      cues: [
        {
          startMs: 400,
          endMs: 2000,
          text: "Virality lime bold caption that wraps cleanly across lines",
        },
      ],
    });

    assert.equal(boldClip.captionModeApplied, "burn");
    assert.equal(boldClip.width, 1280);
    assert.equal(boldClip.height, 720);
    const boldFiles = await readdir(boldOutDir);
    assert.ok(!boldFiles.some((name) => name.startsWith(".overlay-")));

    const landscapeCrop = { w: 1280, h: 280, x: 0, y: 420 };
    const boldGapBefore = countBannerPixels(
      await extractBannerRgbPixels(boldClip.filePath, 0.15, landscapeCrop),
    );
    const boldActive = countBannerPixels(
      await extractBannerRgbPixels(boldClip.filePath, 1.1, landscapeCrop),
    );
    const boldGapAfter = countBannerPixels(
      await extractBannerRgbPixels(boldClip.filePath, 2.5, landscapeCrop),
    );

    assert.equal(boldGapBefore.darkPill, 0);
    assert.equal(boldGapBefore.lime, 0);
    assert.equal(boldGapAfter.darkPill, 0);
    assert.equal(boldGapAfter.lime, 0);
    assert.ok(boldActive.darkPill > 5000, `Expected bold pill pixels, got ${boldActive.darkPill}`);
    assert.ok(boldActive.lime > 400, `Expected #c5fa52 lime text/border pixels, got ${boldActive.lime}`);

    const emptyOutDir = join(burnWorkDir, "no-cues");
    const emptyClip = await cutter.exportEditedClip({
      mediaPath: sourceVideo,
      outDir: emptyOutDir,
      clipId: createClipId(videoId, 2),
      startMs: 0,
      endMs: 2000,
      aspect: "portrait",
      framing: "crop",
      style: "bold",
      cues: [{ startMs: 100, endMs: 1500, text: "   " }],
    });

    assert.equal(emptyClip.captionModeApplied, "sidecar");
    assert.equal(emptyClip.width, 720);
    assert.equal(emptyClip.height, 1280);
    assert.equal(await readFile(emptyClip.captionFilePath, "utf8"), "");
    assert.equal(await readFile(emptyClip.vttFilePath!, "utf8"), "WEBVTT\n\n");
    const emptyFiles = await readdir(emptyOutDir);
    assert.ok(!emptyFiles.some((name) => name.startsWith(".overlay-")));
  });
});
