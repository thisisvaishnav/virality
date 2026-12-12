import { describe, expect, it } from "vitest";
import worker from "../../src/server/worker.js";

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
});
