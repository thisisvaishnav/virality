# Coding Standards

Non-mechanical judgement rules beyond static checks:

## Transactions and Post-Commit Side Effects
- Wrap multi-step SQLite mutations in `runInTransaction` (`src/server/db/database.ts`).
- Queue emails and external adapter dispatches inside the transaction and invoke them only after commit so rollbacks never leak external side effects.

## Domain Naming Alignment
- Match `GLOSSARY.md` (**Account**, **Account Owner**, **Seat**, **Member**, **Actor**, **Workspace**) in route contracts, services, DTOs, schema, and test names; replace legacy synonyms when modifying a surface.

## Symmetric Owner and Member Boundaries
- Resolve every authenticated request through one `Actor` (`src/server/routes/middleware.ts`), keeping workflow access flat across Account Owner and active Member seats per `docs/adr/0001-owner-anchored-seats.md`.
- Gate billing, seat administration, and workspace deletion with `requireOwner()`.
- Return symmetric DTOs (`src/shared/types.ts`) for shared account state; store personal UI preferences per actor (owner row vs active `team_seats` row) rather than bleeding across seats.

## Analytics Over Write-Only Audit Tables
- Record lifecycle, seat, and connection audit events via `AnalyticsService.track` (`src/server/services/analytics.ts`) instead of creating write-only tables without a read path or UI consumer.
