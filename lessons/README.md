# Virality Engineering Lessons

Every mistake, production quirk, host-tool surprise, and review catch in `virality` is recorded here once we understand its root cause and have encoded protection against it.

## Format

Each entry records:
1. **Symptom** — what failed or misled an engineer/agent.
2. **Root Cause** — the underlying mechanism in code, FFmpeg, YouTube Innertube, or test setup.
3. **Structural Fix & Enforcement** — the owning file fixed and the automated check (`test/`, `verification/`, `tsconfig.json`) that prevents regression.

## Files

- [incident-log.md](incident-log.md) — Chronological log of verified failures, fixes, and host constraints in `virality`.
- [decisions-index.md](decisions-index.md) — Quick index linking `.audit/decisions.tsv`, `DESIGN_PRINCIPLES.md`, `notes/README.md`, and `docs/superpowers/specs/`.
