# Feature: Benchmarks & Per-Function Telemetry

## Sub-features
- `GET /api/benchmarks` returning saved `report` (`notes/benchmarks.json` or configured `benchmarksPath`) plus `lastTelemetry`.
- `POST /api/benchmarks/run` executing `runBenchmarks` and persisting when writable.
- `pnpm benchmark` (`src/benchmark/cli.ts`) and `pnpm benchmark:check` (`benchmarks/regression-check.ts`).

## How to get to it (user POV)
Hit `GET /api/benchmarks` or run `pnpm benchmark` / `pnpm benchmark:check` to inspect segmentation accuracy, 1,500-cue scaling, `720x1280` sequential vs parallel encoding speedups, and per-function timings.

## Driving it with CLI / HTTP
1. `pnpm benchmark:check` runs offline segmentation + `ffmpeg` portrait checks and validates accuracy (`100%` on corpus for `viral`) and dimensions (`720x1280`, `0` errors).
2. `GET /api/benchmarks` -> `200`, `{ report, lastTelemetry }`.
3. `POST /api/benchmarks/run` with `{ iterations: 2, includeEncoding: true, includeLive: false }` -> `200`, `report.segmentation` and `report.encoding` populated with `0` errors.

## Gotchas
- `notes/benchmarks.json` is committed baseline data; never run `POST /api/benchmarks/run` against the default `benchmarksPath` during automated verification.
- Live benchmark `--live` hits YouTube and Gemini/LLM APIs and reports `loadAvg1m` and error counts.
