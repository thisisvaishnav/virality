import { createApp } from "./app.js";
import { getDatabaseUrl } from "./db/env.js";
import { createPgClient, type PgSql } from "./db/pg-client.js";

export interface WorkerAssetsBinding {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface WorkerHyperdriveBinding {
  connectionString: string;
}

export interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface WorkerEnv {
  DATABASE_URL?: string;
  HYPERDRIVE?: WorkerHyperdriveBinding;
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  SUPABASE_SECRET_KEY?: string;
  APP_URL?: string;
  NODE_ENV?: string;
  VIRALITY_NO_TRAINING_VERIFIED?: string;
  ASSETS?: WorkerAssetsBinding;
}

export interface WorkerHandlerDeps {
  createPg?: (connectionString: string) => PgSql;
}

function toStringEnv(env: WorkerEnv): Record<string, string | undefined> {
  return {
    DATABASE_URL: env.DATABASE_URL,
    SUPABASE_URL: env.SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY: env.SUPABASE_PUBLISHABLE_KEY,
    SUPABASE_SECRET_KEY: env.SUPABASE_SECRET_KEY,
    APP_URL: env.APP_URL,
    NODE_ENV: env.NODE_ENV,
    VIRALITY_NO_TRAINING_VERIFIED: env.VIRALITY_NO_TRAINING_VERIFIED
  };
}

function resolveWorkerDatabaseUrl(
  env: WorkerEnv,
  stringEnv: Record<string, string | undefined>
): string | null {
  const hyperdriveUrl = env.HYPERDRIVE?.connectionString?.trim();
  if (hyperdriveUrl) {
    return hyperdriveUrl;
  }
  if (env.DATABASE_URL?.trim()) {
    return getDatabaseUrl(stringEnv);
  }
  return null;
}

export function createWorkerHandler(deps: WorkerHandlerDeps = {}) {
  const createPg =
    deps.createPg ??
    ((connectionString: string) =>
      createPgClient(connectionString, {
        max: 3,
        idleTimeoutSeconds: 5
      }));

  return {
    async fetch(
      request: Request,
      env: WorkerEnv,
      ctx: WorkerExecutionContext
    ): Promise<Response> {
      const stringEnv = toStringEnv(env);
      const dbUrl = resolveWorkerDatabaseUrl(env, stringEnv);
      const pg = dbUrl ? createPg(dbUrl) : null;
      const instance = createApp({
        pg,
        env: stringEnv,
        assetsFetcher: env.ASSETS ?? null
      });

      const cleanup = async () => {
        try {
          await instance.waitForBackgroundTasks();
        } finally {
          instance.close();
          if (pg) {
            await pg.end({ timeout: 5 });
          }
        }
      };

      try {
        const response = await instance.app.fetch(request);
        ctx.waitUntil(cleanup());
        return response;
      } catch (error) {
        ctx.waitUntil(cleanup());
        throw error;
      }
    }
  };
}

export default createWorkerHandler();
