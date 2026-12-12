import { YouTubeDataMetadataAdapter } from "./adapters/youtube-data-metadata.js";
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
  YOUTUBE_METADATA_API_KEY?: string;
  VIRALITY_NO_TRAINING_VERIFIED?: string;
  ASSETS?: WorkerAssetsBinding;
}

export interface WorkerHandlerDeps {
  metadataFetch?: typeof fetch;
  createPg?: (
    connectionString: string,
    options?: { isHyperdrive?: boolean }
  ) => PgSql;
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

interface ResolvedWorkerDatabase {
  connectionString: string;
  isHyperdrive: boolean;
}

function resolveWorkerDatabase(
  env: WorkerEnv,
  stringEnv: Record<string, string | undefined>
): ResolvedWorkerDatabase | null {
  const hyperdriveUrl = env.HYPERDRIVE?.connectionString?.trim();
  if (hyperdriveUrl) {
    return { connectionString: hyperdriveUrl, isHyperdrive: true };
  }
  const hasDatabaseUrl = Boolean(env.DATABASE_URL?.trim());
  if (env.NODE_ENV === "production") {
    if (hasDatabaseUrl) {
      throw new Error(
        "HYPERDRIVE binding is required in production; direct DATABASE_URL fallback is disabled."
      );
    }
    return null;
  }
  if (hasDatabaseUrl) {
    return { connectionString: getDatabaseUrl(stringEnv), isHyperdrive: false };
  }
  return null;
}

export function createWorkerPgClient(
  connectionString: string,
  options: { isHyperdrive?: boolean } = {}
): PgSql {
  return createPgClient(connectionString, {
    max: 3,
    idleTimeoutSeconds: 5,
    isHyperdrive: options.isHyperdrive,
    fetchTypes: false
  });
}

export function createWorkerHandler(deps: WorkerHandlerDeps = {}) {
  const createPg = deps.createPg ?? createWorkerPgClient;

  return {
    async fetch(
      request: Request,
      env: WorkerEnv,
      ctx: WorkerExecutionContext
    ): Promise<Response> {
      const production = env.NODE_ENV === "production";
      const pathname = new URL(request.url).pathname.replace(/\/+$/, "");
      const mutatesMedia = (
        request.method === "POST" && (
          pathname === "/api/sources/upload" ||
          /^\/api\/projects\/[^/]+\/(?:analyze|render)$/.test(pathname) ||
          /^\/api\/clips\/[^/]+\/retry$/.test(pathname)
        )
      ) || (request.method === "PATCH" && /^\/api\/clips\/[^/]+$/.test(pathname));
      if (production && mutatesMedia) {
        return Response.json({
          error: { code: "MEDIA_RUNTIME_UNAVAILABLE", message: "Real clip processing is not available on this server." }
        }, { status: 503 });
      }
      const stringEnv = toStringEnv(env);
      const dbTarget = resolveWorkerDatabase(env, stringEnv);
      const pg = dbTarget
        ? createPg(dbTarget.connectionString, { isHyperdrive: dbTarget.isHyperdrive })
        : null;
      const instance = createApp({
        pg,
        env: stringEnv,
        ...(production ? {
          queueOptions: { autoStart: false },
          youtubeMetadata: new YouTubeDataMetadataAdapter({
            apiKey: env.YOUTUBE_METADATA_API_KEY,
            fetcher: deps.metadataFetch
          })
        } : {}),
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
