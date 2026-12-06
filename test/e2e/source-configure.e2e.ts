import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import { startE2eServer } from "./harness.js";

async function signupAndVerify(
  page: Page,
  baseUrl: string,
  emailAddress: string,
  pendingUrl?: string
): Promise<void> {
  if (pendingUrl) {
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.getByPlaceholder("Paste a YouTube link").first().fill(pendingUrl);
    await page.getByRole("button", { name: "Find clips in my video" }).first().click();
    await page.waitForURL("**/signup**");
  } else {
    await page.goto(`${baseUrl}/signup`, { waitUntil: "networkidle" });
  }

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
}

export async function runSourceConfigureE2e(browser: Browser): Promise<void> {
  // Flow 1: YouTube private/deleted/region-restricted failure -> manual upload fallback -> prefilled Configure + live preview + save
  {
    const server = await startE2eServer();
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await signupAndVerify(page, server.baseUrl, "source.e2e@example.com");
      await page.waitForURL((url) => url.pathname === "/app");
      await page.getByRole("link", { name: "Add video & configure" }).click();
      await page.waitForURL("**/app/configure");
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="cost-remaining-balance"]');
        return Boolean(el?.textContent && !el.textContent.includes("Loading"));
      });

      // Verify prefilled defaults, remaining balance, and reset date
      assert.equal(await page.getByLabel("1. Clip type").inputValue(), "viral_clips");
      assert.equal(await page.getByLabel("Clip duration").inputValue(), "auto");
      assert.match(
        (await page.getByTestId("resolved-duration-readout").textContent()) ?? "",
        /20s–60s/
      );
      assert.match(
        (await page.getByTestId("cost-remaining-balance").textContent()) ?? "",
        /10 min remaining/
      );
      assert.match(
        (await page.getByTestId("cost-reset-date").textContent()) ?? "",
        /[A-Z][a-z]{2}\s+\d{1,2},\s+\d{4}/
      );

      // Verify Clip Type section is rendered before Core settings
      const clipTypeBox = await page
        .getByTestId("configure-section-clip-type")
        .boundingBox();
      const coreBox = await page.getByTestId("configure-section-core").boundingBox();
      assert.ok(clipTypeBox && coreBox);
      assert.ok(clipTypeBox.y < coreBox.y, "Clip Type should sit above Core settings");

      // Verify restricted YouTube errors show specific reasons and manual upload fallback
      const restrictedUrls = [
        {
          url: "https://www.youtube.com/watch?v=private_vid",
          pattern: /PRIVATE_VIDEO.*private/is
        },
        {
          url: "https://www.youtube.com/watch?v=deleted_vid",
          pattern: /DELETED_VIDEO.*deleted/is
        },
        {
          url: "https://www.youtube.com/watch?v=region_vid1",
          pattern: /REGION_RESTRICTED.*region-restricted/is
        }
      ];

      for (const item of restrictedUrls) {
        await page.getByLabel("YouTube source URL").fill(item.url);
        await page.getByRole("button", { name: "Load YouTube video" }).click();
        const errBanner = page.getByTestId("youtube-error-banner");
        await errBanner.waitFor({ state: "visible" });
        const errText = (await errBanner.textContent()) ?? "";
        assert.match(errText, item.pattern);
        await errBanner
          .getByRole("button", { name: "Upload video file instead" })
          .waitFor({ state: "visible" });
      }

      // Fallback to manual file upload
      await page.getByLabel("Upload video file").setInputFiles({
        name: "client-interview.mp4",
        mimeType: "video/mp4",
        buffer: Buffer.from("STUB_MP4_HEADER_BYTES")
      });

      const loadedCard = page.getByTestId("loaded-source-card");
      await loadedCard.waitFor({ state: "visible" });
      const loadedText = (await loadedCard.textContent()) ?? "";
      assert.match(loadedText, /Uploaded file/);
      assert.match(loadedText, /client-interview/);
      assert.match(loadedText, /7:00/);

      // Default timeframe (0..420s) costs 7 processing minutes
      assert.match(
        (await page.getByTestId("cost-estimated-minutes").textContent()) ?? "",
        /7 processing min/
      );

      // Override Clip Type, trim timeframe to 180s (3 min), toggle AI Music, and opt into split-screen
      await page.getByLabel("1. Clip type").selectOption("topic_clips");
      await page.getByLabel("Start (sec)").fill("60");
      await page.getByLabel("End (sec)").fill("240");

      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="cost-estimated-minutes"]');
        return el?.textContent?.includes("3 processing min") ?? false;
      });

      await page.getByLabel(/AI Music/).check();
      await page.getByLabel("Caption style").selectOption("boxed_word");
      await page.getByLabel(/Background \/ Split-screen video/).check();
      await page.getByTestId("split-screen-preset-controls").waitFor({ state: "visible" });
      await page.getByLabel("Split-screen preset").selectOption("kinetic_abstract");
      await page.getByLabel("Split ratio").selectOption("60:40");

      // Verify live visual preview reflects updates
      const preview = page.getByTestId("configure-look-preview");
      const previewText = (await preview.textContent()) ?? "";
      assert.match(previewText, /AI Music: On/);
      assert.match(previewText, /Split \(60:40\) · Kinetic Abstract Loop/);
      await page.getByTestId("look-split-pane").waitFor({ state: "visible" });

      // Save configuration
      await page
        .getByRole("button", { name: "Save configuration & continue" })
        .click();

      const savedBanner = page.getByTestId("configure-saved-banner");
      await savedBanner.waitFor({ state: "visible" });
      const savedText = (await savedBanner.textContent()) ?? "";
      assert.match(savedText, /Topic Clips/);
      assert.match(savedText, /20s–60s/);
      assert.match(savedText, /3 min/);
    } finally {
      await context.close();
      await server.close();
    }
  }

  // Flow 2: Pending YouTube source preserved across signup -> verify -> auto-inspected on Configure -> saved
  {
    const server = await startE2eServer();
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await signupAndVerify(
        page,
        server.baseUrl,
        "pending.yt.e2e@example.com",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
      );

      await page.waitForURL("**/app/configure");
      await page.getByTestId("configure-pending-source").waitFor({ state: "visible" });

      // Non-mutating inspect displays video title and 8-minute cost immediately
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="cost-estimated-minutes"]');
        return el?.textContent?.includes("8 processing min") ?? false;
      });

      await page
        .getByRole("button", { name: "Save configuration & continue" })
        .click();

      const savedBanner = page.getByTestId("configure-saved-banner");
      await savedBanner.waitFor({ state: "visible" });
      assert.match(
        (await savedBanner.textContent()) ?? "",
        /Creator Podcast Ep\. 42/
      );
    } finally {
      await context.close();
      await server.close();
    }
  }
}
