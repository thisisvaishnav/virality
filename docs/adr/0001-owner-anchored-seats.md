# 0001: Owner-Anchored Seats Instead of a Separate Account Table

## Status

Superseded by [0002: Supabase Auth BFF, Accounts/Seats Split, and Default-Deny Postgres RLS](0002-supabase-auth-bff-and-postgres-rls.md). The decision below is historical. Do not use the legacy tables, session fields, or invite-token storage to implement current behavior.

## Decision

Keep the `users` table as the tenant **Account** owner across existing domain tables (`workspaces`, `sources`, `projects`, `clips`, `minute_ledger`, `topup_packs`) and represent teammates in a normalized `team_seats` table, resolving every authenticated `sessions` row through one shared actor helper (`seat_id IS NULL` for the Account Owner, non-null for an active Member). Enforce globally unique login emails across owners and seats using a single neutral `409` conflict error, hashed single-use expiring invite tokens, and flat workflow access without `Owner/Editor/Reviewer` RBAC (reserving billing, seat administration, and workspace deletion to the Account Owner, while social connect/disconnect is allowed for Members with `actorSeatId` logging and Owner email notification).

## Considered Options

- **Introduce a separate `accounts` + `account_memberships` model**: Rejected for launch because every domain table and service filters by `user_id`/`owner_user_id`; migrating every table and allowing one email across multiple accounts would add login org-picker UX and broad pre-launch churn.
- **Keep `users.team_seats_json` as passive labels**: Rejected because Agency sells 3 included seats plus paid add-on seats for team collaboration, making non-loginable email entries inconsistent with product claims.

## Consequences

- Login remains a single email + password step with no multi-org switcher; inviting an already-registered email returns a neutral conflict error (`409`) that prevents email enumeration.
- Downgrading off Agency warns with the affected teammate count before confirmation and suspends non-owner seats (revoking active sessions) rather than deleting them; returning to Agency or purchasing extra seats reactivates suspended seats FIFO up to `totalSeats`.
- If Virality later needs a single email to join multiple unrelated Agency accounts, we can migrate `users` into an `accounts` entity then without changing workspace or billing semantics.
