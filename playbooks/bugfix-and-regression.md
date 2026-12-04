# Playbook: Bugfix & Regression Prevention

Use this workflow when triaging any failing test, HTTP error, caption split, or FFmpeg bug.

## Steps

1. **Reproduce Before Editing:**
   - Write or isolate the minimal failing reproduction (prefer synthetic `lavfi` video or fixture XML over flaky live network calls).
   - If the failure involves captions or FFmpeg, follow `skills/debug-caption-and-cut-pipeline/SKILL.md`.
2. **Trace to Root Cause:**
   - Find the first boundary where the invariant broke (`parseVideoId`, `parseTimedtextXml`, `resolve()`, `escapeSubtitlesFilterPath`, `normalizeOverlayCues`, `server.ts` request parser).
   - Fix at the boundary rather than adding defensive downstream workarounds.
3. **Verify the Fix + Failure Mode:**
   - Confirm the new test fails before your fix and passes after it.
   - Confirm sibling call sites (`cli.ts`, `server.ts`, `benchmark/runner.ts`) do not repeat the same pattern.
4. **Prevent Recurrence (`skills/harden-from-lesson/SKILL.md`):**
   - If a repo-wide invariant can catch the class statically, add it to `verification/check-invariants.ts`.
   - Add an entry to `lessons/incident-log.md` and append a row to `.audit/decisions.tsv`.
5. **Run Full Gates:**
   - `pnpm verify && pnpm evals`
