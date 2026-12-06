import { describe, it, expect } from "vitest";
import worker, { createWorkerHandler } from "../../src/server/worker.js";
import type { PgSql } from "../../src/server/db/pg-client.js";

function createTestCtx() {
  const pending: Promise<unknown>[] = [];
  return {
    pending,
    ctx: {
      waitUntil(promise: Promise<unknown>) {
        pending.push(promise);
      },
      passThroughOnException() {}
    }
  };
}

describe("Cloudflare Worker fetch entry", () => {
  it("handles GET /api/health", async () => {
    const { ctx, pending } = createTestCtx();
    const res = await worker.fetch(new Request("https://virality.example/api/health"), {}, ctx);
    await Promise.all(pending);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; time: string };
    expect(body.ok).toBe(true);
    expect(typeof body.time).toBe("string");
  });

  it("reads public config and production flags from Worker env bindings", async () => {
    const { ctx, pending } = createTestCtx();
    const env = {
      SUPABASE_URL: "https://worker-demo.supabase.co",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_worker_key",
      VIRALITY_NO_TRAINING_VERIFIED: "false",
      NODE_ENV: "production"
    };

    const configRes = await worker.fetch(
      new Request("https://virality.example/api/public/config"),
      env,
      ctx
    );
    expect(configRes.status).toBe(200);
    const configBody = (await configRes.json()) as {
      supabaseUrl: string;
      supabasePublishableKey: string;
      trustClaims: { noModelTraining: boolean };
    };
    expect(configBody.supabaseUrl).toBe("https://worker-demo.supabase.co");
    expect(configBody.supabasePublishableKey).toBe("sb_publishable_worker_key");
    expect(configBody.trustClaims.noModelTraining).toBe(false);

    const outboxRes = await worker.fetch(
      new Request("https://virality.example/api/dev/outbox"),
      env,
      ctx
    );
    expect(outboxRes.status).toBe(404);
    await Promise.all(pending);
  });

  it("delegates non-API requests to env.ASSETS when bound", async () => {
    const { ctx, pending } = createTestCtx();
    const assetRequests: string[] = [];
    const env = {
      ASSETS: {
        async fetch(input: RequestInfo | URL): Promise<Response> {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          assetRequests.push(url);
          return new Response("<html>spa</html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" }
          });
        }
      }
    };

    const res = await worker.fetch(
      new Request("https://virality.example/pricing"),
      env,
      ctx
    );
    await Promise.all(pending);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<html>spa</html>");
    expect(assetRequests).toEqual(["https://virality.example/pricing"]);
  });

  it("prefers HYPERDRIVE over DATABASE_URL and closes Postgres inside ctx.waitUntil", async () => {
    const { ctx, pending } = createTestCtx();
    const seenUrls: string[] = [];
    let endCalls = 0;

    const fakePg = Object.assign(
      async () => [],
      {
        end: async () => {
          endCalls += 1;
        }
      }
    ) as unknown as PgSql;

    const handler = createWorkerHandler({
      createPg: (url) => {
        seenUrls.push(url);
        return fakePg;
      }
    });

    const res = await handler.fetch(
      new Request("https://virality.example/api/health"),
      {
        HYPERDRIVE: {
          connectionString: "postgresql://hd:pass@abc.hyperdrive.local:5432/postgres"
        },
        DATABASE_URL: "postgresql://direct:pass@db.example.supabase.co:5432/postgres"
      },
      ctx
    );

    expect(res.status).toBe(200);
    expect(seenUrls).toEqual(["postgresql://hd:pass@abc.hyperdrive.local:5432/postgres"]);
    expect(pending.length).toBeGreaterThan(0);

    await Promise.all(pending);
    expect(endCalls).toBe(1);
  });
});
