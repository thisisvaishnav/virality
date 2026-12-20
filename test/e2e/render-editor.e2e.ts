import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type {
  RenderClipInput,
  RenderClipOutput,
  RenderPort
} from "../../src/server/adapters/ports.js";
import { StubRenderAdapter } from "../../src/server/adapters/stubs.js";
import { openCompletedClips,
  getBearerHeaders,
  signupAndVerifyOwner,
  startE2eServer,
  upgradeToProViaApi
} from "./harness.js";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function analyzeDefaultVideo(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Add video & configure" }).click();
  await page.waitForURL("**/dashboard/configure");

  await page
    .getByLabel("YouTube source URL")
    .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await page.getByRole("button", { name: "Load YouTube video" }).click();
  await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });

  await page.getByTestId("generate-clips-btn").click();
  await openCompletedClips(page);
  await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });
}

export async function runRenderEditorE2e(browser: Browser): Promise<void> {
  // Flow 1: Progressive rendering, partial failure + manual retry, lightweight editor, 720p watermarked trial export
  {
    const baseRender = new StubRenderAdapter();
    const slowGate = createDeferred<void>();
    const seenClipIds: string[] = [];
    let gatedClipId = "";
    let failingClipId = "";
    let shouldFailPersistent = true;

    const controlledRender: RenderPort = {
      async renderClip(input: RenderClipInput): Promise<RenderClipOutput> {
        if (!seenClipIds.includes(input.clipId)) {
          seenClipIds.push(input.clipId);
          if (seenClipIds.length === 2) gatedClipId = input.clipId;
          if (seenClipIds.length === 3) failingClipId = input.clipId;
        }
        if (gatedClipId && input.clipId === gatedClipId) {
          await slowGate.promise;
        }
        if (failingClipId && input.clipId === failingClipId && shouldFailPersistent) {
          return { ok: false, reason: "Simulated persistent render error." };
        }
        return baseRender.renderClip(input);
      }
    };

    const server = await startE2eServer({ render: controlledRender });
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await signupAndVerifyOwner(page, server.baseUrl, "render.trial@example.com");
      await analyzeDefaultVideo(page);

      // Top 3 clips auto-render as soon as analysis completes and redirects directly to the clips page
      await page.getByTestId("rendered-clips-section").waitFor({ state: "visible" });

      // Wait until clip #1 is Ready and clip #3 is Failed while clip #2 is still gated (Rendering/Queued)
      await page.waitForFunction(() => {
        const cards = Array.from(document.querySelectorAll('[data-testid^="clip-card-"]'));
        const statuses = cards.map((el) => el.getAttribute("data-clip-status"));
        return (
          statuses.includes("ready") &&
          statuses.includes("failed") &&
          (statuses.includes("rendering") || statuses.includes("queued"))
        );
      });

      const midSummary = (await page.getByTestId("render-progress-summary").textContent()) ?? "";
      assert.match(midSummary, /1 of 3 ready/i);
      assert.match(midSummary, /1 rendering/i);
      assert.match(midSummary, /1 failed/i);

      // Release gated clip #2 and confirm it completes while #3 stays Failed with Retry button
      slowGate.resolve();
      await page.waitForFunction(() => {
        const summary = document.querySelector('[data-testid="render-progress-summary"]');
        return summary?.textContent?.includes("2 of 3 ready") ?? false;
      });

      // Verify manual retry recovers clip #3
      shouldFailPersistent = false;
      const retryBtn = page.locator('[data-testid^="retry-clip-btn-"]').first();
      await retryBtn.waitFor({ state: "visible" });
      await retryBtn.click();

      await page.waitForFunction(() => {
        const summary = document.querySelector('[data-testid="render-progress-summary"]');
        return summary?.textContent?.includes("3 of 3 ready") ?? false;
      });

      // Verify trial output badge is 720p · Watermarked
      const firstCardText =
        (await page.locator('[data-testid^="clip-card-"]').first().textContent()) ?? "";
      assert.match(firstCardText, /720p · Watermarked/i);

      // Open lightweight post-render editor on first clip
      const editBtn = page.locator('[data-testid^="edit-clip-btn-"]').first();
      await editBtn.click();
      await page.getByTestId("clip-editor-panel").waitFor({ state: "visible" });

      // Skeuomorphic editor chassis, screws, recessed wells, :focus-visible, and zero overflow on desktop + 375px mobile
      const editorHardware = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="clip-editor-panel"]');
        return {
          isChassis: Boolean(panel?.classList.contains("skeuo-chassis")),
          screwCount: panel?.querySelectorAll(":scope > .skeuo-screw").length ?? 0,
          wellCount: panel?.querySelectorAll(".skeuo-well").length ?? 0
        };
      });
      assert.equal(editorHardware.isChassis, true, "ClipEditorPanel must use .skeuo-chassis");
      assert.equal(editorHardware.screwCount, 4, "ClipEditorPanel must render 4 corner screws");
      assert.ok(editorHardware.wellCount >= 4, "ClipEditorPanel must use .skeuo-well surfaces");

      await page.setViewportSize({ width: 1280, height: 800 });
      const desktopEditorOverflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      }));
      assert.ok(
        desktopEditorOverflow.scrollWidth <= desktopEditorOverflow.innerWidth,
        `Desktop ClipEditorPanel horizontal overflow: ${JSON.stringify(desktopEditorOverflow)}`
      );

      await page.setViewportSize({ width: 375, height: 812 });
      const mobileEditorOverflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      }));
      assert.ok(
        mobileEditorOverflow.scrollWidth <= mobileEditorOverflow.innerWidth,
        `Mobile 375px ClipEditorPanel horizontal overflow: ${JSON.stringify(mobileEditorOverflow)}`
      );
      await page.setViewportSize({ width: 1280, height: 800 });

      const trimStartInput = page.getByLabel("Trim start (sec)");
      await trimStartInput.focus();
      const trimStartFocus = await trimStartInput.evaluate((el) => ({
        matchesFocusVisible: el.matches(":focus-visible"),
        boxShadow: window.getComputedStyle(el).boxShadow
      }));
      assert.equal(trimStartFocus.matchesFocusVisible, true);
      assert.notEqual(
        trimStartFocus.boxShadow,
        "none",
        "Expected explicit :focus-visible box-shadow on Trim start input"
      );

      const saveEditorBtn = page.getByTestId("save-clip-edits-btn");
      await saveEditorBtn.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      const saveEditorFocus = await saveEditorBtn.evaluate((el) => ({
        isActiveElement: document.activeElement === el,
        matchesFocusVisible: el.matches(":focus-visible"),
        boxShadow: window.getComputedStyle(el).boxShadow
      }));
      assert.equal(saveEditorFocus.isActiveElement, true);
      assert.equal(saveEditorFocus.matchesFocusVisible, true);
      assert.notEqual(
        saveEditorFocus.boxShadow,
        "none",
        "Expected explicit :focus-visible box-shadow on Save clip edits button"
      );

      // Confirm no multitrack timeline NLE terminology exists
      const editorText = (await page.getByTestId("clip-editor-panel").textContent()) ?? "";
      assert.doesNotMatch(editorText, /multitrack|audio track|layer 2/i);

      await page.getByLabel("Trim start (sec)").fill("8");
      await page.getByLabel("Trim end (sec)").fill("36");
      await page.getByLabel(/Caption line 1/i).fill("Updated E2E hook caption.");
      await page.getByTestId("save-clip-edits-btn").click();

      await page.getByTestId("clip-editor-saved-banner").waitFor({ state: "visible" });
      const previewText =
        (await page.getByTestId("clip-editor-caption-preview").textContent()) ?? "";
      assert.match(previewText, /Updated E2E hook caption\./);

      // Verify download link returns valid 720p watermarked MP4 bytes
      const downloadHref = await page
        .getByTestId("editor-download-clip-btn")
        .getAttribute("href");
      assert.ok(downloadHref, "Expected download href on editor download button");
      const dlRes = await page.request.get(`${server.baseUrl}${downloadHref}`, {
        headers: await getBearerHeaders(page)
      });
      assert.equal(dlRes.status(), 200);
      assert.equal(dlRes.headers()["content-type"], "video/mp4");
      assert.equal(dlRes.headers()["x-virality-resolution"], "720p");
      assert.equal(dlRes.headers()["x-virality-watermarked"], "true");
      const bytes = await dlRes.body();
      assert.equal(bytes.subarray(4, 8).toString("ascii"), "ftyp");
    } finally {
      await context.close();
      await server.close();
    }
  }

  // Flow 2: Paid Pro workspace renders 1080p clean (non-watermarked) exports
  {
    const server = await startE2eServer();
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await signupAndVerifyOwner(page, server.baseUrl, "render.pro@example.com");
      await upgradeToProViaApi(page, server.baseUrl);

      await analyzeDefaultVideo(page);
      await page.getByTestId("rendered-clips-section").waitFor({ state: "visible" });
      await page.waitForFunction(() => {
        const cards = Array.from(document.querySelectorAll('[data-testid^="clip-card-"]'));
        return cards.length > 0 && cards.every((c) => c.getAttribute("data-clip-status") === "ready");
      });

      const clipCardText =
        (await page.locator('[data-testid^="clip-card-"]').first().textContent()) ?? "";
      assert.match(clipCardText, /1080p · Clean/i);

      // Configure creates fixed-layout clips: Pro editor shows Fixed layout and unlocks appearance styling
      await page.locator('[data-testid^="edit-clip-btn-"]').first().click();
      await page.getByTestId("clip-editor-panel").waitFor({ state: "visible" });
      await page.getByTestId("clip-editor-preview").getByText("Fixed layout").waitFor({ state: "visible" });
      assert.equal(await page.getByRole("button", { name: "Pan right (+30%)" }).count(), 0);
      await page.getByLabel("Caption style").selectOption("high_contrast");
      await page.getByLabel("Accent color").fill("#ff9f1c");
      await page.getByTestId("save-clip-edits-btn").click();
      await page.getByTestId("clip-editor-saved-banner").waitFor({ state: "visible" });

      const dlHref = await page
        .locator('[data-testid^="download-clip-btn-"]')
        .first()
        .getAttribute("href");
      assert.ok(dlHref);
      const dlRes = await page.request.get(`${server.baseUrl}${dlHref}`, {
        headers: await getBearerHeaders(page)
      });
      assert.equal(dlRes.status(), 200);
      assert.equal(dlRes.headers()["x-virality-resolution"], "1080p");
      assert.equal(dlRes.headers()["x-virality-watermarked"], "false");

      // Legacy clips without clipLayout still unlock horizontal crop reframing in the Pro editor
      const headers = await getBearerHeaders(page);
      const legacyIngest = await page.request.post(`${server.baseUrl}/api/sources/youtube`, {
        headers,
        data: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }
      });
      assert.equal(legacyIngest.status(), 201);
      const { project: legacyProject } = (await legacyIngest.json()) as {
        project: { id: string };
      };
      const legacyAnalyze = await page.request.post(
        `${server.baseUrl}/api/projects/${legacyProject.id}/analyze`,
        { headers, data: {} }
      );
      assert.equal(legacyAnalyze.status(), 201);
      const legacyRender = await page.request.post(
        `${server.baseUrl}/api/projects/${legacyProject.id}/render`,
        { headers, data: { topN: 1 } }
      );
      assert.equal(legacyRender.status(), 202);
      await page.goto(`${server.baseUrl}/dashboard/projects/${legacyProject.id}`, {
        waitUntil: "networkidle"
      });
      await page.waitForFunction(() => {
        const cards = Array.from(document.querySelectorAll('[data-testid^="clip-card-"]'));
        return cards.length > 0 && cards.every((c) => c.getAttribute("data-clip-status") === "ready");
      });
      await page.locator('[data-testid^="edit-clip-btn-"]').first().click();
      await page.getByTestId("clip-editor-panel").waitFor({ state: "visible" });
      await page.getByRole("button", { name: "Pan right (+30%)" }).click();
      await page.getByTestId("save-clip-edits-btn").click();
      await page.getByTestId("clip-editor-saved-banner").waitFor({ state: "visible" });
      const legacyDlHref = await page
        .locator('[data-testid^="download-clip-btn-"]')
        .first()
        .getAttribute("href");
      assert.ok(legacyDlHref);
      const legacyDlRes = await page.request.get(`${server.baseUrl}${legacyDlHref}`, { headers });
      assert.equal(legacyDlRes.status(), 200);
      assert.equal(legacyDlRes.headers()["x-virality-crop-offset-x"], "30");
    } finally {
      await context.close();
      await server.close();
    }
  }
}
