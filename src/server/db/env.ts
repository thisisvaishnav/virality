import { existsSync } from "node:fs";
import { resolve } from "node:path";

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
 * Returns the configured direct Postgres `DATABASE_URL` (`:5432`).
 */
export function getDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return validateDirectPostgresUrl(env.DATABASE_URL, "DATABASE_URL");
}

/**
 * Returns the isolated test Postgres `TEST_DATABASE_URL` (`:5432`).
 */
export function getTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return validateDirectPostgresUrl(env.TEST_DATABASE_URL, "TEST_DATABASE_URL");
}
