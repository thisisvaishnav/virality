import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { getTestDatabaseUrl, loadDotEnv } from "../../src/server/db/env.js";
import { createPgClient, type PgSql } from "../../src/server/db/pg-client.js";
import { applyPgSchema } from "../../src/server/db/pg-schema.js";

const TEST_AUTH_PROVISION_LOCK_ID = 928374615;

export interface PgTestContext {
  schema: string;
  sql: PgSql;
  insertAuthUser: (id?: string, email?: string) => Promise<{ id: string; email: string }>;
  deleteAuthUser: (id: string) => Promise<void>;
  cleanup: () => Promise<void>;
}

function resolveTestDatabaseUrl(): string {
  loadDotEnv();
  if (process.env.TEST_DATABASE_URL?.trim()) {
    return getTestDatabaseUrl();
  }
  return `postgresql://${userInfo().username}@localhost:5432/virality_test`;
}

/**
 * Idempotently provisions minimal `auth.users(id, email)` and `anon` / `authenticated`
 * roles in the local test database so foreign keys, RLS, and `REVOKE ALL` behave
 * like Supabase Postgres without polluting per-suite schemas.
 */
async function ensureTestAuthAndRoles(adminSql: PgSql): Promise<void> {
  await adminSql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${TEST_AUTH_PROVISION_LOCK_ID})`;
    await tx.unsafe(`CREATE SCHEMA IF NOT EXISTS auth;`);
    await tx.unsafe(`
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY,
        email TEXT
      );
    `);
    await tx.unsafe(`
      ALTER TABLE auth.users DROP CONSTRAINT IF EXISTS users_email_key;
    `);
    await tx.unsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
          CREATE ROLE anon NOLOGIN;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
          CREATE ROLE authenticated NOLOGIN;
        END IF;
      END $$;
    `);
  });
}

/**
 * Creates an isolated per-suite PostgreSQL schema targeting `TEST_DATABASE_URL`,
 * applies the clean-slate Virality schema, and returns a scoped `postgres.js` client.
 */
export async function createPgTestContext(
  databaseUrl: string = resolveTestDatabaseUrl()
): Promise<PgTestContext> {
  const schema = `test_suite_${randomUUID().replace(/-/g, "")}`;
  const adminSql = createPgClient(databaseUrl, { max: 2 });

  try {
    await ensureTestAuthAndRoles(adminSql);
    await adminSql.unsafe(`CREATE SCHEMA "${schema}";`);
    // Mirror Supabase `public` schema usage so role tests verify table-level grants & RLS.
    await adminSql.unsafe(`GRANT USAGE ON SCHEMA "${schema}" TO anon, authenticated;`);
  } finally {
    await adminSql.end();
  }

  const sql = createPgClient(databaseUrl, { schema });

  try {
    await applyPgSchema(sql, { schema });
  } catch (err) {
    await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE;`).catch(() => {});
    await sql.end().catch(() => {});
    throw err;
  }

  const createdAuthUserIds: string[] = [];

  return {
    schema,
    sql,
    async insertAuthUser(id = randomUUID(), email = `user-${id}@example.com`) {
      const normalized = email.trim().toLowerCase();
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${TEST_AUTH_PROVISION_LOCK_ID})`;
        await tx`
          INSERT INTO auth.users (id, email)
          VALUES (${id}, ${normalized})
          ON CONFLICT (id) DO NOTHING
        `;
      });
      createdAuthUserIds.push(id);
      return { id, email: normalized };
    },
    async deleteAuthUser(id: string) {
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${TEST_AUTH_PROVISION_LOCK_ID})`;
        await tx`DELETE FROM auth.users WHERE id = ${id}`;
      });
    },
    async cleanup() {
      try {
        await sql.begin(async (tx) => {
          await tx`SELECT pg_advisory_xact_lock(${TEST_AUTH_PROVISION_LOCK_ID})`;
          await tx.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE;`);
          if (createdAuthUserIds.length > 0) {
            await tx`DELETE FROM auth.users WHERE id = ANY(${createdAuthUserIds}::uuid[])`;
          }
        });
      } finally {
        await sql.end();
      }
    }
  };
}
