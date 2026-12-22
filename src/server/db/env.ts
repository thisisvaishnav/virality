import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { assertValidSchemaName } from "./pg-client.js";

/**
 * Loads environment variables from a `.env` file when present without
 * overwriting variables already defined in `process.env`.
 */
export function loadDotEnv(envPath: string = resolve(process.cwd(), ".env")): boolean {
  if (!existsSync(envPath)) {
    return false;
  }
  process.loadEnvFile(envPath);
  return true;
}

function validateDirectPostgresUrl(rawUrl: string | undefined, varName: string): string {
  const value = rawUrl?.trim();
  if (!value) {
    throw new Error(`${varName} is required.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${varName} must be a valid postgresql:// URL.`);
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`${varName} must use postgres:// or postgresql://.`);
  }

  if (parsed.port === "6543") {
    throw new Error(
      `${varName} must use the direct :5432 connection rather than the :6543 transaction pooler.`
    );
  }

  return value;
}

/**
 * Select the application-owned namespace without allowing managed Supabase schemas.
 */
export function getDatabaseSchema(env: NodeJS.ProcessEnv = process.env): string {
  const schema = assertValidSchemaName(env.VIRALITY_DATABASE_SCHEMA ?? "public");
  if (schema !== "public" && !schema.startsWith("virality_")) {
    throw new Error("Application database schemas must be public or start with virality_.");
  }
  return schema;
}

export function getDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return validateDirectPostgresUrl(env.DATABASE_URL, "DATABASE_URL");
}

/**
 * Returns the isolated test Postgres `TEST_DATABASE_URL` (`:5432`).
 */
export function getTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return validateDirectPostgresUrl(env.TEST_DATABASE_URL, "TEST_DATABASE_URL");
}

export interface SupabasePublicEnvConfig {
  url: string;
  publishableKey: string;
}

/**
 * Reads public Supabase URL and publishable key for client bootstrap without
 * exposing server-only secrets.
 */
export function getSupabasePublicConfig(
  env: NodeJS.ProcessEnv = process.env
): SupabasePublicEnvConfig {
  return {
    url: env.SUPABASE_URL?.trim() ?? "",
    publishableKey: env.SUPABASE_PUBLISHABLE_KEY?.trim() ?? ""
  };
}

/**
 * Reads the server-only `SUPABASE_SECRET_KEY` (empty string when unset).
 */
export function getSupabaseSecretKey(env: NodeJS.ProcessEnv = process.env): string {
  return env.SUPABASE_SECRET_KEY?.trim() ?? "";
}

/**
 * Returns the canonical public origin used for email redirect links such as
 * `${APP_URL}/accept-invite` without a trailing slash.
 */
export function getAppUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.APP_URL?.trim() || "http://localhost:5173";
  return raw.replace(/\/+$/, "");
}
