# Virality Skill & Capability Evals

`evals/` tests whether our engineering infrastructure—skills, routing descriptions, docs, and core domain behaviors—stays accurate and effective across model upgrades and codebase changes.

## What `pnpm evals` Checks

1. **Skill & Doc Contract Evals**
   - Every `SKILL.md` under `skills/` and `.agents/skills/` has valid YAML frontmatter (`name`, `description`).
   - `skills/verify-virality/SKILL.md` retains `Launch`, `Doctor`, `Drive`, `Evidence`, and `Cleanup` sections, and every file in `skills/verify-virality/features/` retains its 4 required feature-map sections.
   - Every local markdown link across `AGENTS.md`, `skills/`, `knowledge/`, `playbooks/`, `lessons/`, `verification/`, `benchmarks/`, and `evals/` points to a real file on disk.
   - Every documented HTTP route exists in `src/server.ts`.
2. **Task-to-Skill Routing Evals (`skill-routing.json`)**
   - Verifies that realistic `virality` engineering prompts contain strong, non-ambiguous trigger signals matching the intended skill's `name` + `description`. When a skill fails to fire in real usage, tune its frontmatter `description` and add a case here.
3. **Golden Domain Evals (`lessons/incident-log.md`)**
   - Exercises real domain code (`parseTimedtextXml`, `ViralHeuristicSegmenter` against `DEFAULT_VIRAL_CORPUS`, `resolveLlmConfigFromEnv`, `normalizeOverlayCues`) to ensure previously solved failure modes stay permanently fixed.

## Running

```sh
pnpm evals
```

## Adding New Evals

Whenever you add a skill under `skills/` or record a new lesson in `lessons/incident-log.md`:
1. Add routing test cases in `skill-routing.json`.
2. Add a contract or golden domain assertion in `run-evals.ts` if code/data can prove it.
