import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import { signupAndVerifyOwner, startE2eServer } from "./harness.js";

async function collectLinks(page: Page, origin: string, paths: readonly string[]) {
  const found = new Map<string, string>();
  for (const path of paths) {
    await page.goto(`${origin}${path}`, { waitUntil: "networkidle" });
    await page.locator(".sv-root").first().waitFor();
    for (const href of await page.locator('a[href]').evaluateAll((links) =>
      links.map((anchor) => (anchor as HTMLAnchorElement).href))) {
      const url = new URL(href);
      if (url.origin !== origin || url.pathname.startsWith("/api/")) continue;
      if (!found.has(url.href)) found.set(url.href, path);
    }
  }
  return found;
}

async function verifyLinks(page: Page, links: Map<string, string>) {
  for (const [url, from] of links) {
    const response = await page.goto(url, { waitUntil: "networkidle" });
    assert.ok(response === null || response.ok(), `Broken link from ${from} to ${url}: HTTP ${response?.status()}`);
    assert.equal(await page.getByTestId("not-found-card").count(), 0, `Unknown app route from ${from} to ${url}`);
    const { hash } = new URL(url);
    if (hash) {
      const target = decodeURIComponent(hash.slice(1));
      assert.ok(await page.evaluate((id) => document.getElementById(id) !== null ||
        document.getElementsByName(id).length > 0, target), `Missing fragment ${hash} in link from ${from} to ${url}`);
    }
  }
}

export async function runLinkAuditE2e(browser: Browser): Promise<void> {
  const server = await startE2eServer();
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  try {
    await context.route(/^https?:\/\//, (route) =>
      new URL(route.request().url()).origin === server.baseUrl
        ? route.continue()
        : route.fulfill({ status: 200, body: "" })
    );
    const publicLinks = await collectLinks(page, server.baseUrl, ["/", "/pricing", "/faq", "/privacy", "/login", "/signup"]);
    assert.ok(publicLinks.size >= 6, "The public link audit must discover the primary navigation");
    await verifyLinks(page, publicLinks);

    await signupAndVerifyOwner(page, server.baseUrl, "link-audit.e2e@example.com");
    const studioLinks = await collectLinks(page, server.baseUrl, [
      "/app", "/app/configure", "/app/library", "/app/library/favorites",
      "/app/workspaces", "/app/board", "/app/billing", "/app/settings", "/app/shortcuts", "/app/help", "/app/report-issue"
    ]);
    assert.ok(studioLinks.size >= 13, "The studio link audit must discover the application navigation");
    await verifyLinks(page, studioLinks);
  } finally {
    await context.close();
    await server.close();
  }
}
