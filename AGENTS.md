# Virality

Context pointers—load on demand when a branch applies:

- **Domain terms**: `GLOSSARY.md` — canonical names for routes, DTOs, tables, and tests.
- **Architecture decisions**: `docs/adr/` — seat/account tenancy (`docs/adr/0001-owner-anchored-seats.md`).
- **Judgement rules**: `CODING_STANDARDS.md` — transaction, side-effect, DTO, and analytics boundaries.
- **Product spec**: `.agent/specs/virality_product_spec.md` — end-to-end flows and acceptance criteria (local gitignored path).
- **Composition root**: `src/server/app.ts` — ports, adapters, services, and Hono routes.
- **Persistence schema**: `src/server/db/schema.ts` — SQLite tables and legacy migrations.
- **Dev email outbox**: `GET /api/dev/outbox` — captured emails (verification, team invites, owner alerts) in dev/test.
- **Custom subagents**: `implementer` (isolated worktree ticket), `merger` (branch integration), `code-reviewer` (post-implementation audit).
- **Session handoffs**: `.handoff/` — local handoff notes (gitignored).
