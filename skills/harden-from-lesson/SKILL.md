---
name: harden-from-lesson
description: "Self-improvement workflow to run after any bugfix, review finding, or operator correction in Virality. Encodes the lesson at the highest structural layer (types, verification/check-invariants.ts, test/, evals/, lessons/incident-log.md, and AGENTS.md)."
---

# Harden From Lesson

Turn every solved bug, review finding, or operator correction into permanent, automated protection inside `/Users/bombermac/opensource/virality`.

## 1. Classify the Failure

Identify what allowed the mistake:
- **Duplicate source of truth** (e.g., two places reading `GEMINI_API_KEY` or parsing YouTube URLs)
- **Boundary leak** (e.g., unescaped paths passed to `ffmpeg`, unisolated `cacheDir` in tests, unvalidated `startMs >= durationMs`)
- **Host/tool assumption** (e.g., assuming `yt-dlp` on `PATH` instead of `uvx yt-dlp`, or assuming `libass` on macOS)
- **Doc/skill drift** (e.g., referencing removed routes or stale UI files)

## 2. Climb the Prevention Ladder (Highest Effective Level First)

1. **Architecture / Single Owner:** Consolidate state or config in one module and delete duplicate paths.
2. **Type System (`tsconfig.json`):** Enforce via branded types (`VideoId`, `ClipId`), `strict`, `noUncheckedIndexedAccess`, or exhaustive `never` switches.
3. **Static / Structural Check (`verification/check-invariants.ts`):** Add a repo-wide invariant check whose error message names the owning file and required fix. Prove it fails if the mistake is reintroduced!
4. **Behavioral Test (`test/*.test.ts` or `verification/smoke-server.ts`):** Add a focused test asserting user-observable behavior (not mocks of internals).
5. **Skill Eval (`evals/skill-routing.json` / `evals/run-evals.ts`):** Add a contract or routing case if an agent failed to invoke the right skill or violated a skill rule.
6. **Prose (`lessons/incident-log.md`, `knowledge/`, `skills/`, `AGENTS.md`):** Record concise root cause, structural check, and only judgment calls code cannot catch.

## 3. Record & Re-Verify

1. Append a new row to `.audit/decisions.tsv` (`ts`, `phase`, `decision`, `why`, `evidence`, `result`). Never mutate prior rows; append a superseding row if revising an earlier record.
2. Run `pnpm verify` and `pnpm evals` after all edits and confirm 100% pass.
