# Virality Technical Knowledge Base

This directory captures verified technical understanding of the `virality` codebase and its host dependencies. Unlike `lessons/` (which captures mistakes and why decisions were made) or `playbooks/` (which captures step-by-step procedures), `knowledge/` documents **how the system actually works today**.

## Files

- [architecture.md](architecture.md) — End-to-end pipeline stages, module ownership boundaries, canonical contracts, HTTP API surface, and UI routes.
- [media-and-ffmpeg.md](media-and-ffmpeg.md) — YouTube Innertube `srv3` XML parsing, `yt-dlp` / `uvx` acquisition, macOS `ffmpeg` 8.0.1 constraints, two-level filtergraph escaping, `@napi-rs/canvas` overlay burning, and HTTP `206` byte-range streaming.
- [segmentation-and-scoring.md](segmentation-and-scoring.md) — `PauseSemanticSegmenter`, `ViralHeuristicSegmenter` prefix-sum + 100-bucket scoring, `HybridViralSegmenter` top-K funnel + clean backfill, and `LlmSemanticSegmenter`.

## Maintenance Rule

When a PR changes module boundaries, HTTP routes, FFmpeg filter pipelines, or segmentation heuristics, update the matching `knowledge/*.md` file in the same change and verify every referenced file path and symbol with `pnpm evals`.
