# Virality

Context pointers—load on demand when a branch applies:

- **Domain terms**: `GLOSSARY.md` — canonical names for routes, DTOs, tables, and tests.
- **Business rules**: [Current behavior and rule owners](docs/business-rules.md).
- **Architecture decisions**: [ADRs](docs/adr/) — seat/account tenancy and Supabase Auth/Postgres RLS.
- **Judgement rules**: `CODING_STANDARDS.md` — transaction, side-effect, DTO, and analytics boundaries.
- **Product spec**: `.agent/specs/virality_product_spec.md` — end-to-end flows and acceptance criteria (local gitignored path).
- **Composition root**: `src/server/app.ts` — ports, adapters, services, and Hono routes.
- **Persistence schema**: `src/server/db/pg-schema.ts` — Postgres tables and default-deny RLS.
- **Dev email outbox**: `GET /api/dev/outbox` — stub email adapter output in dev/test, including owner alerts. Supabase Auth handles verification and seat invites.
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
