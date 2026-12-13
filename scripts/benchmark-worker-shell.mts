import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { createWorkerHandler } from "../src/server/worker.js";
import type { PgSql } from "../src/server/db/pg-client.js";

const [checkout, repetitions = "1200"] = process.argv.slice(2);
assert.ok(checkout, "Usage: tsx scripts/benchmark-worker-shell.mts CHECKOUT [requests]");
const count = Number(repetitions);
assert.ok(Number.isSafeInteger(count) && count >= 6);
const modulePath = pathToFileURL(resolve(checkout, "src/server/worker.ts")).href;
const { createWorkerHandler: create } = (await import(modulePath)) as { createWorkerHandler: typeof createWorkerHandler };
const shell = readFileSync(resolve(checkout, "dist/client/index.html"), "utf8");
let databaseFactories = 0;
let assets = 0;
let backgroundTasks = 0;
let bytes = 0;
const factory = create({
  createPg: () => {
    databaseFactories++;
    return { end: async () => {} } as PgSql;
  }
});
const env = {
  NODE_ENV: "production",
  HYPERDRIVE: { connectionString: "postgresql://bench.invalid/virality" },
  ASSETS: {
    async fetch(input: RequestInfo | URL, init?: RequestInit) {
      assets++;
      const url = new URL(input instanceof Request ? input.url : input);
      const method = input instanceof Request ? input.method : init?.method;
      return url.pathname === "/"
        ? new Response(method === "HEAD" ? null : shell, { headers: { "content-type": "text/html" } })
        : new Response("missing", { status: 404 });
    }
  }
};
const routes = [
  { path: "/", status: 200, method: "GET" },
  { path: "/dashboard/configure", status: 200, method: "GET" },
  { path: "/dashboard/jobs/fixture", status: 200, method: "GET" },
  { path: "/dashboard/calendar", status: 200, method: "HEAD" },
  { path: "/app/calendar?view=month", status: 308, method: "GET" },
  { path: "/pricing", status: 200, method: "GET" }
] as const;

async function request(index: number) {
  const route = routes[index % routes.length]!;
  const pending: Promise<unknown>[] = [];
  const res = await factory.fetch(new Request("https://virality.example" + route.path, { method: route.method }), env, {
    waitUntil: p => { backgroundTasks++; pending.push(p); },
    passThroughOnException() {}
  });
  assert.equal(res.status, route.status);
  const body = await res.text();
  if (route.status === 308) assert.equal(res.headers.get("location"), "/dashboard/calendar?view=month");
  if (route.status === 200) assert.equal(body, route.method === "HEAD" ? "" : shell);
  await Promise.all(pending);
  bytes += Buffer.byteLength(body);
}

for (let i = 0; i < 150; i++) await request(i);
databaseFactories = assets = backgroundTasks = bytes = 0;
const beforeCpu = process.cpuUsage();
const start = performance.now();
for (let i = 0; i < count; i++) await request(i);
const wallMs = performance.now() - start;
const cpu = process.cpuUsage(beforeCpu);
console.log(JSON.stringify({ count, wallMs, cpuMs: (cpu.user + cpu.system) / 1000,
  maxRssKiB: process.resourceUsage().maxRSS, databaseFactories, backgroundTasks, assets, bytes, errors: 0 }));
