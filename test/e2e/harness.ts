import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { chromium, type Browser, type Page } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import { StubEmailAdapter, SystemClock } from "../../src/server/adapters/stubs.js";
import { SupabaseAuthAdminAdapter } from "../../src/server/adapters/supabase-auth.js";
import { createApp, type AppInstance, type AppOverrides } from "../../src/server/app.js";
import { createPgTestContext, type PgTestContext } from "../helpers/pg-test.js";
import { createGoTrueStub, type GoTrueStubHandle } from "./gotrue-stub.js";

const E2E_PUBLISHABLE_KEY = "sb_publishable_e2e_key";
const E2E_SECRET_KEY = "sb_secret_e2e_key";

export interface E2eServerHandle {
  baseUrl: string;
  pgCtx: PgTestContext;
  gotrue: GoTrueStubHandle;
  instance: AppInstance;
  close: () => Promise<void>;
}

export async function startE2eServer(
  overrides: AppOverrides = {},
  makeRuntimeOverrides?: (pg: PgTestContext["sql"]) => AppOverrides
): Promise<E2eServerHandle> {
  const pgCtx = await createPgTestContext();
  let rootApp: Hono | null = null;

  const server = serve({
    fetch: (request) => {
      if (!rootApp) {
        return new Response("Server initializing", { status: 503 });
      }
      return rootApp.fetch(request);
    },
    port: 0,
    hostname: "127.0.0.1"
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("listening", () => resolve());
      server.once("error", reject);
    });

    const addr = server.address() as AddressInfo | null;
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to resolve bound E2E server port.");
    }

    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const clock = overrides.clock ?? new SystemClock();
    const email =
      overrides.email instanceof StubEmailAdapter
        ? overrides.email
        : new StubEmailAdapter(clock);

    const gotrue = await createGoTrueStub({
      baseUrl,
      secretKey: E2E_SECRET_KEY,
      pgCtx,
      clock,
      email
    });

    const instance = createApp({
      pg: pgCtx.sql,
      clock,
      email,
      appUrl: baseUrl,
      supabaseConfig: {
        url: baseUrl,
        publishableKey: E2E_PUBLISHABLE_KEY
      },
      authAdmin: new SupabaseAuthAdminAdapter(baseUrl, E2E_SECRET_KEY),
      enableDevOutbox: true,
      ...overrides,
      ...makeRuntimeOverrides?.(pgCtx.sql)
    });

    const composite = new Hono();
    composite.route("/auth/v1", gotrue.app);
    composite.route("/", instance.app);
    rootApp = composite;

    return {
      baseUrl,
      pgCtx,
      gotrue,
      instance,
      close: async () => {
        await new Promise<void>((resolve, reject) => {
          server.close((err) => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        });
        instance.close();
        await instance.services.queue.waitForIdle().catch(() => {});
        await pgCtx.cleanup();
      }
    };
  } catch (err) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    }).catch(() => {});
    await pgCtx.cleanup().catch(() => {});
    throw err;
  }
}

export async function openCompletedClips(
  page: Page,
  projectUrl = "**/dashboard/projects/**"
): Promise<void> {
  await page.getByTestId("view-clips-btn").click();
  await page.waitForURL(projectUrl);
}

// The studio picker exposes the current workspace name; the roster owns creator metadata.
export async function assertActiveCreatorWorkspace(
  page: Page,
  workspaceName: string,
  creatorName: string
): Promise<void> {
  const picker = page.getByTestId("workspace-switcher");
  const trigger = picker.getByRole("button", {
    name: `Change workspace. Current: ${workspaceName}`,
    exact: true
  });
  await trigger.waitFor({ state: "visible" });
  const workspaceId = await picker.getAttribute("data-workspace-id");
  assert.ok(workspaceId, "Expected the picker to identify the active workspace.");

  const rosterCard = page.getByTestId(`workspace-card-${workspaceId}`);
  await rosterCard.getByText("Active", { exact: true }).waitFor({ state: "visible" });
  assert.ok(await rosterCard.getByText(workspaceName, { exact: true }).isVisible());
  assert.ok(await rosterCard.getByText(`Creator: ${creatorName} ·`, { exact: false }).isVisible());
}

export async function getPageAccessToken(page: Page): Promise<string> {
  const token = await page.evaluate(() => {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith("sb-") || !key.endsWith("-auth-token")) {
        continue;
      }
      const raw = window.localStorage.getItem(key);
      if (!raw) {
        continue;
      }
      try {
        const parsed = JSON.parse(raw) as { access_token?: string };
        if (typeof parsed.access_token === "string" && parsed.access_token.length > 0) {
          return parsed.access_token;
        }
      } catch {
        // Ignore malformed storage entries
      }
    }
    return null;
  });

  if (!token) {
    throw new Error("Expected active Supabase access_token in browser localStorage.");
  }
  return token;
}

export async function getBearerHeaders(page: Page): Promise<{ authorization: string }> {
  const token = await getPageAccessToken(page);
  return { authorization: `Bearer ${token}` };
}

export async function signupAndVerifyOwner(
  page: Page,
  baseUrl: string,
  emailAddress: string,
  options?: {
    password?: string;
    expectedRedirect?: "/dashboard" | "/dashboard/configure";
  }
): Promise<void> {
  const password = options?.password ?? "super-secure-password";
  const expectedRedirect = options?.expectedRedirect ?? "/dashboard";

  await page.goto(`${baseUrl}/signup`, { waitUntil: "networkidle" });
  await page.getByLabel("Work email").fill(emailAddress);
  await page.getByLabel("Password").fill(password);
  await page
    .getByRole("button", { name: "Create account & send verification" })
    .click();

  await page.getByTestId("verification-pending").waitFor({ state: "visible" });

  const outboxRes = await page.request.get(
    `${baseUrl}/api/dev/outbox?to=${encodeURIComponent(emailAddress)}`
  );
  assert.equal(outboxRes.status(), 200);
  const outboxJson = (await outboxRes.json()) as { emails: SentEmail[] };
  const email = [...outboxJson.emails]
    .reverse()
    .find((item) => item.kind === "verification");
  assert.equal(email?.kind, "verification");
  if (email?.kind !== "verification") {
    throw new Error("Expected verification email");
  }

  await page.goto(`${baseUrl}${email.verifyUrl}`, { waitUntil: "networkidle" });
  await page.waitForURL((url) => url.pathname === expectedRedirect);
}

export async function upgradeToProViaApi(page: Page, baseUrl: string): Promise<void> {
  const headers = await getBearerHeaders(page);
  const res = await page.request.post(`${baseUrl}/api/billing/checkout`, {
    headers,
    data: { plan: "pro", interval: "monthly" }
  });
  assert.equal(res.status(), 200);
  await page.reload({ waitUntil: "networkidle" });
}

export function resolveChromeExecutable(): string {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  try {
    const playwrightExecutable = chromium.executablePath();
    if (playwrightExecutable && existsSync(playwrightExecutable)) {
      return playwrightExecutable;
    }
  } catch {
    // Fall through to explicit error if Playwright executable resolution is unavailable.
  }
  throw new Error(
    "Chrome executable not found. Set CHROME_PATH to a Chrome/Chromium binary."
  );
}

export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({
    executablePath: resolveChromeExecutable(),
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  });
}
