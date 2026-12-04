# Virality Verification Suite

Automated correctness checks protecting `virality` invariants before changes ship.

## Scripts

- [`check-invariants.ts`](check-invariants.ts) (`pnpm verify:invariants`) — Static and structural guards encoding past incident classes (`L-02`, `L-04`, `L-05`, `L-06`, `L-07`):
  - Relative TypeScript imports include explicit `.ts` extensions.
  - `LLM_API_KEY` / `GEMINI_API_KEY` / `OPENAI_API_KEY` resolution stays solely in `src/clip/segmenter/factory.ts`.
  - Active UI routes (`/`, `/dashboard`, `/waitlist`) and `src/server.ts` enforce link-only workflows (zero upload inputs, zero `/api/upload`, `uploadId`/`filePath` rejected).
  - Every `createAppServer(...)` call in `test/` passes `cacheDir`, `clipsDir`, and `benchmarksPath`.
  - Zero `child_process.exec` shell interpolation in `src/`.
  - `src/clip/cutter/ffmpeg.ts` retains boundary `resolve()`, `escapeSubtitlesFilterPath`, and 3-column `ffmpeg -filters` regex.
- [`smoke-server.ts`](smoke-server.ts) (`pnpm verify:smoke`) — Boots an isolated `createAppServer()` with temp `mkdtemp` dirs and real `ffmpeg`, exercises `/`, `/dashboard`, `/waitlist`, `/api/waitlist`, `/api/plan`, `/api/export` (Canvas caption burn), HTTP `206` byte-range streaming, `ffprobe` `720x1280` verification, `/api/clips`, and `/api/benchmarks`, then cleans up its temp directory.
- [`run-all.ts`](run-all.ts) (`pnpm verify`) — Runs strict `tsc` (`--noUnusedLocals --noUnusedParameters`), `check-invariants.ts`, `pnpm test`, and `smoke-server.ts` sequentially.

## Adding a New Check

Whenever a mistake or review finding occurs twice or causes a silent failure (`skills/harden-from-lesson/SKILL.md`), add a check to `check-invariants.ts` with an error message naming the owning file and prove it catches the broken commit/pattern before relying on prose rules.
