import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { parseBenchmarkCliArgs } from "../src/benchmark/cli.ts";
import {
  DEFAULT_VIRAL_CORPUS,
  buildScaleTimeline,
  evaluateProposals,
} from "../src/benchmark/corpus.ts";
import {
  DEFAULT_BENCHMARKS_PATH,
  benchmarkSegmenters,
  loadSavedBenchmarkReport,
  runBenchmarks,
  saveBenchmarkReport,
} from "../src/benchmark/runner.ts";
import type { ClipSegmenter } from "../src/clip/ports.ts";
import { createClipId, type ClipProposal } from "../src/clip/types.ts";

describe("Benchmark corpus & evaluateProposals", () => {
  it("scores clean gold spans at 1.0 and penalizes trap and mid-sentence spans", () => {
    const { timeline, goldViralSpans, trapSpans } = DEFAULT_VIRAL_CORPUS;

    const cleanProposals: ClipProposal[] = goldViralSpans.map((span, idx) => ({
      id: createClipId(timeline.videoId, idx),
      startMs: span.startMs,
      endMs: span.endMs,
      score: 0.9,
      reason: span.label,
    }));

    const cleanMetrics = evaluateProposals(timeline, cleanProposals, goldViralSpans, trapSpans);
    assert.deepEqual(cleanMetrics, {
      clipCount: 3,
      cleanBoundaryRate: 1,
      introOutroFreeRate: 1,
      viralHitRate: 1,
    });

    const mixedProposals: ClipProposal[] = [
      // Trap 1: Intro greeting (clean sentences, but overlaps intro trapSpan)
      {
        id: createClipId(timeline.videoId, 0),
        startMs: 0,
        endMs: 38800,
        score: 0.8,
        reason: "Intro trap",
      },
      // Trap 2: Mid-sentence unresolved start + dangling end
      {
        id: createClipId(timeline.videoId, 1),
        startMs: 39400,
        endMs: 77600,
        score: 0.7,
        reason: "Mid-sentence fragment",
      },
      // Clean Gold 1
      {
        id: createClipId(timeline.videoId, 2),
        startMs: 78300,
        endMs: 107100,
        score: 0.9,
        reason: "Gold nugget",
      },
    ];

    const mixedMetrics = evaluateProposals(timeline, mixedProposals, goldViralSpans, trapSpans);
    assert.equal(mixedMetrics.clipCount, 3);
    assert.equal(mixedMetrics.cleanBoundaryRate, 0.6667);
    assert.equal(mixedMetrics.introOutroFreeRate, 0.6667);
    assert.equal(mixedMetrics.viralHitRate, 0.3333);

    const emptyMetrics = evaluateProposals(timeline, [], goldViralSpans, trapSpans);
    assert.deepEqual(emptyMetrics, {
      clipCount: 0,
      cleanBoundaryRate: 0,
      introOutroFreeRate: 0,
      viralHitRate: 0,
    });
  });

  it("builds a non-overlapping scale timeline of exact requested cue count", () => {
    const timeline = buildScaleTimeline(1500);
    assert.equal(timeline.cues.length, 1500);
    for (let i = 1; i < timeline.cues.length; i++) {
      assert.ok(timeline.cues[i]!.startMs >= timeline.cues[i - 1]!.endMs);
    }
  });
});

describe("Benchmark runner interleaving, error counting, and persistence", () => {
  let tempDir = "";

  after(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("interleaves segmenter rounds and counts both thrown and reported call errors", async () => {
    const callOrder: string[] = [];
    let segBCorpusCalls = 0;
    let segCFallbackErrors = 0;

    const goldProposal: ClipProposal = {
      id: createClipId(DEFAULT_VIRAL_CORPUS.timeline.videoId, 0),
      startMs: DEFAULT_VIRAL_CORPUS.goldViralSpans[0]!.startMs,
      endMs: DEFAULT_VIRAL_CORPUS.goldViralSpans[0]!.endMs,
      score: 0.9,
      reason: "Gold",
    };

    const segA: ClipSegmenter = {
      async propose() {
        callOrder.push("seg-a");
        return [goldProposal];
      },
    };

    const segB: ClipSegmenter = {
      async propose(timeline) {
        callOrder.push("seg-b");
        if (timeline.cues.length === DEFAULT_VIRAL_CORPUS.timeline.cues.length) {
          segBCorpusCalls += 1;
          if (segBCorpusCalls === 2) {
            throw new Error("Simulated transient segmenter failure");
          }
        }
        return [goldProposal];
      },
    };

    const segC: ClipSegmenter = {
      async propose(timeline) {
        callOrder.push("seg-c");
        if (timeline.cues.length === DEFAULT_VIRAL_CORPUS.timeline.cues.length) {
          segCFallbackErrors += 1;
        }
        return [goldProposal];
      },
    };

    const rows = await benchmarkSegmenters(
      [
        {
          name: "seg-a",
          mode: "local",
          segmenter: segA,
          corpusRounds: 3,
          scaleRounds: 2,
          limiter: "test-a",
        },
        {
          name: "seg-b",
          mode: "local",
          segmenter: segB,
          corpusRounds: 3,
          scaleRounds: 2,
          limiter: "test-b",
        },
        {
          name: "seg-c",
          mode: "live-llm",
          segmenter: segC,
          corpusRounds: 3,
          scaleRounds: 0,
          getCallErrorCount: () => segCFallbackErrors,
          limiter: "test-c",
        },
      ],
      DEFAULT_VIRAL_CORPUS,
      buildScaleTimeline(12),
      3,
    );

    // 3 corpus rounds of [seg-a, seg-b, seg-c], then 2 scale rounds of [seg-a, seg-b]
    assert.deepEqual(callOrder, [
      "seg-a",
      "seg-b",
      "seg-c",
      "seg-a",
      "seg-b",
      "seg-c",
      "seg-a",
      "seg-b",
      "seg-c",
      "seg-a",
      "seg-b",
      "seg-a",
      "seg-b",
    ]);

    const rowA = rows.find((r) => r.name === "seg-a");
    const rowB = rows.find((r) => r.name === "seg-b");
    const rowC = rows.find((r) => r.name === "seg-c");
    assert.ok(rowA && rowB && rowC);

    assert.equal(rowA.errors, 0);
    assert.equal(rowA.iterations, 3);
    assert.equal(rowA.viralHitRate, 1);

    assert.equal(rowB.errors, 1);
    assert.equal(rowB.iterations, 3);
    assert.ok(rowB.minMs >= 0 && rowB.medianMs >= rowB.minMs && rowB.maxMs >= rowB.medianMs);

    assert.equal(rowC.errors, 3);
    assert.equal(rowC.medianMs, 0);
  });

  it("parses benchmark CLI flags and saves/loads validated reports", async () => {
    const defaults = parseBenchmarkCliArgs([]);
    assert.equal(defaults.outPath, DEFAULT_BENCHMARKS_PATH);
    assert.equal(defaults.includeEncoding, true);
    assert.equal(defaults.includeLive, false);

    const parsed = parseBenchmarkCliArgs([
      "--",
      "--iterations",
      "4",
      "--no-encode",
      "--live",
      "--out",
      "tmp/out.json",
      "--url",
      "https://www.youtube.com/watch?v=3FGRgi9QxwY",
    ]);
    assert.equal(parsed.iterations, 4);
    assert.equal(parsed.includeEncoding, false);
    assert.equal(parsed.includeLive, true);
    assert.equal(parsed.outPath, "tmp/out.json");
    assert.equal(parsed.liveVideoUrl, "https://www.youtube.com/watch?v=3FGRgi9QxwY");

    assert.throws(() => parseBenchmarkCliArgs(["--iterations", "0"]));
    assert.throws(() => parseBenchmarkCliArgs(["--unknown"]));

    tempDir = await mkdtemp(join(tmpdir(), "virality-bench-io-"));
    const missing = await loadSavedBenchmarkReport(join(tempDir, "does-not-exist.json"));
    assert.equal(missing, null);

    const invalidPath = join(tempDir, "invalid.json");
    await writeFile(invalidPath, '{"bad": true}', "utf8");
    assert.equal(await loadSavedBenchmarkReport(invalidPath), null);

    const reportPath = join(tempDir, "report.json");
    const report = await runBenchmarks({
      iterations: 2,
      includeEncoding: false,
      includeLive: false,
      outPath: reportPath,
    });
    const reloaded = await loadSavedBenchmarkReport(reportPath);
    assert.deepEqual(reloaded, report);

    const directSavePath = join(tempDir, "nested", "direct-report.json");
    await saveBenchmarkReport(report, directSavePath);
    const reloadedDirect = await loadSavedBenchmarkReport(directSavePath);
    assert.deepEqual(reloadedDirect, report);
  });
});

describe("Full runBenchmarks (real ffmpeg portrait encoding & telemetry)", () => {
  it("benchmarks segmentation and portrait 720x1280 sequential vs parallel ffmpeg with zero errors", async () => {
    const report = await runBenchmarks({
      iterations: 3,
      includeEncoding: true,
      includeLive: false,
    });

    assert.equal(report.corpusName, DEFAULT_VIRAL_CORPUS.name);
    assert.ok(report.host.cpuCount >= 1);
    assert.equal(report.host.nodeVersion, process.version);

    assert.equal(report.segmentation.length, 2);
    const pauseRow = report.segmentation.find((r) => r.name === "pause");
    const viralRow = report.segmentation.find((r) => r.name === "viral");
    assert.ok(pauseRow && viralRow);

    assert.equal(pauseRow.mode, "local");
    assert.equal(pauseRow.errors, 0);
    assert.equal(pauseRow.iterations, 3);
    assert.ok(pauseRow.scaling1500CuesMedianMs > 0);

    assert.equal(viralRow.mode, "local");
    assert.equal(viralRow.errors, 0);
    assert.equal(viralRow.iterations, 3);
    assert.equal(viralRow.introOutroFreeRate, 1);
    assert.equal(viralRow.viralHitRate, 1);
    assert.ok(viralRow.viralHitRate >= pauseRow.viralHitRate);
    assert.ok(viralRow.scaling1500CuesMedianMs > 0);

    assert.equal(report.encoding.length, 2);
    const seqRow = report.encoding.find((r) => r.name === "portrait-seq-1");
    const parRow = report.encoding.find((r) => r.name === "portrait-par-3");
    assert.ok(seqRow && parRow);

    for (const row of [seqRow, parRow]) {
      assert.equal(row.aspect, "portrait");
      assert.equal(row.framing, "crop");
      assert.equal(row.clipCount, 3);
      assert.equal(row.iterations, 3);
      assert.equal(row.errors, 0);
      assert.equal(row.verifiedDimensions, "720x1280");
      assert.ok(row.totalOutputBytes > 0);
      assert.ok(row.minMs > 0);
      assert.ok(row.medianMs >= row.minMs && row.maxMs >= row.medianMs);
    }
    assert.equal(seqRow.concurrency, 1);
    assert.equal(parRow.concurrency, 3);

    assert.ok(report.pipelineTelemetry);
    assert.ok(report.pipelineTelemetry.totalMs > 0);
    assert.ok(report.pipelineTelemetry.videoCutAndCaptionMs > 0);
    assert.ok(report.pipelineTelemetry.functionSummary.length > 0);

    const fnNames = report.pipelineTelemetry.functionSummary.map((f) => f.fn);
    assert.ok(fnNames.includes("cut.ffmpegEncode"));
    assert.ok(fnNames.includes("refine.detectSilenceWindow"));
    assert.ok(fnNames.includes("segment.scoreCandidates"));
  });
});
