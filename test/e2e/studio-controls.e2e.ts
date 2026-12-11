import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import { openCompletedClips, signupAndVerifyOwner, startE2eServer } from "./harness.js";

export async function runStudioControlsE2e(browser: Browser): Promise<void> {
  const server = await startE2eServer();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const origin = server.baseUrl;

  try {
    await signupAndVerifyOwner(page, origin, "studio.controls.e2e@example.com");
    const collapse = page.getByRole("button", { name: "Minimize sidebar", exact: true });
    await collapse.click();
    await page.getByRole("button", { name: "Expand sidebar", exact: true }).waitFor();
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Expand sidebar", exact: true }).click();
    await collapse.waitFor();

    // Recover from a transient library error without reloading the page.
    let failNextRead = true;
    await page.route((url) => url.pathname === "/api/board", async (route) => {
      if (!failNextRead) return route.continue();
      failNextRead = false;
      await route.fulfill({ status: 503, json: { error: { message: "Temporary library error" } } });
    });
    await page.goto(`${origin}/app/library`);
    const library = page.getByTestId("clip-library");
    await library.getByRole("alert").waitFor();
    await library.getByRole("button", { name: "Try again" }).click();
    await library.getByRole("heading", { name: "No clips yet" }).waitFor();
    await library.getByRole("link", { name: "Go to dashboard" }).click();

    // A rendered clip can be favorited, revisited after reload, and unstarred.
    await page.getByRole("link", { name: "Open Configure" }).click();
    await page.getByLabel("YouTube source URL").fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await page.getByRole("button", { name: "Load YouTube video" }).click();
    await page.getByTestId("loaded-source-card").waitFor();
    await page.getByTestId("generate-clips-btn").click();
    await openCompletedClips(page);
    const projectUrl = page.url();
    await page.getByTestId("moment-ranked-list").waitFor();
    await page.getByLabel("Top N:").fill("1");
    await page.getByTestId("generate-top-n-btn").click();
    await page.locator('[data-testid^="clip-card-"][data-clip-status="ready"]').first().waitFor();

    await page.goto(`${origin}/app/library`);
    const card = library.locator('[data-testid^="library-clip-"]').first();
    const id = await card.getAttribute("data-testid");
    assert.ok(id);
    const star = library.getByTestId(id).getByRole("button", { name: /^Favorite / });
    assert.equal(await star.getAttribute("aria-pressed"), "false");
    await star.click();
    assert.equal(await star.getAttribute("aria-pressed"), "true");
    await library.getByRole("link", { name: "Favorites", exact: true }).click();
    await page.reload({ waitUntil: "networkidle" });
    const favorite = library.getByTestId(id);
    await favorite.waitFor();
    assert.equal(await favorite.getByRole("link", { name: /^Review project/ }).getAttribute("href"),
      new URL(projectUrl).pathname);
    await favorite.getByRole("button", { name: /^Favorite / }).click();
    await library.getByRole("heading", { name: "No favorites yet" }).waitFor();

    // The mobile report page prepares local text; it never submits the draft.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("app-mobile-menu-btn").click();
    const drawer = page.getByTestId("app-mobile-drawer");
    await drawer.getByRole("link", { name: "Report Issue", exact: true }).click();
    await page.getByRole("heading", { name: "Report Issue", exact: true }).waitFor();
    await drawer.waitFor({ state: "hidden" });
    const interactions: string[] = [];
    page.on("request", (request) => {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) interactions.push(new URL(request.url()).pathname);
    });
    const draft = page.getByLabel("Issue details");
    const copy = page.getByRole("button", { name: "Copy report", exact: true });
    assert.equal(await copy.isEnabled(), false);
    await draft.fill("  ");
    assert.equal(await copy.isEnabled(), false);
    await page.evaluate(`Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("Clipboard permission denied")) }
    }); void 0;`);
    await draft.fill("A test report for the clip review page.");
    await copy.click();
    await page.getByText("Could not copy automatically.", { exact: false }).waitFor();
    const selectedText = await draft.evaluate((element: HTMLTextAreaElement) =>
      element.value.slice(element.selectionStart, element.selectionEnd));
    assert.equal(selectedText, "A test report for the clip review page.");
    assert.deepEqual(interactions, []);
  } finally {
    await context.close();
    await server.close();
  }
}
