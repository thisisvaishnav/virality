# Coding Standards

Non-mechanical judgement rules beyond static checks:

## Transactions and Post-Commit Side Effects
- Wrap multi-step Postgres mutations in `runPgTransaction` (`src/server/db/pg-client.ts`).
- Dispatch side effects after commit when possible; compensate external calls that must occur before commit if the transaction fails.

## Domain Naming Alignment
- Match the [domain glossary](GLOSSARY.md) (**Account**, **Account Owner**, **Seat**, **Member**, **Actor**, **Workspace**) in route contracts, services, DTOs, schema, and test names; replace legacy synonyms when modifying a surface.

## Symmetric Owner and Member Boundaries
- Resolve every authenticated request through one `Actor` (`src/server/routes/middleware.ts`), keeping workflow access flat across Account Owner and active Member seats under the [current tenancy decision](docs/adr/0002-supabase-auth-bff-and-postgres-rls.md).
- Gate billing, seat administration, and workspace deletion with `requireOwner()`.
- Return symmetric DTOs (`src/shared/types.ts`) for shared account state; store personal UI preferences on the owner’s `accounts` row or the active member’s `account_seats` row. Do not share a personal preference across seats.

## Analytics Over Write-Only Audit Tables
- Record lifecycle, seat, and connection audit events via `AnalyticsService.track` (`src/server/services/analytics.ts`) instead of creating write-only tables without a read path or UI consumer.
