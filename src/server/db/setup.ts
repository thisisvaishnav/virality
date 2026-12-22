import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getDatabaseUrl, getDatabaseSchema, loadDotEnv } from "./env.js";
import { assertValidSchemaName, createPgClient } from "./pg-client.js";
import { applyPgSchema, PG_TABLE_NAMES, resetPgSchema } from "./pg-schema.js";

export interface RunSchemaSetupOptions {
  databaseUrl?: string;
  schema?: string;
  reset?: boolean;
}

export interface RunSchemaSetupResult {
  schema: string;
  reset: boolean;
  tableCount: number;
}

/**
 * Runs clean-slate or idempotent Postgres schema setup against `DATABASE_URL`
 * (loading `.env` automatically when `databaseUrl` is not explicitly passed).
 */
export async function runSchemaSetup(
  options: RunSchemaSetupOptions = {}
): Promise<RunSchemaSetupResult> {
  if (!options.databaseUrl) {
    loadDotEnv();
  }
  const databaseUrl = options.databaseUrl ?? getDatabaseUrl();
  const schema = assertValidSchemaName(options.schema ?? getDatabaseSchema());
  const reset = options.reset ?? false;

  const sql = createPgClient(databaseUrl, { schema, max: 2 });
  try {
    if (reset) {
      await resetPgSchema(sql, { schema });
    } else {
      await applyPgSchema(sql, { schema });
    }
    return {
      schema,
      reset,
      tableCount: PG_TABLE_NAMES.length
    };
  } finally {
    await sql.end();
  }
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const reset = args.has("--reset");
  const result = await runSchemaSetup({ reset });
  console.log(
    `[db:setup] ${result.reset ? "Reset and applied" : "Applied"} ${result.tableCount} tables in schema "${result.schema}".`
  );
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[db:setup] Failed: ${message}`);
    process.exitCode = 1;
  });
}
