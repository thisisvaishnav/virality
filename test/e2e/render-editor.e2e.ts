import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type {
  RenderClipInput,
  RenderClipOutput,
  RenderPort,
  SentEmail
} from "../../src/server/adapters/ports.js";
import { StubRenderAdapter } from "../../src/server/adapters/stubs.js";
import { startE2eServer } from "./harness.js";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function signupAndVerify(
  page: Page,
  baseUrl: string,
  emailAddress: string
): Promise<void> {
  await page.goto(`${baseUrl}/signup`, { waitUntil: "networkidle" });
  await page.getByLabel("Work email").fill(emailAddress);
  await page.getByLabel("Password").fill("super-secure-password");
  await page
    .getByRole("button", { name: "Create account & send verification" })
    .click();

  await page.getByTestId("verification-pending").waitFor({ state: "visible" });

  const outboxRes = await page.request.get(
    `${baseUrl}/api/dev/outbox?to=${encodeURIComponent(emailAddress)}`
  );
  const outboxJson = (await outboxRes.json()) as { emails: SentEmail[] };
  const email = outboxJson.emails[0];
  assert.equal(email?.kind, "verification");
  if (email?.kind !== "verification") {
    throw new Error("Expected verification email");
  }

  await page.goto(`${baseUrl}${email.verifyUrl}`, { waitUntil: "networkidle" });
  await page.waitForURL((url) => url.pathname === "/app");
}

async function analyzeDefaultVideo(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Add video & configure" }).click();
  await page.waitForURL("**/app/configure");

  await page
    .getByLabel("YouTube source URL")
    .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await page.getByRole("button", { name: "Load YouTube video" }).click();
  await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });

  await page.getByTestId("generate-clips-btn").click();
  await page.waitForURL("**/app/projects/**");
  await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });
}

export async function runRenderEditorE2e(browser: Browser): Promise<void> {
  // Flow 1: Progressive rendering, partial failure + manual retry, lightweight editor, 720p watermarked trial export
  {
    const baseRender = new StubRenderAdapter();
    const slowGate = createDeferred<void>();
    let gatedTitle = "";
    let failingTitle = "";
    let shouldFailPersistent = true;

    const controlledRender: RenderPort = {
      async renderClip(input: RenderClipInput): Promise<RenderClipOutput> {
        if (gatedTitle && input.title === gatedTitle) {
          await slowGate.promise;
        }
        if (failingTitle && input.title === failingTitle && shouldFailPersistent) {
          return { ok: false, reason: "Simulated persistent render error." };
        }
        return baseRender.renderClip(input);
      }
    };

    const server = await startE2eServer({ render: controlledRender });
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await signupAndVerify(page, server.baseUrl, "render.trial@example.com");
      await analyzeDefaultVideo(page);

      // Read titles of moments #2 and #3 so we can gate #2 and fail #3 deterministically
      const moment2Text =
        (await page.getByTestId("moment-card-2").locator("strong").first().textContent()) ?? "";
      const moment3Text =
        (await page.getByTestId("moment-card-3").locator("strong").first().textContent()) ?? "";
      gatedTitle = moment2Text.trim();
      failingTitle = moment3Text.trim();

      // Trigger progressive rendering of top 3 moments
      await page.getByLabel("Top N:").fill("3");
      await page.getByTestId("generate-top-n-btn").click();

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
      const dlRes = await page.request.get(`${server.baseUrl}${downloadHref}`);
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
      await signupAndVerify(page, server.baseUrl, "render.pro@example.com");
      server.instance.services.db
        .prepare(`UPDATE users SET plan = 'pro' WHERE email = ?`)
        .run("render.pro@example.com");
      await page.reload({ waitUntil: "networkidle" });

      await analyzeDefaultVideo(page);
      await page.getByLabel("Top N:").fill("1");
      await page.getByTestId("generate-top-n-btn").click();

      await page.getByTestId("rendered-clips-section").waitFor({ state: "visible" });
      await page.waitForFunction(() => {
        const summary = document.querySelector('[data-testid="render-progress-summary"]');
        return summary?.textContent?.includes("1 of 1 ready") ?? false;
      });

      const clipCardText =
        (await page.locator('[data-testid^="clip-card-"]').first().textContent()) ?? "";
      assert.match(clipCardText, /1080p · Clean/i);

      // Paid Pro editor unlocks crop reframing & custom appearance styling
      await page.locator('[data-testid^="edit-clip-btn-"]').first().click();
      await page.getByTestId("clip-editor-panel").waitFor({ state: "visible" });
      await page.getByRole("button", { name: "Pan right (+30%)" }).click();
      await page.getByLabel("Caption style").selectOption("high_contrast");
      await page.getByLabel("Accent color").fill("#ff9f1c");
      await page.getByTestId("save-clip-edits-btn").click();
      await page.getByTestId("clip-editor-saved-banner").waitFor({ state: "visible" });

      const dlHref = await page
        .locator('[data-testid^="download-clip-btn-"]')
        .first()
        .getAttribute("href");
      assert.ok(dlHref);
      const dlRes = await page.request.get(`${server.baseUrl}${dlHref}`);
      assert.equal(dlRes.status(), 200);
      assert.equal(dlRes.headers()["x-virality-resolution"], "1080p");
      assert.equal(dlRes.headers()["x-virality-watermarked"], "false");
      assert.equal(dlRes.headers()["x-virality-crop-offset-x"], "30");
    } finally {
      await context.close();
      await server.close();
    }
  }
}
