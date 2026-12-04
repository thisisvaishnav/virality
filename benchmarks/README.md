# Virality Benchmarks & Regression Guard

`virality` houses its core interleaved benchmark engine in [`../src/benchmark/`](../src/benchmark/runner.ts) (`pnpm benchmark`) and stores the committed baseline in [`../notes/benchmarks.json`](../notes/benchmarks.json).

## Tools Here

- [`regression-check.ts`](regression-check.ts) (`pnpm benchmark:check`) — Runs offline segmentation + real `ffmpeg` `720x1280` portrait encoding checks in an isolated run and verifies:
  - `viral` segmenter keeps `100%` clean boundaries, `100%` intro/outro avoidance, `100%` viral hit rate, and `0` errors.
  - `viral` 1,500-cue median latency beats `pause` and stays under the `100 ms` `O(N^2)` guard ceiling.
  - `portrait-seq-1` and `portrait-par-3` produce valid `720x1280` H.264 outputs with `0` errors and matching byte counts.
  - Prints live deltas against [`../notes/benchmarks.json`](../notes/benchmarks.json) along with host load average (`loadAvg1m`).

## Benchmark Reporting Standard

Never claim a speedup or regression unless you include:
1. Verdict (`faster`, `slower`, `no measurable difference`, or `inconclusive`)
2. Median and full range (`min` to `max`) across interleaved rounds (`>= 5` for comparisons)
3. Error count (`0` required for valid comparison) and output verification (`ffprobe` dimensions / corpus accuracy)
4. Named bottleneck/limiter (`libx264` CPU cores, single-thread JS regex + prefix sums, HTTPS LLM round-trip)
5. Host conditions (`node -v`, core count, `loadAvg1m`)
