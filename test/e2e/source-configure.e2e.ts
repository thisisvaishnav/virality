import { readFile } from "node:fs/promises";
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
    await page.getByRole("button", { name: "Create my clips" }).first().click();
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

      // Verify skeuomorphic hardware chassis surfaces, :focus-visible ring, and zero overflow on desktop & 375px mobile
      const configureHardware = await page.evaluate(() => {
        const root = document.querySelector(".sv-root");
        const font = root ? getComputedStyle(root).fontFamily : "";
        const requiredChassis = [
          "source-ingestion-panel",
          "configure-cost-summary",
          "configure-section-clip-type",
          "configure-section-core",
          "configure-section-enhancements",
          "configure-section-look",
          "configure-look-preview"
        ];
        const missingChassis = requiredChassis.filter(
          (id) => !document.querySelector(`[data-testid="${id}"]`)?.classList.contains("skeuo-chassis")
        );
        return {
          hasSvRoot: Boolean(root),
          font,
          missingChassis,
          wellCount: document.querySelectorAll(".sv-root .skeuo-well").length,
          overflowX: document.documentElement.scrollWidth - window.innerWidth
        };
      });
      assert.equal(configureHardware.hasSvRoot, true);
      assert.match(configureHardware.font, /Geist|Space Grotesk/i);
      assert.deepEqual(
        configureHardware.missingChassis,
        [],
        `Expected skeuo-chassis on Configure panels, missing: ${configureHardware.missingChassis.join(", ")}`
      );
      assert.ok(configureHardware.wellCount >= 3, "Expected recessed .skeuo-well controls on Configure");
      assert.ok(
        configureHardware.overflowX <= 0,
        `Expected no horizontal overflow on desktop /app/configure, got ${configureHardware.overflowX}`
      );

      // Keyboard :focus-visible check on primary Generate CTA and Clip Type select
      await page.locator("#configure-clip-type").focus();
      await page.keyboard.press("Tab");
      await page.getByTestId("generate-clips-btn").focus();
      const generateFocus = await page.getByTestId("generate-clips-btn").evaluate((el) => ({
        matchesFocusVisible: el.matches(":focus-visible"),
        boxShadow: window.getComputedStyle(el).boxShadow
      }));
      assert.equal(generateFocus.matchesFocusVisible, true);
      assert.notEqual(generateFocus.boxShadow, "none", "Expected :focus-visible box-shadow on Generate clips button");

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
        buffer: await readFile("src/client/assets/look-preview/podcast-studio.mp4")
      });

      const loadedCard = page.getByTestId("loaded-source-card");
      await loadedCard.waitFor({ state: "visible" });
      const loadedText = (await loadedCard.textContent()) ?? "";
      assert.match(loadedText, /Uploaded file/);
      assert.match(loadedText, /client-interview/);
      assert.match(loadedText, /7:00/);

      const uploadPreview = page.getByTestId("configure-look-preview");
      await uploadPreview.getByText(/Your upload/).waitFor({ state: "visible" });
      await page.waitForFunction(() => {
        const video = document.querySelector<HTMLVideoElement>('[data-testid="look-preview-footage"]');
        return Boolean(video?.currentSrc.startsWith("blob:") && video.videoWidth > 0);
      });
      await uploadPreview.getByRole("button", { name: "Play uploaded video" }).click();
      await uploadPreview.getByRole("button", { name: "Pause uploaded video" }).waitFor();
      await uploadPreview.getByRole("button", { name: "Show sample video", exact: true }).click();
      await uploadPreview.getByText(/Sample footage/).waitFor({ state: "visible" });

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

      await page.getByText("Advanced enhancements", { exact: true }).click();
      await page.getByLabel(/AI Music/).check();
      let startsFromCaptionPreview = 0;
      page.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/analyze")) {
          startsFromCaptionPreview += 1;
        }
      });
      const tiles = page.getByRole("group", { name: "Visual caption previews" });
      assert.equal(await tiles.getByRole("button").count(), 6);
      const previewFrame = page.getByTestId("configure-look-preview").locator("[data-caption-style]");
      assert.equal(await tiles.locator('[data-style="clean_minimal"]').getAttribute("aria-pressed"), "true");
      assert.equal(await previewFrame.getAttribute("data-caption-style"), "clean_minimal");
      const footage = previewFrame.getByTestId("look-preview-footage");
      await footage.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => {
        const video = document.querySelector<HTMLVideoElement>('[data-testid="look-preview-footage"]');
        return Boolean(video && video.videoWidth > 0 && !video.paused && video.currentTime > 0);
      });
      assert.doesNotMatch((await previewFrame.textContent()) ?? "", /Default Workspace|Subject tracked|HOOK:|Speaker frame/i);
      assert.match((await previewFrame.locator(".sv-look-caption").textContent()) ?? "", /30s moment/);
      const play = page.getByRole("button", { name: "Play sample video" });
      const pause = page.getByRole("button", { name: "Pause sample video" });
      await pause.click();
      await play.waitFor({ state: "visible" });
      await play.click();
      await pause.waitFor({ state: "visible" });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await play.waitFor({ state: "visible" });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      for (const style of ["bold_lime", "clean_minimal", "high_contrast", "boxed_word", "editorial_serif", "cyan_outline"]) {
        const tile = tiles.locator(`[data-style="${style}"]`);
        await tile.click();
        assert.equal(await tile.getAttribute("aria-pressed"), "true");
        assert.equal(await page.getByTestId("configure-look-preview")
          .locator("[data-caption-style]").getAttribute("data-caption-style"), style);
      }
      assert.equal(startsFromCaptionPreview, 0, "Previewing captions must not start clip analysis");
      assert.equal(await page.getByLabel("Caption style", { exact: true }).inputValue(), "cyan_outline");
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

      // Save configuration without starting analysis. The selected preset stays on the project.
      const configurationSaved = page.waitForResponse((response) =>
        response.request().method() === "PUT" && new URL(response.url()).pathname.endsWith("/config"));
      await page.getByText("Presets and save settings", { exact: true }).click();
      await page
        .getByRole("button", { name: "Save configuration & continue" })
        .click();

      const savedConfig = await (await configurationSaved).json() as { config: { captionStyle: string } };
      assert.equal(savedConfig.config.captionStyle, "cyan_outline");
      const savedBanner = page.getByTestId("configure-saved-banner");
      await savedBanner.waitFor({ state: "visible" });
      const savedText = (await savedBanner.textContent()) ?? "";
      assert.match(savedText, /Topic Clips/);
      assert.match(savedText, /20s–60s/);
      assert.match(savedText, /3 min/);

      // 375px mobile viewport check with LookPreview + split-screen controls active
      await page.setViewportSize({ width: 375, height: 812 });
      const mobileOverflowX = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      assert.ok(
        mobileOverflowX <= 0,
        `Expected no horizontal overflow on 375px mobile /app/configure, got ${mobileOverflowX}`
      );
      await page.setViewportSize({ width: 1280, height: 720 });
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

      await page.getByText("Presets and save settings", { exact: true }).click();
      await page
        .getByRole("button", { name: "Save configuration & continue" })
        .click();

      const savedBanner = page.getByTestId("configure-saved-banner");
      await savedBanner.waitFor({ state: "visible" });
      assert.match(
        (await savedBanner.textContent()) ?? "",
        /Creator Podcast Ep\. 42/
      );

      // Verify OutOfMinutesModal skeuomorphic hardware frame, corner screws, focus ring, and 375px mobile overflow
      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=long_vid_001");
      await page.getByRole("button", { name: "Load YouTube video" }).click();
      await page.getByTestId("open-oom-modal-btn").click();
      const oomModal = page.getByTestId("out-of-minutes-modal");
      await oomModal.waitFor({ state: "visible" });

      const oomHardware = await oomModal.evaluate((el) => ({
        hasChassis: Boolean(el.querySelector(".skeuo-chassis")),
        screwCount: el.querySelectorAll(".skeuo-screw").length,
        hasSegmentedTabs: Boolean(el.querySelector('[role="tablist"]'))
      }));
      assert.equal(oomHardware.hasChassis, true, "Expected skeuo-chassis on OutOfMinutesModal");
      assert.equal(oomHardware.screwCount, 4, "Expected 4 corner screws on OutOfMinutesModal");
      assert.equal(oomHardware.hasSegmentedTabs, true, "Expected SegmentedTabs in OutOfMinutesModal");

      await page.setViewportSize({ width: 375, height: 812 });
      const oomMobileOverflowX = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      assert.ok(
        oomMobileOverflowX <= 0,
        `Expected no horizontal overflow in OutOfMinutesModal at 375px, got ${oomMobileOverflowX}`
      );
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.getByTestId("oom-trim-btn").click();
      await oomModal.waitFor({ state: "hidden" });
    } finally {
      await context.close();
      await server.close();
    }
  }
}
