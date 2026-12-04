# Playbook: Self-Improvement Retrospective

Run periodically or after major feature waves / operator corrections to keep `virality`'s engineering infrastructure accurate and tightening over time.

## Steps

1. **Audit Recent History:**
   - Inspect `git log -n 15 --stat`, recent rows in `.audit/decisions.tsv`, and any new entries in `lessons/incident-log.md`.
2. **Hunt Repeated Mistake Classes:**
   - Any mistake class observed twice (or caught during code review / live testing) must move up the prevention ladder:
     - Architecture / single owner
     - TypeScript check
     - `verification/check-invariants.ts` rule
     - `test/` or `verification/smoke-server.ts` assertion
     - `evals/` contract or routing case
3. **Prune Stale Rules & Verify Doc Truth:**
   - Run `pnpm evals` to catch stale file paths, missing skill sections, or unmounted route references.
   - Remove prose rules that are now structurally guaranteed by `verification/` or `tsconfig.json`.
4. **Re-Run Everything:**
   - `pnpm verify && pnpm benchmark:check && pnpm evals`
   - Log the retro result in `.audit/decisions.tsv`.
