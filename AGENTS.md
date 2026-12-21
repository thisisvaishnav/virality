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
- **Studio UI**: [docs/ui/studio.md](docs/ui/studio.md) — `AppShell`, shared primitives, lazy routes, `design-system-audit` and `waiting-surface` checks.
- **Deployment & native media**: [docs/deployment.md](docs/deployment.md) — Cloudflare Worker, local/hosted Node FFmpeg/Whisper, canary gates.
- **Product spec**: `.agent/specs/virality_product_spec.md` — end-to-end flows and acceptance criteria (local gitignored path).
- **Composition root**: `src/server/app.ts` — ports, adapters, services, and Hono routes.
- **Persistence schema**: `src/server/db/pg-schema.ts` — Postgres tables, `seq` ordering, and default-deny RLS.
- **Shared contracts**: `src/shared/plans.ts` (plan limits/entitlements) and `src/shared/types.ts` (symmetric DTOs).
- **Dev email outbox**: `GET /api/dev/outbox` — stub email adapter output in dev/test (owner alerts). Supabase Auth handles verification and seat invites.

## Verification
- **Required gate**: run `pnpm check` (lint, dep audit, typecheck, Vitest unit/integration, Vite build); CI (`.github/workflows/ci.yml`) also runs `wrangler deploy --dry-run` and `pnpm benchmark`.
- **Test DB**: set `TEST_DATABASE_URL` to a dedicated direct/session Postgres DB (never `:6543` transaction pooler or production); `pnpm db:setup --reset` drops tables.
- **E2E & native media**: `pnpm test:e2e --skip-build [suite]` (Chromium). Real-media framing/speech tests require `VIRALITY_REAL_MEDIA_TESTS=1` / `VIRALITY_REAL_STT=1` plus local FFmpeg/Whisper (see [docs/deployment.md](docs/deployment.md)).
- **Doc contract**: `test/unit/docs-navigation.test.ts` caps `AGENTS.md` under 35 lines and verifies tracked Markdown links.

## Workflow
- **Custom subagents**: `implementer` (isolated worktree ticket), `merger` (branch integration), `code-reviewer` (post-implementation audit).
- **Session handoffs**: `.handoff/` — local handoff notes (gitignored).

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- Dirty graphify-out/ files are expected after hooks or incremental updates; dirty graph files are not a reason to skip graphify. Only skip graphify if the task is about stale or incorrect graph output, or the user explicitly says not to use it.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
