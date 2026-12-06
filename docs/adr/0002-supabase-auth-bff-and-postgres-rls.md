# 0002: Supabase Auth BFF, Accounts/Seats Split, and Default-Deny Postgres RLS

## Status

Accepted — Supersedes [0001: Owner-Anchored Seats Instead of a Separate Account Table](0001-owner-anchored-seats.md).

## Context

Virality previously persisted all application state in a synchronous local SQLite database (`node:sqlite`) and implemented custom credential management (`scrypt` password hashes, email verification tokens, invite token hashes, and stateful `sessions` rows) inside a single `users` table that conflated the tenant **Account** with the **Account Owner**'s **Identity**. That model prevented horizontal scaling, lacked managed authentication (Google OAuth, managed email verification, and password recovery), and relied on SQLite-specific `rowid` tie-breaking.

## Decision

Adopt a greenfield Supabase Auth + Supabase Postgres architecture behind the Hono backend-for-frontend (BFF):

1. **Supabase Auth BFF & Stateless JWT Verification**:
   - Delegate all credential storage, email verification, Google OAuth, password recovery, and **Seat** invite emails to Supabase Auth (`auth.users`).
   - Browser clients authenticate through `@supabase/supabase-js` (configured from Hono's public config endpoint) and send `Authorization: Bearer <access_token>` to Hono.
   - Hono verifies `ES256` JWTs locally against Supabase's JWKS endpoint and resolves the **Actor** (**Account Owner** or active **Member**) against Postgres on every request so **Seat** suspension, **Seat** removal, and **Account** deletion take effect immediately without waiting for JWT expiry.

2. **`accounts` + `account_seats` Split (1-to-1 Identity-to-Account Invariant)**:
   - Separate the tenant **Account** (`accounts`) from the **Identity** (`auth.users`):
     - `accounts.owner_auth_user_id` is `UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE`.
     - `account_seats.auth_user_id` is `UUID UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE` (nullable while `status = 'invited'`, required when `status = 'active'`).
   - Rename tenant foreign keys across domain tables (`workspaces`, `sources`, `projects`, `analysis_jobs`, `minute_ledger`, `topup_packs`, `trial_guards`, `analytics_events`) to `account_id`.
   - Omit legacy `users`, `email_verifications`, `sessions`, `password_hash`, `invite_token_hash`, and `team_seats_json` columns.
   - Enforce cross-table email uniqueness between `accounts.owner_email` and `account_seats.email` with a neutral `409` conflict error, keeping a single email login with no multi-account switcher.
   - Use native Postgres types (`UUID`, `TIMESTAMPTZ`, `BOOLEAN`, `JSONB`, `BYTEA`) and `BIGINT GENERATED ALWAYS AS IDENTITY` `seq` columns wherever deterministic insertion order previously relied on SQLite `rowid`.

3. **Hono-Layer Lazy Account Bootstrap (No `auth.users` Trigger)**:
   - Do not attach an `AFTER INSERT ON auth.users` database trigger, because both **Account Owners** and invited **Members** create `auth.users` rows.
   - Instead, lazily and idempotently provision the **Account**, default **Workspace**, and `trial_guards` record in Hono on the **Account Owner**'s first authenticated API request after email verification or Google OAuth.
   - If `trial_guards` matches an already-used device or IP hash, provision the **Account** with `trial_ineligible = true` so OAuth sign-in succeeds while free-trial consumption is blocked behind an upgrade prompt.

4. **Default-Deny Row Level Security & Privilege Revocation**:
   - Enable Row Level Security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`) on every table in `public` with zero permissive `anon` or `authenticated` policies.
   - Revoke all table privileges (`REVOKE ALL ON TABLE ... FROM PUBLIC, anon, authenticated`) so Supabase's PostgREST Data API cannot bypass Hono.

5. **Direct `:5432` `DATABASE_URL` with `postgres.js`**:
   - Use `postgres` (`postgres.js`) with interactive `sql.begin(...)` transactions and a single direct `:5432` `DATABASE_URL` for both clean-slate schema setup and runtime queries (no `MIGRATION_DATABASE_URL` or `:6543` transaction pooler).

## Considered Options

- **Keep `users` table and add custom OAuth/reset endpoints**: Rejected because maintaining custom password hashing, OAuth state/PKCE, email token lifecycles, and session storage duplicates managed Supabase Auth capabilities and still leaves `Account` and `Identity` conflated.
- **Database `AFTER INSERT ON auth.users` trigger for Account creation**: Rejected because invited **Members** also insert into `auth.users` via `inviteUserByEmail`, which would spuriously create empty **Accounts** for teammates before seat binding.
- **Expose domain tables directly to browser via PostgREST + per-user RLS policies**: Rejected because billing, **Processing Minutes** reservations, **Seat** capacity checks, and trial abuse guards require atomic server-side transactions and BFF enforcement inside Hono.

## Consequences

- **Positive**: Clean separation between **Identity** (`auth.users`), **Account** (`accounts`), and **Seat** (`account_seats`); immediate enforcement of **Seat** suspension/removal on every API call; defense-in-depth against direct Data API access via default-deny RLS and revoked `anon`/`authenticated` grants; deterministic ordering via `seq` identity columns.
- **Negative**: Every authenticated API request incurs a lightweight indexed Postgres lookup to resolve the **Actor**; an `Identity` remains bound to at most one **Account** unless we later drop the `UNIQUE` constraints on `auth_user_id` and introduce an explicit account switcher.
