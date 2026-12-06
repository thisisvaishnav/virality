import postgres from "postgres";

export type PgSql = postgres.Sql;
export type PgTransaction = postgres.TransactionSql;
export type PgQueryable = postgres.ISql;

export interface CreatePgClientOptions {
  /** Optional PostgreSQL schema to prepend to connection `search_path`. */
  schema?: string;
  max?: number;
  idleTimeoutSeconds?: number;
  connectTimeoutSeconds?: number;
}

const VALID_SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

export function assertValidSchemaName(schema: string): string {
  if (!VALID_SCHEMA_NAME.test(schema)) {
    throw new Error(`Invalid PostgreSQL schema name: "${schema}".`);
  }
  return schema;
}

function resolveSslOption(databaseUrl: string): postgres.Options<{}>["ssl"] {
  const parsed = new URL(databaseUrl);
  if (parsed.searchParams.has("sslmode")) {
    return undefined;
  }
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
  return isLocal ? false : "require";
}

/**
 * Creates a pooled `postgres.js` client configured for direct `:5432` Postgres
 * connections with sensible connection limits and idle timeouts.
 */
export function createPgClient(
  databaseUrl: string,
  options: CreatePgClientOptions = {}
): PgSql {
  const schema = options.schema ? assertValidSchemaName(options.schema) : undefined;
  const ssl = resolveSslOption(databaseUrl);

  return postgres(databaseUrl, {
    max: options.max ?? 10,
    idle_timeout: options.idleTimeoutSeconds ?? 20,
    connect_timeout: options.connectTimeoutSeconds ?? 10,
    onnotice: false,
    ...(ssl !== undefined ? { ssl } : {}),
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
