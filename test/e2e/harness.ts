import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { chromium, type Browser } from "playwright-core";
import { createApp, type AppInstance, type AppOverrides } from "../../src/server/app.js";

export interface E2eServerHandle {
  baseUrl: string;
  instance: AppInstance;
  close: () => Promise<void>;
}

export async function startE2eServer(
  overrides: AppOverrides = {}
): Promise<E2eServerHandle> {
  const tempDir = mkdtempSync(join(tmpdir(), "virality-e2e-"));
  const dbPath = join(tempDir, "e2e.sqlite");

  const instance = createApp({
    dbPath,
    enableDevOutbox: true,
    ...overrides
  });

  const server = serve({
    fetch: instance.app.fetch,
    port: 0,
    hostname: "127.0.0.1"
  });

  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
  });

  const addr = server.address() as AddressInfo | null;
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to resolve bound E2E server port.");
  }

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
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
      rmSync(tempDir, { recursive: true, force: true });
    }
  };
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
