import assert from "node:assert/strict";
import { loadSavedBenchmarkReport, DEFAULT_BENCHMARKS_PATH, runBenchmarks } from "../src/benchmark/runner.ts";

async function main(): Promise<void> {
  const baseline = await loadSavedBenchmarkReport(DEFAULT_BENCHMARKS_PATH);
  const current = await runBenchmarks({
    iterations: 3,
    includeEncoding: true,
    includeLive: false,
  });

  const viralRow = current.segmentation.find((r) => r.name === "viral");
  const pauseRow = current.segmentation.find((r) => r.name === "pause");
  assert.ok(viralRow, "Expected viral segmenter row in benchmark output");
  assert.ok(pauseRow, "Expected pause segmenter row in benchmark output");

  assert.equal(viralRow.errors, 0, "viral segmenter reported errors");
  assert.equal(pauseRow.errors, 0, "pause segmenter reported errors");
  assert.equal(viralRow.cleanBoundaryRate, 1, "viral cleanBoundaryRate regressed below 1");
  assert.equal(viralRow.introOutroFreeRate, 1, "viral introOutroFreeRate regressed below 1");
  assert.equal(viralRow.viralHitRate, 1, "viral viralHitRate regressed below 1");
  assert.ok(
    viralRow.scaling1500CuesMedianMs < 100,
    `viral 1500-cue median (${viralRow.scaling1500CuesMedianMs}ms) exceeded 100ms guard`,
  );
  assert.ok(
    viralRow.scaling1500CuesMedianMs < pauseRow.scaling1500CuesMedianMs,
    `Expected viral (${viralRow.scaling1500CuesMedianMs}ms) < pause (${pauseRow.scaling1500CuesMedianMs}ms) at 1500 cues`,
  );

  const seqRow = current.encoding.find((r) => r.name === "portrait-seq-1");
  const parRow = current.encoding.find((r) => r.name === "portrait-par-3");
  assert.ok(seqRow, "Expected portrait-seq-1 encoding row");
  assert.ok(parRow, "Expected portrait-par-3 encoding row");
  assert.equal(seqRow.errors, 0);
  assert.equal(parRow.errors, 0);
  assert.equal(seqRow.verifiedDimensions, "720x1280");
  assert.equal(parRow.verifiedDimensions, "720x1280");
  assert.ok(seqRow.totalOutputBytes > 0);
  assert.equal(seqRow.totalOutputBytes, parRow.totalOutputBytes);

  assert.ok(
    current.pipelineTelemetry && current.pipelineTelemetry.functionSummary.length > 0,
    "Expected synthetic pipelineTelemetry functionSummary",
  );

  const baseViral = baseline?.segmentation.find((r) => r.name === "viral");
  const basePar = baseline?.encoding.find((r) => r.name === "portrait-par-3");

  process.stdout.write(
    JSON.stringify(
      {
        ok: true,
        host: current.host,
        viral: {
          medianMs: viralRow.medianMs,
          rangeMs: [viralRow.minMs, viralRow.maxMs],
          scaling1500CuesMedianMs: viralRow.scaling1500CuesMedianMs,
          baseline1500CuesMedianMs: baseViral?.scaling1500CuesMedianMs ?? null,
          cleanBoundaryRate: viralRow.cleanBoundaryRate,
          introOutroFreeRate: viralRow.introOutroFreeRate,
          viralHitRate: viralRow.viralHitRate,
        },
        encoding: {
          seqMedianMs: seqRow.medianMs,
          par3MedianMs: parRow.medianMs,
          baselinePar3MedianMs: basePar?.medianMs ?? null,
          verifiedDimensions: parRow.verifiedDimensions,
          totalOutputBytes: parRow.totalOutputBytes,
        },
      },
      null,
      2,
    ) + "\n",
  );
}

main().catch((err) => {
  process.stderr.write(`Benchmark regression check failed: ${String(err)}\n`);
  process.exitCode = 1;
});
