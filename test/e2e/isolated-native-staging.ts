import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { createServer as createHttpsServer } from "node:https";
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
  const tlsCert = process.env.VIRALITY_HOSTED_TEST_TLS_CERT;
  const tlsKey = process.env.VIRALITY_HOSTED_TEST_TLS_KEY;
  assert.equal(Boolean(tlsCert), Boolean(tlsKey), "Set both disposable TLS test files.");
  const hosted = Boolean(tlsCert);
  const baseUrl = `${hosted ? "https" : "http"}://${loopback}:${port}`;
  if (hosted) {
    assert.equal(parsed.hostname, loopback, "Hosting test must use a loopback database.");
    assert.equal(parsed.searchParams.get("sslmode"), "verify-full");
    await mkdir(rootDir, { mode: 0o700 });
  } else {
    assertLocalNodeMediaEnvironment(databaseUrl, baseUrl, baseUrl);
  }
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
    proxy = tlsCert && tlsKey
      ? serve({ fetch: gateway.fetch, hostname: loopback, port, createServer: createHttpsServer,
          serverOptions: { cert: await readFile(tlsCert), key: await readFile(tlsKey) } })
      : serve({ fetch: gateway.fetch, hostname: loopback, port });
    await once(proxy, "listening");
    const startChild = async () => {
      child = spawn(process.execPath, ["--import", "tsx", "src/server/index.ts"], {
        env: { ...process.env, NODE_ENV: hosted ? "production" : "development", APP_URL: baseUrl, PORT: String(internalPort),
          DATABASE_URL: databaseUrl, SUPABASE_URL: baseUrl, SUPABASE_SECRET_KEY: devSecret,
          SUPABASE_PUBLISHABLE_KEY: devPublic, VIRALITY_MEDIA_MODE: hosted ? "hosted" : "node", VIRALITY_MEDIA_ROOT: rootDir },
        stdio: ["ignore", "inherit", "inherit"]
      });
      for (let i = 0; i < 120; i++) {
        if (child.exitCode !== null || child.signalCode !== null) throw new Error("Staging process exited before readiness.");
        try {
          const response = await fetch(upstream + "/api/public/config", { signal: AbortSignal.timeout(1_000) });
          if (response.ok && (await response.json()).mediaGenerationAvailable === true) break;
        } catch { /* startup poll */ }
        if (i === 119) throw new Error("Timed out waiting for the staging process.");
        await setTimeout(250);
      }
      if (hosted) {
        const outbox = await fetch(upstream + "/api/dev/outbox", { signal: AbortSignal.timeout(2_000) });
        assert.equal(outbox.status, 404, "The real production process must not expose the fixture outbox.");
      }
    };
    await startChild();
    return {
      baseUrl,
      async restart(interruptedClipId?: string) {
        await stopChild();
        if (interruptedClipId) {
          const writable = createPgClient(databaseUrl);
          try {
            const rows = await writable`
              UPDATE clips SET render_status = 'rendering', media_bytes = NULL, media_url = NULL, vtt_content = NULL
              WHERE id = ${interruptedClipId} AND render_status = 'ready' RETURNING id
            `;
            assert.equal(rows.length, 1, "Interrupted render fixture must reference a ready clip.");
          } finally {
            await writable.end();
          }
        }
        await startChild();
      },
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
