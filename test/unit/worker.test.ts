import { describe, it, expect } from "vitest";
import worker, {
  createWorkerHandler,
  createWorkerPgClient
} from "../../src/server/worker.js";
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
  it("routes authenticated API bodies and private media to the configured native origin", async () => {
    const { ctx } = createTestCtx();
    let received: Request | undefined;
    const handler = createWorkerHandler({
      createPg: () => { throw new Error("Native requests must not use the Worker database."); },
      nativeFetch: async (request) => {
        received = request;
        return new Response(new Uint8Array([0, 1, 2, 3]), { headers: { "content-type": "video/mp4", "cache-control": "private, no-store" } });
      }
    });
    const result = await handler.fetch(new Request("https://app.example/api/projects/p/render?selected=1", {
      method: "POST", headers: { authorization: "Bearer test-session", "content-type": "application/json", host: "app.example", "CF-Connecting-IP": "203.0.113.7", "X-Virality-Origin-Token": "client-spoof", "X-Virality-Client-IP": "client-spoof" },
      body: '{"topN":1}'
    }), { NODE_ENV: "production", NATIVE_BACKEND_ORIGIN: "https://native.example", NATIVE_BACKEND_TOKEN: "worker-only-secret" }, ctx);
    expect(result.status).toBe(200);
    expect(await result.arrayBuffer()).toEqual(new Uint8Array([0, 1, 2, 3]).buffer);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(received?.url).toBe("https://native.example/api/projects/p/render?selected=1");
    expect(received?.headers.get("authorization")).toBe("Bearer test-session");
    expect(received?.headers.get("host")).toBe("native.example");
    expect(received?.headers.get("X-Virality-Origin-Token")).toBe("worker-only-secret");
    expect(received?.headers.get("X-Virality-Client-IP")).toBe("203.0.113.7");
    expect(received?.redirect).toBe("manual");
    expect(await received?.text()).toBe('{"topN":1}');
  });
  it("fails without a fallback database when the native origin is unavailable", async () => {
    const { ctx } = createTestCtx();
    const handler = createWorkerHandler({ nativeFetch: async () => { throw new Error("private upstream details"); } });
    const result = await handler.fetch(new Request("https://app.example/api/public/config"), {
      NATIVE_BACKEND_ORIGIN: "https://native.example"
    }, ctx);
    expect(result.status).toBe(503);
    expect(await result.text()).not.toContain("private upstream details");
  });
  it("rejects insecure or credentialed native origin settings before forwarding credentials", async () => {
    const { ctx } = createTestCtx();
    for (const origin of ["http://native.example", "https://user:password@native.example", "https://native.example/path", "https://native.example?token=secret"]) {
      const handler = createWorkerHandler({ nativeFetch: async () => { throw new Error("Must not forward"); } });
      const result = await handler.fetch(new Request("https://app.example/api/public/config"), { NATIVE_BACKEND_ORIGIN: origin }, ctx);
      expect(result.status).toBe(503);
    }
  });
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

  it("rejects unsupported media before opening a job, ingesting a source, or editing a clip", async () => {
    const { ctx, pending } = createTestCtx();
    const origin = "https://virality.example";
    const cfg = await worker.fetch(new Request(origin + "/api/public/config"), {}, ctx);
    expect(await cfg.json()).toMatchObject({ mediaGenerationAvailable: false, youtubeGenerationAvailable: false });

    for (const [method, path] of [
      ["POST", "/api/public/youtube-metadata"],
      ["POST", "/api/sources/youtube/inspect"],
      ["POST", "/api/sources/youtube"],
      ["POST", "/api/sources/upload"],
      ["POST", "/api/projects/project-id/analyze"],
      ["POST", "/api/projects/project-id/render"],
      ["POST", "/api/clips/clip-id/retry"],
      ["PATCH", "/api/clips/clip-id"]
    ]) {
      const response = await worker.fetch(new Request(origin + path, {
        method,
        headers: { "content-type": "application/json" },
        body: "malformed request body"
      }), {}, ctx);
      expect(response.status, path).toBe(503);
      expect(await response.json()).toMatchObject({
        error: { code: "MEDIA_UNAVAILABLE", message: expect.stringContaining("No processing minutes") }
      });
    }

    for (const path of ["/api/projects", "/api/clips/clip-id/download"]) {
      const response = await worker.fetch(new Request(origin + path), {}, ctx);
      expect(response.status, path).toBe(401);
    }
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

  it("prefers HYPERDRIVE over DATABASE_URL, marks isHyperdrive=true, and closes Postgres inside ctx.waitUntil", async () => {
    const { ctx, pending } = createTestCtx();
    const seenCalls: Array<{ url: string; options?: { isHyperdrive?: boolean } }> = [];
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
      createPg: (url, options) => {
        seenCalls.push({ url, options });
        return fakePg;
      }
    });

    const res = await handler.fetch(
      new Request("https://virality.example/api/health"),
      {
        NODE_ENV: "production",
        HYPERDRIVE: {
          connectionString: "postgresql://hd:pass@abc.hyperdrive.local:5432/postgres"
        },
        DATABASE_URL: "postgresql://direct:pass@db.example.supabase.co:5432/postgres"
      },
      ctx
    );

    expect(res.status).toBe(200);
    expect(seenCalls).toEqual([
      {
        url: "postgresql://hd:pass@abc.hyperdrive.local:5432/postgres",
        options: { isHyperdrive: true }
      }
    ]);
    expect(pending.length).toBeGreaterThan(0);

    await Promise.all(pending);
    expect(endCalls).toBe(1);
  });

  it("refuses to silently fall back to DATABASE_URL in production when HYPERDRIVE is missing", async () => {
    const { ctx } = createTestCtx();
    const seenUrls: string[] = [];

    const handler = createWorkerHandler({
      createPg: (url) => {
        seenUrls.push(url);
        return (async () => []) as unknown as PgSql;
      }
    });

    await expect(
      handler.fetch(
        new Request("https://virality.example/api/health"),
        {
          NODE_ENV: "production",
          DATABASE_URL: "postgresql://direct:pass@db.example.supabase.co:5432/postgres"
        },
        ctx
      )
    ).rejects.toThrow("HYPERDRIVE binding is required in production");
    expect(seenUrls).toEqual([]);
  });

  it("allows DATABASE_URL in non-production local dev with isHyperdrive=false", async () => {
    const { ctx, pending } = createTestCtx();
    const seenCalls: Array<{ url: string; options?: { isHyperdrive?: boolean } }> = [];

    const fakePg = Object.assign(
      async () => [],
      {
        end: async () => {}
      }
    ) as unknown as PgSql;

    const handler = createWorkerHandler({
      createPg: (url, options) => {
        seenCalls.push({ url, options });
        return fakePg;
      }
    });

    const res = await handler.fetch(
      new Request("https://virality.example/api/health"),
      {
        NODE_ENV: "development",
        DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/virality"
      },
      ctx
    );
    await Promise.all(pending);

    expect(res.status).toBe(200);
    expect(seenCalls).toEqual([
      {
        url: "postgresql://postgres:postgres@127.0.0.1:5432/virality",
        options: { isHyperdrive: false }
      }
    ]);
  });

  it("wires default Worker Postgres client with Hyperdrive SSL disabled, fetch_types disabled, and prepare enabled", async () => {
    const { ctx, pending } = createTestCtx();
    const hyperdriveUrl = "postgresql://hd:pass@abc.hyperdrive.local:5432/postgres?sslmode=require";
    const sql = createWorkerPgClient(hyperdriveUrl, { isHyperdrive: true });
    try {
      expect(sql.options.ssl).toBe(false);
      expect(sql.options.fetch_types).toBe(false);
      expect(sql.options.prepare).toBe(true);
      expect(sql.options.max).toBe(3);
    } finally {
      await sql.end();
    }

    const res = await worker.fetch(
      new Request("https://virality.example/api/health"),
      {
        NODE_ENV: "production",
        HYPERDRIVE: {
          connectionString: hyperdriveUrl
        }
      },
      ctx
    );
    await Promise.all(pending);

    expect(res.status).toBe(200);
  });
});
