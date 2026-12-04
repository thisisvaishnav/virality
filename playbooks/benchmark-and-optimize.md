# Playbook: Benchmarking & Optimization

Use this workflow before changing performance-sensitive code (`viral-heuristic.ts`, `ffmpeg.ts`, `caption-burn.ts`, `youtube-ytdlp.ts`) or reporting timing numbers.

## Steps

1. **Check Baseline & Host Context:**
   - Inspect `notes/benchmarks.json` and `notes/README.md` for existing baselines and limiters.
   - Record current `node -v`, CPU core count, and `uptime` load average.
2. **Run Deterministic Baseline Check:**
   ```sh
   pnpm benchmark:check
   ```
   Verify `viral` keeps `100%` accuracy (`cleanBoundaryRate`, `introOutroFreeRate`, `viralHitRate`) and `0` errors on both segmentation and `720x1280` encoding.
3. **Benchmark Changes Properly (`src/benchmark/runner.ts`):**
   - Run interleaved rounds (`>= 5` per side for comparisons; `pnpm benchmark -- --iterations 5` or `--live --cache ./.cache/media` when evaluating YouTube/LLM).
   - Inspect `TelemetryCollector` `functionSummary` to verify the changed function actually ran and see its exact share of wall-clock time.
   - Check error counts and verify output video dimensions (`ffprobe`) rather than trusting elapsed time alone.
4. **Report Honest Numbers:**
   - Always report **median**, **range** (`min` to `max`), **rounds**, **error count**, and the **named limiter** (e.g., `libx264` CPU saturation vs HTTPS LLM round-trip).
   - Never mix offline synthetic runs with `--live` YouTube runs in one claim.
5. **Persist Baseline Only on Verified Code:**
   - If intentionally updating `notes/benchmarks.json`, re-run after your final edit and verify `notes/README.md` matches the exact generated metrics.
