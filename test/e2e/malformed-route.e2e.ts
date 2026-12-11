import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import { startE2eServer } from "./harness.js";

export async function runMalformedRouteE2e(browser: Browser): Promise<void> {
  const server = await startE2eServer();
  const context = await browser.newContext();
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  try {
    for (const path of ["/app/jobs/%E0%A4%A", "/app/projects/%E0%A4%A"]) {
      await page.goto(`${server.baseUrl}${path}`);
      const notFound = await page.getByRole("heading", { name: "Page not found", exact: true })
        .waitFor({ timeout: 2500 }).then(() => true, () => false);
      assert.deepEqual(pageErrors, [], `${path} must not throw from the router`);
      assert.ok(notFound, `${path} must show the not-found page`);
    }
  } finally {
    await context.close();
    await server.close();
  }
}
