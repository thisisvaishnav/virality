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
