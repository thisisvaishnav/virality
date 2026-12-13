import { describe, expect, it } from "vitest";
import worker, { createWorkerHandler } from "../../src/server/worker.js";
import type { PgSql } from "../../src/server/db/pg-client.js";

describe("Worker browser routes", () => {
  it("serves known pages and legacy URLs without disguising missing pages or assets", async () => {
    const pending: Promise<unknown>[] = [];
    const env = {
      ASSETS: {
        async fetch(input: RequestInfo | URL): Promise<Response> {
          const url = new URL(input instanceof Request ? input.url : input);
          if (url.pathname === "/") return new Response("<html>shell</html>", { headers: { "content-type": "text/html" } });
          if (url.pathname === "/assets/index.js") return new Response("export {};");
          return new Response("Missing asset", { status: 404 });
        }
      }
    };
    const get = (path: string, method = "GET") =>
      worker.fetch(new Request("https://virality.example" + path, { method }), env, {
        waitUntil: (promise) => { pending.push(promise); },
        passThroughOnException() {}
      });
    try {
      for (const path of ["/pricing", "/dashboard/projects/sample", "/dashboard/jobs/sample"]) {
        const page = await get(path);
        expect(page.status).toBe(200);
        expect(await page.text()).toBe("<html>shell</html>");
      }
      const redirect = await get("/app/calendar?view=month");
      expect(redirect.status).toBe(308);
      expect(redirect.headers.get("location")).toBe("/dashboard/calendar?view=month");
      const unknown = await get("/no-such-page");
      expect(unknown.status).toBe(404);
      expect(await unknown.text()).toBe("<html>shell</html>");
      expect((await get("/no-such-page", "HEAD")).status).toBe(404);
      const missingAsset = await get("/assets/missing.js");
      expect(missingAsset.status).toBe(404);
      expect(await missingAsset.text()).toBe("Missing asset");
      expect(await (await get("/assets/index.js")).text()).toBe("export {};");
      expect((await get("/api/no-such-route")).headers.get("content-type")).toContain("application/json");
    } finally {
      await Promise.all(pending);
    }
  });

  it("skips API initialization only for recognized browser GET and HEAD requests", async () => {
    let pgClients = 0;
    const promises: Promise<unknown>[] = [];
    const handler = createWorkerHandler({
      createPg: () => {
        pgClients++;
        return { end: async () => {} } as PgSql;
      }
    });
    const env = {
      NODE_ENV: "production",
      HYPERDRIVE: { connectionString: "postgresql://bench.invalid/virality" },
      ASSETS: {
        async fetch(input: RequestInfo | URL, init?: RequestInit) {
          const url = new URL(input instanceof Request ? input.url : input);
          const method = input instanceof Request ? input.method : init?.method;
          return url.pathname === "/"
            ? new Response(method === "HEAD" ? null : "<html>shell</html>", { headers: { "content-type": "text/html" } })
            : new Response("Not found", { status: 404 });
        }
      }
    };
    const get = (path: string, method = "GET") =>
      handler.fetch(new Request("https://virality.example" + path, { method }), env, {
        waitUntil: promise => { promises.push(promise); },
        passThroughOnException() {}
      });
    for (const path of ["/", "/dashboard", "/dashboard/jobs/example", "/auth/callback?code=sample"]) {
      const res = await get(path);
      expect(await res.text()).toBe("<html>shell</html>");
    }
    const legacy = await get("/app/calendar?view=month");
    expect([legacy.status, legacy.headers.get("location")]).toEqual([308, "/dashboard/calendar?view=month"]);
    expect(await (await get("/dashboard", "HEAD")).text()).toBe("");
    expect(pgClients).toBe(0);
    expect(promises).toHaveLength(0);

    const health = await get("/api/health");
    expect(await health.json()).toMatchObject({ ok: true });
    expect((await get("/api/clips/example/download")).status).toBe(401);
    expect((await get("/unknown")).status).toBe(404);
    expect((await get("/dashboard", "POST")).status).toBe(404);
    await Promise.all(promises);
    expect(pgClients).toBe(4);
  });
});
