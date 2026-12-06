import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { describe, it, expect, afterAll } from "vitest";
import { createPgClient, runPgTransaction } from "../../src/server/db/pg-client.js";
import { getTestDatabaseUrl, loadDotEnv } from "../../src/server/db/env.js";
import { applyPgSchema, PG_TABLE_NAMES, resetPgSchema } from "../../src/server/db/pg-schema.js";
import { runSchemaSetup } from "../../src/server/db/setup.js";
import { createPgTestContext } from "../helpers/pg-test.js";

loadDotEnv();
const testDbUrl = process.env.TEST_DATABASE_URL?.trim()
  ? getTestDatabaseUrl()
  : `postgresql://${userInfo().username}@localhost:5432/virality_test`;

describe("postgres.js client and transaction wrapper", () => {
  const schema = `test_tx_${randomUUID().replace(/-/g, "")}`;
  const sql = createPgClient(testDbUrl, { schema });

  afterAll(async () => {
    try {
      await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await sql.end();
    }
  });

  it("commits on success, rolls back on error, and isolates nested savepoints via sql.begin", async () => {
    await sql.unsafe(`CREATE SCHEMA "${schema}"`);
    await sql`CREATE TABLE tx_probe (id INTEGER PRIMARY KEY, label TEXT NOT NULL)`;

    // Commit path
    const committed = await runPgTransaction(sql, async (tx) => {
      await tx`INSERT INTO tx_probe (id, label) VALUES (1, 'committed')`;
      return "ok";
    });
    expect(committed).toBe("ok");

    // Rollback path
    await expect(
      runPgTransaction(sql, async (tx) => {
        await tx`INSERT INTO tx_probe (id, label) VALUES (2, 'rolled_back')`;
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");

    // Nested savepoint rollback inside outer committed transaction
    await runPgTransaction(sql, async (tx) => {
      await tx`INSERT INTO tx_probe (id, label) VALUES (3, 'outer')`;
      await expect(
        runPgTransaction(tx, async (inner) => {
          await inner`INSERT INTO tx_probe (id, label) VALUES (4, 'inner_fail')`;
          throw new Error("inner_boom");
        })
      ).rejects.toThrow("inner_boom");
    });

    const rows = await sql<Array<{ id: number; label: string }>>`
      SELECT id, label FROM tx_probe ORDER BY id ASC
    `;
    expect(rows).toEqual([
      { id: 1, label: "committed" },
      { id: 3, label: "outer" }
    ]);
  });
});

describe("Postgres greenfield schema and isolated test harness", () => {
  it("applies all 16 tables idempotently, omits legacy auth tables/columns, and enforces Identity, Seat, FK, and seq semantics", async () => {
    const ctx = await createPgTestContext();
    try {
      // Idempotency check: applying schema a second time succeeds cleanly
      await applyPgSchema(ctx.sql, { schema: ctx.schema });

      const tableRows = await ctx.sql<Array<{ tablename: string }>>`
        SELECT tablename
        FROM pg_tables
        WHERE schemaname = ${ctx.schema}
        ORDER BY tablename ASC
      `;
      const tableNames = tableRows.map((r) => r.tablename);
      expect(tableNames).toEqual([...PG_TABLE_NAMES].sort());

      // Legacy tables must be omitted
      for (const legacyTable of ["users", "email_verifications", "sessions"]) {
        expect(tableNames).not.toContain(legacyTable);
      }

      // Legacy columns must not exist anywhere in the schema
      const legacyColRows = await ctx.sql<Array<{ table_name: string; column_name: string }>>`
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = ${ctx.schema}
          AND column_name IN ('password_hash', 'invite_token_hash', 'team_seats_json')
      `;
      expect(legacyColRows).toEqual([]);

      // Verify account_id FKs across domain tables
      const fkRows = await ctx.sql<Array<{ table_name: string }>>`
        SELECT DISTINCT tc.table_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
        JOIN information_schema.constraint_column_usage ccu
          ON tc.constraint_name = ccu.constraint_name
          AND tc.table_schema = ccu.table_schema
        WHERE tc.table_schema = ${ctx.schema}
          AND tc.constraint_type = 'FOREIGN KEY'
          AND kcu.column_name = 'account_id'
          AND ccu.table_name = 'accounts'
        ORDER BY tc.table_name ASC
      `;
      expect(fkRows.map((r) => r.table_name)).toEqual([
        "account_seats",
        "analysis_jobs",
        "analytics_events",
        "minute_ledger",
        "projects",
        "sources",
        "topup_packs",
        "trial_guards",
        "workspaces"
      ]);

      // Provision auth.users Identities and test Account + Workspace + Seat constraints
      const ownerAuth = await ctx.insertAuthUser(undefined, "owner@example.com");
      const memberAuth = await ctx.insertAuthUser(undefined, "member@example.com");

      const [account] = await ctx.sql<Array<{ id: string }>>`
        INSERT INTO accounts (owner_auth_user_id, owner_email, plan)
        VALUES (${ownerAuth.id}, ${ownerAuth.email}, 'agency')
        RETURNING id
      `;
      expect(account).toBeDefined();
      const accountId = account!.id;

      // One Account per Identity (owner_auth_user_id UNIQUE)
      await expect(
        ctx.sql`
          INSERT INTO accounts (owner_auth_user_id, owner_email)
          VALUES (${ownerAuth.id}, 'owner2@example.com')
        `
      ).rejects.toThrow();

      // Create default workspace and bind active_workspace_id
      const [workspace] = await ctx.sql<Array<{ id: string }>>`
        INSERT INTO workspaces (account_id, name, is_default, posting_schedule)
        VALUES (
          ${accountId},
          'Default Workspace',
          true,
          ${ctx.sql.json({ timezone: "UTC", preferredDays: ["Tue"], preferredTimes: ["18:00"], cadenceNote: "" })}
        )
        RETURNING id
      `;
      const workspaceId = workspace!.id;

      await ctx.sql`
        UPDATE accounts SET active_workspace_id = ${workspaceId} WHERE id = ${accountId}
      `;

      // Seat status constraint & active requires auth_user_id
      await expect(
        ctx.sql`
          INSERT INTO account_seats (account_id, email, name, status)
          VALUES (${accountId}, 'bad@example.com', 'Bad', 'invalid_status')
        `
      ).rejects.toThrow();

      await expect(
        ctx.sql`
          INSERT INTO account_seats (account_id, email, name, status)
          VALUES (${accountId}, 'noauth@example.com', 'NoAuth', 'active')
        `
      ).rejects.toThrow();

      // Invited seat starts with auth_user_id = NULL, then activates with memberAuth.id
      const [seat] = await ctx.sql<Array<{ id: string; status: string }>>`
        INSERT INTO account_seats (account_id, email, name, status)
        VALUES (${accountId}, ${memberAuth.email}, 'Teammate', 'invited')
        RETURNING id, status
      `;
      expect(seat?.status).toBe("invited");

      await ctx.sql`
        UPDATE account_seats
        SET auth_user_id = ${memberAuth.id}, status = 'active', accepted_at = now(), active_workspace_id = ${workspaceId}
        WHERE id = ${seat!.id}
      `;

      // Deterministic seq identity ordering when created_at timestamps are identical
      const fixedTs = "2026-06-01T12:00:00.000Z";
      await ctx.sql`
        INSERT INTO minute_ledger (account_id, entry_type, bucket, minutes_delta, note, created_at)
        VALUES
          (${accountId}, 'monthly_grant', 'monthly', 3000, 'first', ${fixedTs}),
          (${accountId}, 'reserve', 'monthly', -10, 'second', ${fixedTs}),
          (${accountId}, 'settle', 'monthly', 2, 'third', ${fixedTs})
      `;
      const ledgerRows = await ctx.sql<Array<{ note: string; seq: string }>>`
        SELECT note, seq FROM minute_ledger
        WHERE account_id = ${accountId}
        ORDER BY created_at ASC, seq ASC
      `;
      expect(ledgerRows.map((r) => r.note)).toEqual(["first", "second", "third"]);

      // BYTEA and JSONB round-trip on sources -> projects -> clips
      const [source] = await ctx.sql<Array<{ id: string }>>`
        INSERT INTO sources (workspace_id, account_id, kind, title, duration_sec)
        VALUES (${workspaceId}, ${accountId}, 'upload', 'Demo', 120)
        RETURNING id
      `;
      const [project] = await ctx.sql<Array<{ id: string }>>`
        INSERT INTO projects (workspace_id, account_id, source_id, title)
        VALUES (${workspaceId}, ${accountId}, ${source!.id}, 'Proj')
        RETURNING id
      `;
      const payload = Buffer.from([0x00, 0x01, 0x02, 0x66, 0x74, 0x79, 0x70]);
      const [clip] = await ctx.sql<
        Array<{ media_bytes: Buffer; caption_cues: Array<{ text: string }> }>
      >`
        INSERT INTO clips (project_id, workspace_id, title, start_sec, end_sec, caption_cues, media_bytes)
        VALUES (
          ${project!.id},
          ${workspaceId},
          'Clip 1',
          0,
          30,
          ${ctx.sql.json([{ startSec: 0, endSec: 2, text: "Hello" }])},
          ${payload}
        )
        RETURNING media_bytes, caption_cues
      `;
      expect(Buffer.from(clip!.media_bytes).equals(payload)).toBe(true);
      expect(clip!.caption_cues).toEqual([{ startSec: 0, endSec: 2, text: "Hello" }]);
    } finally {
      await ctx.cleanup();
    }
  });

  it("enables RLS with zero permissive policies and revokes table grants from anon and authenticated roles", async () => {
    const ctx = await createPgTestContext();
    try {
      const rlsRows = await ctx.sql<Array<{ tablename: string; rowsecurity: boolean }>>`
        SELECT tablename, rowsecurity
        FROM pg_tables
        WHERE schemaname = ${ctx.schema}
        ORDER BY tablename ASC
      `;
      expect(rlsRows).toHaveLength(PG_TABLE_NAMES.length);
      for (const row of rlsRows) {
        expect(row.rowsecurity).toBe(true);
      }

      const policyRows = await ctx.sql<Array<{ tablename: string; policyname: string }>>`
        SELECT tablename, policyname
        FROM pg_policies
        WHERE schemaname = ${ctx.schema}
      `;
      expect(policyRows).toEqual([]);

      // Verify anon and authenticated have zero table privileges on every table
      for (const role of ["anon", "authenticated"] as const) {
        for (const table of PG_TABLE_NAMES) {
          const [priv] = await ctx.sql<
            Array<{
              can_select: boolean;
              can_insert: boolean;
              can_update: boolean;
              can_delete: boolean;
            }>
          >`
            SELECT
              has_table_privilege(${role}, ${`${ctx.schema}.${table}`}, 'SELECT') AS can_select,
              has_table_privilege(${role}, ${`${ctx.schema}.${table}`}, 'INSERT') AS can_insert,
              has_table_privilege(${role}, ${`${ctx.schema}.${table}`}, 'UPDATE') AS can_update,
              has_table_privilege(${role}, ${`${ctx.schema}.${table}`}, 'DELETE') AS can_delete
          `;
          expect(priv).toEqual({
            can_select: false,
            can_insert: false,
            can_update: false,
            can_delete: false
          });
        }
      }

      // Seed an account as owner, then verify SET LOCAL ROLE anon/authenticated is denied
      const ownerAuth = await ctx.insertAuthUser(undefined, "rls-owner@example.com");
      await ctx.sql`
        INSERT INTO accounts (owner_auth_user_id, owner_email)
        VALUES (${ownerAuth.id}, ${ownerAuth.email})
      `;

      for (const role of ["anon", "authenticated"] as const) {
        await expect(
          ctx.sql.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL ROLE ${role}`);
            return tx`SELECT id FROM accounts`;
          })
        ).rejects.toThrow(/permission denied/i);

        // Even if SELECT were hypothetically granted inside a rolled-back probe, RLS blocks all rows
        const visibleRows = await ctx.sql.begin(async (tx) => {
          await tx.unsafe(`GRANT SELECT ON TABLE "${ctx.schema}".accounts TO ${role}`);
          await tx.unsafe(`SET LOCAL ROLE ${role}`);
          const rows = await tx`SELECT id FROM accounts`;
          await tx.unsafe(`RESET ROLE`);
          await tx.unsafe(`REVOKE ALL ON TABLE "${ctx.schema}".accounts FROM ${role}`);
          return rows;
        });
        expect(visibleRows).toEqual([]);
      }
    } finally {
      await ctx.cleanup();
    }
  });

  it("supports clean-slate resetPgSchema and runSchemaSetup targeting a direct DATABASE_URL", async () => {
    const ctx = await createPgTestContext();
    try {
      // Simulate legacy SQLite-named table or stale row in the target schema
      await ctx.sql.unsafe(`CREATE TABLE "${ctx.schema}".users (id TEXT PRIMARY KEY)`);
      const ownerAuth = await ctx.insertAuthUser(undefined, "reset-owner@example.com");
      await ctx.sql`
        INSERT INTO accounts (owner_auth_user_id, owner_email)
        VALUES (${ownerAuth.id}, ${ownerAuth.email})
      `;

      const result = await runSchemaSetup({
        databaseUrl: testDbUrl,
        schema: ctx.schema,
        reset: true
      });
      expect(result.schema).toBe(ctx.schema);
      expect(result.reset).toBe(true);
      expect(result.tableCount).toBe(PG_TABLE_NAMES.length);

      const remainingAccounts = await ctx.sql`SELECT id FROM accounts`;
      expect(remainingAccounts).toEqual([]);

      const tables = await ctx.sql<Array<{ tablename: string }>>`
        SELECT tablename FROM pg_tables WHERE schemaname = ${ctx.schema}
      `;
      expect(tables.map((t) => t.tablename)).not.toContain("users");
      expect(tables).toHaveLength(PG_TABLE_NAMES.length);

      // Also verify resetPgSchema works directly
      await resetPgSchema(ctx.sql, { schema: ctx.schema });
      const afterDirectReset = await ctx.sql<Array<{ tablename: string }>>`
        SELECT tablename FROM pg_tables WHERE schemaname = ${ctx.schema}
      `;
      expect(afterDirectReset).toHaveLength(PG_TABLE_NAMES.length);
    } finally {
      await ctx.cleanup();
    }
  });
});
