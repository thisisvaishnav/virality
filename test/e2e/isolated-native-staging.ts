import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { setTimeout } from "node:timers/promises";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { StubEmailAdapter, SystemClock } from "../../src/server/adapters/stubs.js";
import { assertLocalNodeMediaEnvironment } from "../../src/server/adapters/node-real-media.js";
import { createPgClient } from "../../src/server/db/pg-client.js";
import { applyPgSchema } from "../../src/server/db/pg-schema.js";
import { createPgTestContext } from "../helpers/pg-test.js";
import { createGoTrueStub } from "./gotrue-stub.js";

const loopback = "127.0.0.1";
const devSecret = "sb_secret_isolated_staging_e2e";
const devPublic = "sb_publishable_isolated_staging_e2e";

async function freePort(): Promise<number> {
  const socket = createServer();
  socket.listen(0, loopback);
  await once(socket, "listening");
  const { port } = socket.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return port;
}

export async function startIsolatedNativeStaging(rootDir: string) {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  assert.ok(databaseUrl, "Set TEST_DATABASE_URL to a fresh disposable database.");
  const parsed = new URL(databaseUrl);
  assert.ok(parsed.pathname.endsWith("_staging_test"), "Use a fresh *_staging_test database.");
  const port = await freePort();
  const baseUrl = `http://${loopback}:${port}`;
  assertLocalNodeMediaEnvironment(databaseUrl, baseUrl, baseUrl);
  const pgCtx = await createPgTestContext(databaseUrl);
  let proxy: ReturnType<typeof serve> | undefined;
  let child: ChildProcess | undefined;
  const stopChild = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const current = child;
    const exited = once(current, "exit");
    current.kill("SIGTERM");
    const deadline = new AbortController();
    try {
      const outcome = await Promise.race([exited, setTimeout(22_000, null, { signal: deadline.signal })]);
      if (outcome === null) {
        current.kill("SIGKILL");
        await exited;
        throw new Error("Staging process did not shut down gracefully.");
      }
      assert.equal(outcome[0], 0, "Staging process did not shut down cleanly.");
    } finally {
      deadline.abort();
      child = undefined;
    }
  };

  try {
    const pg = createPgClient(databaseUrl);
    try {
      const existing = await pg`SELECT to_regclass('public.accounts') AS accounts`;
      assert.equal(existing[0]?.accounts, null, "Create a fresh disposable staging database for every run.");
      await applyPgSchema(pg);
    } finally {
      await pg.end();
    }
    const internalPort = await freePort();
    const upstream = `http://${loopback}:${internalPort}`;
    const clock = new SystemClock();
    const email = new StubEmailAdapter(clock);
    const auth = await createGoTrueStub({ baseUrl, secretKey: devSecret, pgCtx, clock, email });
    const gateway = new Hono();
    gateway.route("/auth/v1", auth.app);
    gateway.get("/api/dev/outbox", (c) => {
      const to = c.req.query("to");
      return c.json({ emails: to ? email.outbox.filter((item) => item.to === to) : [] });
    });
    gateway.all("*", async (c) => {
      const request = c.req.raw;
      const origin = new URL(request.url);
      const headers = new Headers(request.headers);
      headers.delete("host");
      headers.delete("connection");
      const body = request.method === "GET" || request.method === "HEAD" ? null : request.body;
      return fetch(upstream + origin.pathname + origin.search, {
        method: request.method, headers, body, redirect: "manual",
        ...(body ? { duplex: "half" } : {})
      });
    });
    proxy = serve({ fetch: gateway.fetch, hostname: loopback, port });
    await once(proxy, "listening");
    const startChild = async () => {
      child = spawn(process.execPath, ["--import", "tsx", "src/server/index.ts"], {
        env: { ...process.env, NODE_ENV: "development", APP_URL: baseUrl, PORT: String(internalPort),
          DATABASE_URL: databaseUrl, SUPABASE_URL: baseUrl, SUPABASE_SECRET_KEY: devSecret,
          SUPABASE_PUBLISHABLE_KEY: devPublic, VIRALITY_MEDIA_MODE: "node", VIRALITY_MEDIA_ROOT: rootDir },
        stdio: ["ignore", "inherit", "inherit"]
      });
      for (let i = 0; i < 120; i++) {
        if (child.exitCode !== null || child.signalCode !== null) throw new Error("Staging process exited before readiness.");
        try {
          const response = await fetch(upstream + "/api/public/config", { signal: AbortSignal.timeout(1_000) });
          if (response.ok && (await response.json()).mediaGenerationAvailable === true) return;
        } catch { /* startup poll */ }
        await setTimeout(250);
      }
      throw new Error("Timed out waiting for the staging process.");
    };
    await startChild();
    return {
      baseUrl,
      async restart() { await stopChild(); await startChild(); },
      async close() {
        try { await stopChild(); }
        finally {
          if (proxy && "closeAllConnections" in proxy) proxy.closeAllConnections();
          proxy?.close();
          await pgCtx.cleanup();
        }
      }
    };
  } catch (error) {
    await stopChild().catch(() => {});
    if (proxy && "closeAllConnections" in proxy) proxy.closeAllConnections();
    proxy?.close();
    await pgCtx.cleanup().catch(() => {});
    throw error;
  }
}
