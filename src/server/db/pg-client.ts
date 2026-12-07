import postgres from "postgres";
import { z } from "zod";
import { AppError } from "../services/errors.js";

export type PgSql = postgres.Sql;
export type PgTransaction = postgres.TransactionSql;
export type PgQueryable = postgres.ISql;
export type PgJsonValue = postgres.JSONValue;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_REGEX.test(value);
}

export function requirePg(sql: PgSql | null | undefined): PgSql {
  if (!sql) {
    throw new AppError(500, "INTERNAL_ERROR", "Postgres client is not configured.");
  }
  return sql;
}

export function toPgJsonValue(value: unknown): PgJsonValue {
  if (value === undefined) {
    return null;
  }
  return JSON.parse(JSON.stringify(value)) as PgJsonValue;
}

export const pgTimestampSchema = z
  .union([z.date(), z.string()])
  .transform((val) => (val instanceof Date ? val.toISOString() : val));

export const pgNullableTimestampSchema = pgTimestampSchema.nullable();

export interface CreatePgClientOptions {
  /** Optional PostgreSQL schema to prepend to connection `search_path`. */
  schema?: string;
  max?: number;
  idleTimeoutSeconds?: number;
  connectTimeoutSeconds?: number;
  /**
   * True only when `databaseUrl` comes directly from `env.HYPERDRIVE.connectionString`
   * (where TLS is terminated by the Hyperdrive proxy rather than the Worker isolate).
   */
  isHyperdrive?: boolean;
  /**
   * Whether `postgres.js` should query `pg_type` for custom type OIDs.
   * Defaults to `true`; Worker handlers can set `false` since `pg-schema.ts` uses built-in types only.
   */
  fetchTypes?: boolean;
}

const VALID_SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

export function assertValidSchemaName(schema: string): string {
  if (!VALID_SCHEMA_NAME.test(schema)) {
    throw new Error(`Invalid PostgreSQL schema name: "${schema}".`);
  }
  return schema;
}

function normalizeHostname(hostname: string): string {
  const lower = hostname.toLowerCase();
  return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
}

function resolveSslOption(
  databaseUrl: string,
  options: Pick<CreatePgClientOptions, "isHyperdrive"> = {}
): postgres.Options<{}>["ssl"] {
  if (options.isHyperdrive) {
    return false;
  }
  const parsed = new URL(databaseUrl);
  if (parsed.searchParams.has("sslmode")) {
    return undefined;
  }
  const host = normalizeHostname(parsed.hostname);
  const isLocalOrHyperdrive =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".hyperdrive.local");
  return isLocalOrHyperdrive ? false : "require";
}

/**
 * Creates a pooled `postgres.js` client configured for direct `:5432` Postgres
 * or Hyperdrive connections with sensible connection limits and idle timeouts.
 */
export function createPgClient(
  databaseUrl: string,
  options: CreatePgClientOptions = {}
): PgSql {
  const schema = options.schema ? assertValidSchemaName(options.schema) : undefined;
  const ssl = resolveSslOption(databaseUrl, { isHyperdrive: options.isHyperdrive });

  return postgres(databaseUrl, {
    max: options.max ?? 10,
    idle_timeout: options.idleTimeoutSeconds ?? 20,
    connect_timeout: options.connectTimeoutSeconds ?? 10,
    onnotice: false,
    ...(ssl !== undefined ? { ssl } : {}),
    ...(options.fetchTypes !== undefined ? { fetch_types: options.fetchTypes } : {}),
    ...(schema ? { connection: { search_path: `${schema}, auth` } } : {})
  });
}

/**
 * Executes `fn` inside an interactive `sql.begin(...)` transaction.
 * Nested calls on a `PgTransaction` automatically run inside a PostgreSQL savepoint.
 */
export async function runPgTransaction<T>(
  sql: PgSql | PgTransaction,
  fn: (tx: PgTransaction) => Promise<T>
): Promise<T> {
  if ("savepoint" in sql) {
    return (await sql.begin(async (tx: PgTransaction) => fn(tx))) as T;
  }
  return (await sql.begin(async (tx: PgTransaction) => fn(tx))) as T;
}
