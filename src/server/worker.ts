import { createApp } from "./app.js";
import { isKnownBrowserNavigation, serveBrowserAsset, type AssetsFetcher } from "./browser-assets.js";
import { getDatabaseUrl } from "./db/env.js";
import { createPgClient, type PgSql } from "./db/pg-client.js";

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
  NATIVE_BACKEND_ORIGIN?: string;
  NATIVE_BACKEND_TOKEN?: string;
  VIRALITY_NO_TRAINING_VERIFIED?: string;
  ASSETS?: AssetsFetcher;
}

export interface WorkerHandlerDeps {
  nativeFetch?: (request: Request) => Promise<Response>;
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
      const path = new URL(request.url);
      if (env.NATIVE_BACKEND_ORIGIN && path.pathname.startsWith("/api/")) {
        const unavailable = () => Response.json({ error: {
          code: "MEDIA_BACKEND_UNAVAILABLE", message: "The media service is temporarily unavailable. Please retry shortly."
        } }, { status: 503, headers: { "Cache-Control": "no-store" } });
        try {
          const origin = new URL(env.NATIVE_BACKEND_ORIGIN);
          if (origin.protocol !== "https:" || origin.username || origin.password ||
              origin.pathname !== "/" || origin.search || origin.hash) return unavailable();
          const target = new URL(path.pathname + path.search, origin);
          const upstream = new Request(target, request);
          upstream.headers.set("Host", target.host);
          upstream.headers.delete("X-Virality-Origin-Token");
          upstream.headers.delete("X-Virality-Client-IP");
          if (env.NATIVE_BACKEND_TOKEN) {
            upstream.headers.set("X-Virality-Origin-Token", env.NATIVE_BACKEND_TOKEN);
            const clientIp = request.headers.get("CF-Connecting-IP");
            if (clientIp) upstream.headers.set("X-Virality-Client-IP", clientIp);
          }
          const forwarded = new Request(upstream, { redirect: "manual" });
          return await (deps.nativeFetch ?? fetch)(forwarded);
        } catch { return unavailable(); }
      }
      const stringEnv = toStringEnv(env);
      const dbTarget = resolveWorkerDatabase(env, stringEnv);
      if (env.ASSETS) {
        const path = new URL(request.url).pathname;
        if (isKnownBrowserNavigation(request, path)) {
          try {
            return await serveBrowserAsset(request, path, env.ASSETS);
          } catch (error: unknown) {
            return Response.json(
              { error: { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : "Unexpected server error." } },
              { status: 500 }
            );
          }
        }
      }
      const pg = dbTarget
        ? createPg(dbTarget.connectionString, { isHyperdrive: dbTarget.isHyperdrive })
        : null;
      const instance = createApp({
        pg,
        env: stringEnv,
        mediaGenerationAvailable: false,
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
