# Virality

Multi-seat video clipping app (React/Vite SPA + Hono BFF + Supabase Auth/Postgres).

## Runtime & architecture
- **Dual entrypoints**: `src/server/worker.ts` (Cloudflare Worker; requires `HYPERDRIVE` in prod, `mediaGenerationAvailable: false`) vs `src/server/index.ts` (Node; direct `DATABASE_URL`, `VIRALITY_MEDIA_MODE` selects stub/node/staging/hosted media).
- **Routes & layers**: put new signed-in browser routes under `/dashboard` (keep `/app` alias) and APIs under `/api`. Keep `src/shared/` independent of client/server, and keep client/server imports isolated and acyclic (`scripts/audit-dependencies.ts`).
- **Route & adapter lint**: validate JSON bodies in `src/server/routes/` with `parseJsonBody()` or `.safeParse()`; inject ports from `src/server/app.ts` (`scripts/lint.ts` forbids raw `.parse()` in routes and `adapters/stubs` imports in services/routes).

## Context pointers
- **Domain terms**: `GLOSSARY.md` — canonical names for routes, DTOs, tables, and tests.
- **Business rules**: [docs/business-rules.md](docs/business-rules.md) — capability gates, framing/background split, trial, processing minutes, retention.
- **Architecture decisions**: [docs/adr/](docs/adr/) — current tenancy, Supabase Auth, and default-deny RLS model (0002 supersedes 0001).
- **Judgement rules**: `CODING_STANDARDS.md` — transactions, post-commit side effects, Owner/Member symmetry, analytics, DTO mapping.
- **Studio UI & deployment**: [docs/ui/studio.md](docs/ui/studio.md) (`AppShell`, shared primitives, lazy routes, `design-system-audit`, `waiting-surface`); [docs/deployment.md](docs/deployment.md) (Worker, local/hosted Node FFmpeg/Whisper, canary gates).
- **Specs & core files**: `.agent/specs/virality_product_spec.md` (local gitignored path); `src/server/app.ts` (ports, adapters, services, routes); `src/server/db/pg-schema.ts` (Postgres tables, `seq` ordering, default-deny RLS).
- **Shared contracts & dev outbox**: `src/shared/plans.ts` (plan limits/entitlements), `src/shared/types.ts` (symmetric DTOs), `GET /api/dev/outbox` (stub owner alerts; Supabase Auth handles verification/invites).

## Verification
- **Required gate**: run `pnpm check` (lint, dep audit, typecheck, Vitest unit/integration, Vite build); CI (`.github/workflows/ci.yml`) also runs `wrangler deploy --dry-run` and `pnpm benchmark`.
- **Test DB & E2E**: set `TEST_DATABASE_URL` to a dedicated direct/session Postgres DB (never `:6543` transaction pooler or prod; `pnpm db:setup --reset` drops tables). Run `pnpm test:e2e --skip-build [suite]` (Chromium); real-media/STT tests require `VIRALITY_REAL_MEDIA_TESTS=1` / `VIRALITY_REAL_STT=1` plus local FFmpeg/Whisper ([docs/deployment.md](docs/deployment.md)).
- **Doc contract**: `test/unit/docs-navigation.test.ts` caps `AGENTS.md` under 35 lines and verifies tracked Markdown links.

## Workflow & graphify
- **Subagents & handoffs**: `implementer` (isolated worktree ticket), `merger` (branch integration), `code-reviewer` (post-implementation audit); local notes live in `.handoff/` (gitignored).
- **Knowledge graph**: graphify-out/ holds god nodes, community structure, and cross-file relationships. When the user types `/graphify`, use the installed graphify skill or instructions first.
- **Querying**: when graphify-out/graph.json exists, start codebase questions with `graphify query "<question>"` (`graphify path "<A>" "<B>"` for relationships, `graphify explain "<concept>"` for concepts; smaller than GRAPH_REPORT.md or raw grep). Dirty graphify-out/ files are expected after hooks/incremental updates; only skip if the task is about stale/incorrect graph output or the user opts out.
- **Navigation & updates**: use graphify-out/wiki/index.md (if present) for broad navigation instead of raw source browsing, read graphify-out/GRAPH_REPORT.md only for broad architecture review or fallback, and run `graphify update .` (AST-only, no API cost) after modifying code.
