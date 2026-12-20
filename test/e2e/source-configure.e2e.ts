import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import { MEDIA_UNAVAILABLE_MESSAGE } from "../../src/shared/media-availability.js";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import { getBearerHeaders, startE2eServer } from "./harness.js";

async function signupAndVerify(
  page: Page,
  baseUrl: string,
  emailAddress: string,
  pendingUrl?: string
): Promise<void> {
  if (pendingUrl) {
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.getByPlaceholder("Paste a YouTube link").first().fill(pendingUrl);
    await page.getByRole("button", { name: "Continue", exact: true }).first().click();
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
      await page.waitForURL((url) => url.pathname === "/dashboard");
      await page.getByRole("link", { name: "Add video & configure" }).click();
      await page.waitForURL("**/dashboard/configure");
      // Open collapsed More options drawer to inspect secondary defaults
      await page.getByTestId("configure-more-options").locator("summary").click();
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

      // Verify Clip Type section is rendered before Core settings inside More options
      const clipTypeBox = await page
        .getByTestId("configure-section-clip-type")
        .boundingBox();
      const coreBox = await page.getByTestId("configure-section-core").boundingBox();
      assert.ok(clipTypeBox && coreBox);
      assert.ok(clipTypeBox.y < coreBox.y, "Clip Type should sit above Core settings");

      // Verify skeuomorphic hardware chassis surfaces, :focus-visible ring, and zero overflow on desktop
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
          "configure-shorts-card"
        ];
        const missingChassis = requiredChassis.filter(
          (id) => !document.querySelector(`[data-testid="${id}"]`)?.classList.contains("skeuo-chassis")
        );
        return {
          hasSvRoot: Boolean(root),
          font,
          missingChassis,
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
      assert.ok(
        configureHardware.overflowX <= 0,
        `Expected no horizontal overflow on desktop /dashboard/configure, got ${configureHardware.overflowX}`
      );

      // Keyboard :focus-visible check on primary Generate CTA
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
      let startsFromCaptionPreview = 0;
      page.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/analyze")) {
          startsFromCaptionPreview += 1;
        }
      });
      const tiles = page.getByRole("group", { name: "Visual caption styles" });
      assert.equal(await tiles.getByRole("button").count(), 6);
      const previewFrame = page.getByTestId("configure-look-preview").locator("[data-caption-style]");
      assert.equal(await tiles.locator('[data-style="clean_minimal"]').getAttribute("aria-pressed"), "true");
      assert.equal(await previewFrame.getAttribute("data-caption-style"), "clean_minimal");
      assert.equal(await previewFrame.getAttribute("data-layout"), "single");

      // Seam banner is disabled in One cam mode.
      assert.equal(await page.getByTestId("framing-banner-toggle").isDisabled(), true);

      // Switch to Two cams (stacked): Cam 2 top / Cam 1 bottom & banner becomes available.
      await page.getByTestId("framing-layout-stacked-btn").click();
      assert.equal(await previewFrame.getAttribute("data-layout"), "stacked");
      await page.getByTestId("preview-slot-top").waitFor({ state: "visible" });
      await page.getByTestId("preview-slot-bottom").waitFor({ state: "visible" });
      await page.getByTestId("framing-box-cam2").waitFor({ state: "visible" });
      assert.equal(await page.getByTestId("framing-banner-toggle").isDisabled(), false);
      await page.getByTestId("framing-banner-toggle").check();
      await page.getByTestId("framing-banner-preview").waitFor({ state: "visible" });

      // Test caption on/off toggle inside the same unified setup surface.
      await page.getByTestId("framing-caption-toggle").uncheck();
      assert.equal(await page.getByTestId("framing-caption-preview").count(), 0);
      await page.getByTestId("framing-caption-toggle").check();
      await page.getByTestId("framing-caption-preview").waitFor({ state: "visible" });

      // 4 thumbnail seek buttons and 8 resize handles on Cam 1
      assert.equal(
        await page.getByRole("group", { name: "Source frame seek points" }).getByRole("button").count(),
        4
      );
      assert.equal(
        await page.getByTestId("framing-box-cam1").locator(".sv-framing-handle").count(),
        8
      );

      // Previewing caption styles must not start analysis (no duplicate <select> dropdown).
      assert.equal(await page.locator("#configure-caption-style").count(), 0);
      for (const style of ["bold_lime", "clean_minimal", "high_contrast", "boxed_word", "editorial_serif", "cyan_outline"]) {
        const tile = tiles.locator(`[data-style="${style}"]`);
        await tile.click();
        assert.equal(await tile.getAttribute("aria-pressed"), "true");
        assert.equal(await page.getByTestId("configure-look-preview")
          .locator("[data-caption-style]").getAttribute("data-caption-style"), style);
      }
      assert.equal(startsFromCaptionPreview, 0, "Previewing captions must not start clip analysis");

      // Quick-pick count buttons update display; locked 5 opens upgrade paywall.
      await page.getByTestId("configure-quick-count-2").click();
      assert.equal((await page.getByTestId("configure-clip-count-display").textContent())?.trim(), "2");
      await page.getByTestId("configure-quick-count-5").click();
      await page.getByTestId("contextual-paywall").waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      await page.getByTestId("contextual-paywall").waitFor({ state: "hidden" }).catch(async () => {
        await page.getByRole("button", { name: /Close|Not now|Maybe later/i }).first().click();
      });

      // Background video preset remains strictly separate inside More options.
      await page.getByLabel(/Background \/ Split-screen video/).check();
      await page.getByTestId("split-screen-preset-controls").waitFor({ state: "visible" });
      await page.getByLabel("Split-screen preset").selectOption("kinetic_abstract");
      await page.getByLabel("Split ratio").selectOption("60:40");

      // Save configuration without starting analysis. The framing template and caption style persist.
      const configurationSaved = page.waitForResponse((response) =>
        response.request().method() === "PUT" && new URL(response.url()).pathname.endsWith("/config"));
      await page
        .getByRole("button", { name: "Save configuration & continue" })
        .click();

      const savedConfig = await (await configurationSaved).json() as {
        config: { captionStyle: string; framingTemplate?: { layout: string }; bannerEnabled?: boolean };
      };
      assert.equal(savedConfig.config.captionStyle, "cyan_outline");
      assert.equal(savedConfig.config.framingTemplate?.layout, "stacked");
      assert.equal(savedConfig.config.bannerEnabled, true);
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
        `Expected no horizontal overflow on 375px mobile /dashboard/configure, got ${mobileOverflowX}`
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

      await page.waitForURL("**/dashboard/configure");
      await page.getByTestId("configure-pending-source").waitFor({ state: "visible" });
      await page.getByTestId("configure-more-options").locator("summary").click();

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

      // Verify OutOfMinutesModal skeuomorphic hardware frame, corner screws, focus ring, and 375px mobile overflow
      await page.getByRole("button", { name: "Change source" }).click();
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

      await page.goto(server.baseUrl, { waitUntil: "networkidle" });
      const hero = page.getByTestId("hero-section");
      const [picker] = await Promise.all([
        page.waitForEvent("filechooser"),
        hero.getByRole("button", { name: "Upload a video" }).click()
      ]);
      await picker.setFiles({
        name: "homepage-interview.mp4",
        mimeType: "video/mp4",
        buffer: Buffer.from("STUB_MP4_HEADER_BYTES")
      });
      await page.waitForURL("**/dashboard/configure?source=upload");
      await page.getByTestId("homepage-file-handoff").getByText("Selected: homepage-interview.mp4").waitFor();
      assert.equal(await page.getByTestId("loaded-source-card").count(), 0, "Choosing on Home does not upload before confirmation");
      await page.getByRole("button", { name: "Upload selected video" }).click();
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="loaded-source-card"]');
        return Boolean(el?.textContent?.includes("homepage-interview"));
      });

    } finally {
      await context.close();
      await server.close();
    }
  }

  // Production-like unavailability must be visible without starting a demo job.
  {
    const server = await startE2eServer({ mediaGenerationAvailable: false });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }
    });
    try {
      const page = await context.newPage();
      await page.goto(server.baseUrl);
      const hero = page.getByTestId("hero-section");
      await hero.getByRole("button", { name: "Continue", exact: true }).waitFor();
      assert.equal(await hero.getByText(MEDIA_UNAVAILABLE_MESSAGE, { exact: true }).count(), 0);
      await hero.getByRole("link", { name: "Explore sample clips" }).click();
      await page.waitForURL("**/#multiply-clips");

      const file = { name: "clip.mp4", mimeType: "video/mp4", buffer: Buffer.from("local preview file") };
      await hero.locator('input[type="file"]').setInputFiles(file);
      await page.waitForURL("**/signup?mode=upload");
      await page.getByTestId("manual-upload-intent").waitFor();

      const link = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
      await signupAndVerify(page, server.baseUrl, "no-media.e2e@example.com", link);
      await page.waitForURL("**/dashboard/configure");
      await page.getByLabel("YouTube source URL").waitFor();
      assert.equal(await page.getByLabel("YouTube source URL").inputValue(), link);
      await page.goto(`${server.baseUrl}/dashboard`);

      const [initial] = await server.pgCtx.sql`SELECT count(*)::int AS ledger FROM minute_ledger`;
      assert.ok(initial, "Expected a processing-minute baseline");
      const intake = page.getByTestId("dashboard-intake-panel");
      await intake.getByText(MEDIA_UNAVAILABLE_MESSAGE, { exact: true }).waitFor();
      assert.equal(await intake.getByRole("button", { name: "Continue", exact: true }).isEnabled(), false);

      await page.goto(server.baseUrl);
      const newLink = "https://www.youtube.com/watch?v=good_vid_003";
      const directEntry = page.getByTestId("hero-section");
      await directEntry.getByLabel("Paste a YouTube link").fill(newLink);
      await directEntry.getByRole("button", { name: "Continue", exact: true }).click();
      await page.waitForURL("**/dashboard/configure");
      assert.equal(await page.getByLabel("YouTube source URL").inputValue(), newLink);

      await page.goto(server.baseUrl);
      const signedInHero = page.getByTestId("hero-section");
      await signedInHero.getByRole("button", { name: "Upload a video" }).waitFor({ state: "visible" });
      await signedInHero.getByRole("button", { name: "Upload a video" }).focus();
      await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>(".sv-hero-upload")?.disabled);
      await signedInHero.locator('input[type="file"]').setInputFiles(file);
      await page.waitForURL("**/dashboard/configure?source=upload");
      const handoff = page.getByTestId("homepage-file-handoff");
      await handoff.getByText("Selected: clip.mp4").waitFor();
      await page.getByText(MEDIA_UNAVAILABLE_MESSAGE, { exact: true }).waitFor();
      assert.equal(await handoff.getByRole("button", { name: "Upload selected video" }).isEnabled(), false);
      assert.equal(await page.getByRole("button", { name: "Load YouTube video" }).isEnabled(), false);
      assert.equal(await page.getByLabel("Upload video file").isEnabled(), false);
      assert.equal(await page.getByTestId("generate-clips-btn").isEnabled(), false);
      const response = await page.request.post(`${server.baseUrl}/api/sources/youtube`, {
        headers: await getBearerHeaders(page),
        data: { url: "https://www.youtube.com/watch?v=good_vid_003" }
      });
      assert.equal(response.status(), 503);
      const [state] = await server.pgCtx.sql`
        SELECT (SELECT count(*)::int FROM projects) AS projects,
               (SELECT count(*)::int FROM analysis_jobs) AS jobs,
               (SELECT count(*)::int FROM minute_ledger) AS ledger
      `;
      assert.deepEqual({ ...state }, { projects: 0, jobs: 0, ledger: initial.ledger });
    } finally {
      await context.close();
      await server.close();
    }
  }
}
