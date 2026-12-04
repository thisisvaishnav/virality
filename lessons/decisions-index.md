# Architectural Decisions Index

Canonical logs and decision records across the repository:

1. [`.audit/decisions.tsv`](../.audit/decisions.tsv) — Append-only decision trail (`ts`, `phase`, `decision`, `why`, `evidence`, `result`) covering framing, architecture, units 1–5, review pivots, escaping fixes, and audit resolutions.
2. [`DESIGN_PRINCIPLES.md`](../DESIGN_PRINCIPLES.md) — Confirmed stack choices, single-owner rules, canonical TypeScript contracts, viral selection strategy, and reliability constraints.
3. [`notes/README.md`](../notes/README.md) & [`notes/benchmarks.json`](../notes/benchmarks.json) — Live YouTube corpus findings, segmenter comparison, `ffmpeg` concurrency benchmarks, and per-function telemetry baseline.
4. [`docs/superpowers/specs/2026-12-03-virality-website-design.md`](../docs/superpowers/specs/2026-12-03-virality-website-design.md) — Product boundaries for `/` (`home.html`) and `/dashboard` (`dashboard.html`) link-only clip studio.

## When to Record a New Decision

Append to `.audit/decisions.tsv` (never mutate prior rows; append a superseding row when revising) and summarize durable lessons in [incident-log.md](incident-log.md) whenever:
- a new bug class or host-tool constraint is uncovered,
- a module boundary or canonical type changes, or
- a benchmark changes a default parameter (concurrency, framing, timeout, model, or scoring weight).
