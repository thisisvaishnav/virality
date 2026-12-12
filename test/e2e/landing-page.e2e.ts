import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import {
  StubRenderAdapter,
  StubTranscriptionScoringAdapter
} from "../../src/server/adapters/stubs.js";
import { signupAndVerifyOwner, startE2eServer } from "./harness.js";

function assertNoBannedMarketingCopy(text: string, contextLabel: string): void {
  assert.equal(
    /go viral/i.test(text),
    false,
    `${contextLabel} must not contain "go viral"`
  );
  assert.equal(
    /in 2 minutes/i.test(text),
    false,
    `${contextLabel} must not contain unmeasured "in 2 minutes" claims`
  );
  assert.equal(
    /most popular/i.test(text),
    false,
    `${contextLabel} must not contain "Most Popular"`
  );
  assert.equal(
    /tiktok/i.test(text),
    false,
    `${contextLabel} must not show TikTok as available`
  );
  assert.equal(
    /snapchat/i.test(text),
    false,
    `${contextLabel} must not show Snapchat as available`
  );
  assert.equal(
    /dropbox/i.test(text),
    false,
    `${contextLabel} must not show Dropbox as available`
  );
}

async function assertSignedInPublicHeader(page: Page): Promise<void> {
  const header = page.locator("header");
  assert.equal(
    await header.getByRole("link", { name: /Go to app/i }).getAttribute("href"),
    "/dashboard"
  );
  assert.equal(await header.getByRole("link", { name: "Sign in" }).count(), 0);
  assert.equal(await header.getByRole("link", { name: /Generate video/i }).count(), 0);
  assert.equal(await header.getByTestId("public-identity-trigger").count(), 1);
}

export async function runLandingPageE2e(browser: Browser): Promise<void> {
  // 1. Skeuomorphic Landing Page structure, metadata-only YouTube entry, handoff into signup & verification, and secondary marketing routes
  {
    let analyzeCalls = 0;
    let renderCalls = 0;
    const baseTranscription = new StubTranscriptionScoringAdapter();
    const baseRender = new StubRenderAdapter();

    const server = await startE2eServer({
      transcriptionScoring: {
        analyze: async (input) => {
          analyzeCalls += 1;
          return baseTranscription.analyze(input);
        }
      },
      render: {
        renderClip: async (input) => {
          renderCalls += 1;
          return baseRender.renderClip(input);
        }
      }
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();

    try {
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });

      assert.match(await page.title(), /^Virality/);
      const missing = await page.goto(server.baseUrl + "/no-such-page", { waitUntil: "domcontentloaded" });
      assert.equal(missing?.status(), 404);
      await page.getByRole("heading", { name: "Page not found" }).waitFor();
      await page.waitForFunction(() => document.title === "Page not found | Virality");
      assert.equal((await page.request.get(server.baseUrl + "/assets/no-such-file.js")).status(), 404);

      await page.goto(server.baseUrl + "/pricing", { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.title === "Pricing | Virality");
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });
      const rootText = (await page.locator(".sv-root").textContent()) ?? "";
      assert.match(rootText, /One long video\. Endless short-form content\./);
      assert.match(
        rootText,
        /Find the best moments, add captions, and create scroll-stopping shorts without hours of editing\./
      );
      const studio = page.getByRole("region", { name: "Turn a long video into a short clip." });
      const steps = studio.getByRole("listitem");
      assert.deepEqual(await steps.getByRole("heading", { level: 3 }).allTextContents(), [
        "Find a moment",
        "Crop and caption",
        "Export your clip"
      ]);
      assert.match(await steps.nth(2).innerText(), /Download an MP4 for YouTube Shorts or Instagram Reels/);
      assert.equal(await studio.getByRole("button").count(), 0, "Workflow illustrations are not controls");

      const stepPositions = () => steps.evaluateAll((items) =>
        items.map((item) => {
          const box = item.getBoundingClientRect();
          return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
        })
      );
      const [first, second, third] = await stepPositions();
      assert.ok(first && second && third, "Expected three desktop steps");
      assert.ok(first.right < second.left && second.right < third.left);

      await page.setViewportSize({ width: 390, height: 844 });
      const [mobileFirst, mobileSecond, mobileThird] = await stepPositions();
      assert.ok(mobileFirst && mobileSecond && mobileThird, "Expected three mobile steps");
      assert.ok(mobileFirst.bottom < mobileSecond.top && mobileSecond.bottom < mobileThird.top);
      assert.ok([mobileFirst, mobileSecond, mobileThird].every((box) => box.left >= 0 && box.right <= 390));
      const outputs = page.getByRole("region", { name: "What you get" });
      assert.equal(await outputs.evaluate((section) => section.previousElementSibling?.id), "features");
      assert.deepEqual(await outputs.getByRole("heading", { level: 3 }).allTextContents(), [
        "Suggested moments",
        "Editable captions",
        "Vertical MP4"
      ]);
      assert.equal(await outputs.getByRole("listitem").count(), 3);
      const outputLayout = await outputs.getByRole("list").evaluate((list) => {
        const { left, right } = list.getBoundingClientRect();
        return { left, right, viewport: window.innerWidth };
      });
      assert.ok(outputLayout.left >= 0 && outputLayout.right <= outputLayout.viewport);

      const gallery = page.getByRole("region", { name: "Podcast covers" });
      await gallery.scrollIntoViewIfNeeded();
      const covers = gallery.getByRole("link", { name: /Watch the original on YouTube/ });
      assert.equal(await covers.count(), 6);
      const verifyCovers = () => covers.evaluateAll(async (links) => Promise.all(links.map(async (link) => {
        const img = link.querySelector("img");
        await img?.decode();
        const { left, right } = link.getBoundingClientRect();
        return {
          href: link.getAttribute("href"),
          target: link.getAttribute("target"),
          portrait: img?.naturalWidth === 360 && img.naturalHeight === 640,
          fits: left >= 0 && right <= window.innerWidth
        };
      })));
      for (const cover of await verifyCovers()) {
        assert.match(cover.href ?? "", /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/);
        assert.equal(cover.target, "_blank");
        assert.ok(cover.portrait && cover.fits);
      }
      assert.equal(await gallery.locator("iframe, video").count(), 0);
      assert.match(await gallery.innerText(), /Not endorsements or Virality exports/);

      await page.setViewportSize({ width: 1280, height: 900 });

      assert.match(rootText, /One long video\. Four ready-to-post clips\./);
      assert.match(rootText, /YouTube Shorts/);
      assert.match(rootText, /Instagram Reels/);
      assert.match(rootText, /From YouTube link to ready clip\./);
      assert.match(rootText, /Questions, answered\./);
      assert.match(rootText, /Turn your next upload into ready-to-post shorts\./);
      assertNoBannedMarketingCopy(rootText, "LandingPage");

      // Header & footer navigation routes
      const header = page.locator("header");
      assert.equal(await header.getByRole("link", { name: "Pricing" }).getAttribute("href"), "/pricing");
      assert.equal(await header.getByRole("link", { name: "Sign in" }).getAttribute("href"), "/login");
      assert.equal(await header.getByRole("link", { name: /Generate video/i }).getAttribute("href"), "/signup");
      assert.equal(await header.getByRole("link", { name: "FAQ" }).getAttribute("href"), "#faq");

      const footer = page.locator("footer");
      assert.equal(await footer.getByRole("link", { name: "Pricing" }).getAttribute("href"), "/pricing");
      assert.equal(await footer.getByRole("link", { name: "FAQ" }).getAttribute("href"), "/faq");
      assert.equal(await footer.getByRole("link", { name: "Privacy" }).getAttribute("href"), "/privacy");
      assert.equal(await footer.getByRole("link", { name: "Sign in" }).getAttribute("href"), "/login");

      // Hero studio preview monitor & local surfer image loaded
      const studioPreview = page.getByTestId("hero-studio-preview");
      await studioPreview.waitFor({ state: "visible" });
      assert.match((await studioPreview.textContent()) ?? "", /CLIP PREVIEW/);
      const heroImgLoaded = await studioPreview
        .locator("img")
        .first()
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
      assert.equal(heroImgLoaded, true, "Hero studio preview image must load cleanly");

      assert.equal(await page.getByTestId("mobile-cover-wall").isVisible(), false);

      // Clip preview monitor is scaled down (~520px vs ~693px) with a wider gap from hero copy
      const heroLayout = await page.evaluate(() => {
        const copy = document.querySelector(".sv-hero-copy")?.getBoundingClientRect();
        const monitor = document.querySelector(".sv-hero-monitor")?.getBoundingClientRect();
        const container = document.querySelector(".sv-hero-inner")?.getBoundingClientRect();
        if (!copy || !monitor || !container) {
          return null;
        }
        return {
          monitorWidth: monitor.width,
          monitorRight: monitor.right,
          containerRight: container.right,
          horizontalGap: monitor.left - copy.right
        };
      });
      assert.ok(heroLayout, "Expected hero copy, monitor, and container elements");
      assert.ok(
        heroLayout.monitorWidth >= 500 && heroLayout.monitorWidth <= 540,
        `Expected hero clip preview width in 500..540px, got ${heroLayout.monitorWidth}px`
      );
      assert.ok(
        heroLayout.horizontalGap >= 96,
        `Expected wider horizontal gap (>= 96px) between hero copy and clip preview, got ${heroLayout.horizontalGap}px`
      );
      assert.ok(
        heroLayout.monitorRight <= heroLayout.containerRight + 1,
        `Expected clip preview to stay inside hero container (${heroLayout.monitorRight} <= ${heroLayout.containerRight})`
      );

      // InteractiveDemoSlot is removed from /
      assert.equal(await page.getByTestId("interactive-demo-slot").count(), 0);

      // 3-item FAQ accordion on landing page (first open by default)
      const faqItems = page.locator("[data-testid='landing-faq-item']");
      assert.equal(await faqItems.count(), 3);
      assert.equal(await faqItems.nth(0).getAttribute("open"), "");

      // Manual upload link in Hero
      const heroSection = page.getByTestId("hero-section");
      const manualUploadLink = heroSection.getByRole("link", { name: /upload a video file manually/i });
      await manualUploadLink.waitFor({ state: "visible" });
      assert.equal(await manualUploadLink.getAttribute("href"), "/signup?mode=upload");

      // Test unavailable YouTube video error + manual upload fallback in Hero
      await heroSection.getByPlaceholder("Paste a YouTube link...").fill(
        "https://www.youtube.com/watch?v=private_vid"
      );
      await heroSection.getByRole("button", { name: "Create my clips" }).click();
      const heroError = heroSection.getByRole("alert");
      await heroError.waitFor({ state: "visible" });
      assert.match((await heroError.textContent()) ?? "", /private/i);

      // Test valid YouTube link: metadata-only preview appears without triggering transcription/scoring
      const targetUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
      await heroSection.getByPlaceholder("Paste a YouTube link...").fill(targetUrl);

      const previewCard = heroSection.getByTestId("metadata-preview-card");
      await previewCard.waitFor({ state: "visible" });
      const previewText = (await previewCard.textContent()) ?? "";
      assert.match(
        previewText,
        /Creator Podcast Ep\. 42: Retention Hooks & Short-Form Storytelling/
      );
      assert.match(previewText, /8:00/);
      assert.match(previewText, /8\s*processing\s*min/i);
      assert.ok((await previewCard.locator("img").getAttribute("src"))?.includes("dQw4w9WgXcQ"));

      assert.equal(analyzeCalls, 0, "Metadata preview must not trigger transcription/scoring");
      assert.equal(renderCalls, 0, "Metadata preview must not trigger rendering");

      // Submit from Hero -> /signup preserves full metadata through email verification -> /dashboard/configure
      await heroSection.getByRole("button", { name: "Create my clips" }).click();
      await page.waitForURL("**/signup**");

      const signupPending = page.getByTestId("pending-source-card");
      await signupPending.waitFor({ state: "visible" });
      const signupPendingText = (await signupPending.textContent()) ?? "";
      assert.match(
        signupPendingText,
        /Creator Podcast Ep\. 42: Retention Hooks & Short-Form Storytelling/
      );
      assert.match(signupPendingText, /8:00/);
      assert.match(signupPendingText, /8\s*processing\s*min/i);

      await page.getByLabel("Work email").fill("pro.clipper@example.com");
      await page.getByLabel("Password").fill("super-secure-password");
      await page
        .getByRole("button", { name: "Create account & send verification" })
        .click();
      await page.getByTestId("verification-pending").waitFor({ state: "visible" });

      assert.equal(analyzeCalls, 0, "Signup must not trigger transcription/scoring");

      const outboxRes = await page.request.get(
        `${server.baseUrl}/api/dev/outbox?to=pro.clipper@example.com`
      );
      const outboxJson = (await outboxRes.json()) as { emails: SentEmail[] };
      const email = outboxJson.emails[0];
      assert.equal(email?.kind, "verification");
      if (email?.kind !== "verification") {
        throw new Error("Expected verification email");
      }

      await page.goto(`${server.baseUrl}${email.verifyUrl}`, { waitUntil: "networkidle" });
      await page.waitForURL("**/dashboard/configure");

      const configurePending = page.getByTestId("configure-pending-source");
      await configurePending.waitFor({ state: "visible" });
      const configurePendingText = (await configurePending.textContent()) ?? "";
      assert.match(
        configurePendingText,
        /Creator Podcast Ep\. 42: Retention Hooks & Short-Form Storytelling/
      );
      assert.match(configurePendingText, /8\s*processing\s*min/i);

      // Signed-in Owner on /: header shows Go to app + Identity dropdown; final CTA & footer stay unchanged
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });
      await assertSignedInPublicHeader(page);
      const signedInHeader = page.locator("header");
      const identityTrigger = signedInHeader.getByTestId("public-identity-trigger");
      await identityTrigger.waitFor({ state: "visible" });
      assert.equal(await identityTrigger.getAttribute("aria-haspopup"), "menu");
      assert.equal(await identityTrigger.getAttribute("aria-expanded"), "false");

      // Open Identity dropdown and inspect non-clickable email row + Owner items + Sign out
      await identityTrigger.click();
      assert.equal(await identityTrigger.getAttribute("aria-expanded"), "true");
      const identityMenu = signedInHeader.getByRole("menu", { name: "Identity menu" });
      await identityMenu.waitFor({ state: "visible" });
      const emailHeaderRow = identityMenu.locator('[title="pro.clipper@example.com"]');
      await emailHeaderRow.waitFor({ state: "visible" });
      assert.equal(await emailHeaderRow.getAttribute("role"), null);
      assert.equal(await identityMenu.getByRole("menuitem", { name: "Dashboard" }).getAttribute("href"), "/dashboard");
      assert.equal(
        await identityMenu.getByRole("menuitem", { name: "Workspaces" }).getAttribute("href"),
        "/dashboard/workspaces"
      );
      assert.equal(
        await identityMenu.getByRole("menuitem", { name: "Approval Board" }).getAttribute("href"),
        "/dashboard/board"
      );
      assert.equal(
        await identityMenu.getByRole("menuitem", { name: "Billing" }).getAttribute("href"),
        "/dashboard/billing"
      );
      assert.equal(await identityMenu.getByRole("separator").count(), 1);
      await identityMenu.getByRole("menuitem", { name: "Sign out" }).waitFor({ state: "visible" });

      // Outside click closes dropdown
      await page.locator("h1").click();
      assert.equal(await identityTrigger.getAttribute("aria-expanded"), "false");
      assert.equal(await identityMenu.count(), 0);

      // Escape closes dropdown
      await identityTrigger.click();
      await identityMenu.waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      assert.equal(await identityTrigger.getAttribute("aria-expanded"), "false");
      assert.equal(await identityMenu.count(), 0);

      // Selecting a navigation item closes dropdown and navigates
      await identityTrigger.click();
      await identityMenu.getByRole("menuitem", { name: "Workspaces" }).click();
      await page.waitForURL("**/dashboard/workspaces");

      // Final CTA & footer remain unchanged while signed in
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });
      const signedInFooter = page.locator("footer");
      assert.equal(await signedInFooter.getByRole("link", { name: "Sign in" }).getAttribute("href"), "/login");
      const finalCta = page.getByTestId("final-cta-section");
      const finalCtaLink = finalCta.getByRole("link", { name: /Generate video/i });
      assert.equal(await finalCtaLink.getAttribute("href"), "/signup");
      await finalCtaLink.click();
      await page.waitForURL("**/signup");

      // Dedicated /pricing page: skeuomorphic shell, signed-in header, annual 20% toggle, top-ups, extra seats, comparison
      await page.goto(`${server.baseUrl}/pricing`, { waitUntil: "networkidle" });
      await assertSignedInPublicHeader(page);
      assert.equal(await page.locator(".sv-root").count(), 1, "/pricing must use .sv-root");
      assert.equal(
        await page.getByRole("navigation", { name: "Primary navigation" }).count(),
        1,
        "/pricing must render MarketingNav"
      );
      assert.equal(
        await page.getByRole("navigation", { name: "Footer navigation" }).count(),
        1,
        "/pricing must render MarketingFooter"
      );
      assert.ok(
        (await page.locator("canvas.sv-atmospheric-canvas").count()) >= 2,
        "/pricing must render atmospheric header & footer canvases"
      );
      assert.equal(
        await page
          .getByRole("navigation", { name: "Primary navigation" })
          .getByRole("link", { name: "Pricing" })
          .getAttribute("aria-current"),
        "page"
      );

      await page.getByTestId("pricing-card-free").waitFor({ state: "visible" });
      await page.getByTestId("pricing-card-pro").waitFor({ state: "visible" });
      await page.getByTestId("pricing-card-agency").waitFor({ state: "visible" });

      const pricingText = (await page.locator("main").textContent()) ?? "";
      assert.match(pricingText, /\$39/);
      assert.match(pricingText, /\$149/);
      assert.match(pricingText, /Best for Clippers/);
      assert.match(pricingText, /60 minutes/);
      assert.match(pricingText, /250 minutes/);
      assert.match(pricingText, /600 minutes/);
      assert.match(pricingText, /\$29/);
      assertNoBannedMarketingCopy(pricingText, "PricingPage");

      const monthlyBtn = page.getByRole("tab", { name: /^Monthly$/i });
      const annualBtn = page.getByRole("tab", { name: /Annual.*20% off/i });
      assert.equal(await monthlyBtn.getAttribute("aria-selected"), "true");
      assert.equal(await annualBtn.getAttribute("aria-selected"), "false");

      await annualBtn.click();
      assert.equal(await annualBtn.getAttribute("aria-selected"), "true");
      assert.equal(await monthlyBtn.getAttribute("aria-selected"), "false");
      const annualText = (await page.locator("main").textContent()) ?? "";
      assert.match(annualText, /\$31\.20/);
      assert.match(annualText, /\$119\.20/);

      await monthlyBtn.click();
      assert.match((await page.locator("main").textContent()) ?? "", /\$39/);

      const pricingDesktopOverflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      }));
      assert.ok(
        pricingDesktopOverflow.scrollWidth <= pricingDesktopOverflow.innerWidth,
        `Desktop /pricing horizontal overflow: ${JSON.stringify(pricingDesktopOverflow)}`
      );

      // Dedicated /faq page: skeuomorphic shell, signed-in header & grouped interactive accordions
      await page.goto(`${server.baseUrl}/faq`, { waitUntil: "networkidle" });
      await assertSignedInPublicHeader(page);
      assert.equal(await page.locator(".sv-root").count(), 1, "/faq must use .sv-root");
      assert.equal(
        await page
          .getByRole("navigation", { name: "Primary navigation" })
          .getByRole("link", { name: "FAQ" })
          .getAttribute("aria-current"),
        "page"
      );
      assert.ok(
        (await page.locator("canvas.sv-atmospheric-canvas").count()) >= 2,
        "/faq must render atmospheric canvases"
      );
      const faqPageText = (await page.locator("main").textContent()) ?? "";
      assert.match(faqPageText, /Trial/);
      assert.match(faqPageText, /Minutes/);
      assert.match(faqPageText, /Privacy/);
      assert.match(faqPageText, /Publishing/);
      assertNoBannedMarketingCopy(faqPageText, "FaqPage");

      const faqPageAccordions = page.locator("main details.sv-accordion-item");
      assert.ok((await faqPageAccordions.count()) >= 8, "FAQ page must render accordion items");
      const targetAccordion = faqPageAccordions.last();
      const targetBefore = await targetAccordion.getAttribute("open");
      await targetAccordion.locator("summary").click();
      const targetAfter = await targetAccordion.getAttribute("open");
      assert.notEqual(targetAfter, targetBefore, "FAQ accordion must toggle open state");

      // Dedicated /privacy page: hardware chassis cards, signed-in header & LED status badge
      await page.goto(`${server.baseUrl}/privacy`, { waitUntil: "networkidle" });
      await assertSignedInPublicHeader(page);
      assert.equal(await page.locator(".sv-root").count(), 1, "/privacy must use .sv-root");
      assert.equal(
        await page
          .getByRole("navigation", { name: "Primary navigation" })
          .getByRole("link", { name: "Privacy" })
          .getAttribute("aria-current"),
        "page"
      );
      assert.ok(
        (await page.locator("canvas.sv-atmospheric-canvas").count()) >= 2,
        "/privacy must render atmospheric canvases"
      );
      await page.getByTestId("privacy-retention-section").waitFor({ state: "visible" });
      await page.getByTestId("privacy-deletion-section").waitFor({ state: "visible" });
      await page.getByTestId("privacy-workspace-section").waitFor({ state: "visible" });
      await page.getByTestId("privacy-training-section").waitFor({ state: "visible" });
      assert.match(
        (await page.getByTestId("privacy-training-status").textContent()) ?? "",
        /Vendor-verified: No training/
      );
      const privacyPageText = (await page.locator("main").textContent()) ?? "";
      assert.match(privacyPageText, /24 hours/);
      assert.match(privacyPageText, /30 days/);
      assert.match(privacyPageText, /90 days/);
      assert.match(privacyPageText, /Never used for model training/i);
      assertNoBannedMarketingCopy(privacyPageText, "PrivacyPage");

      // Dedicated 404 fallback route: skeuomorphic studio frame, signed-in header & tactile return link
      await page.goto(`${server.baseUrl}/does-not-exist`, { waitUntil: "networkidle" });
      await assertSignedInPublicHeader(page);
      assert.equal(await page.locator(".sv-root").count(), 1, "404 route must use .sv-root");
      assert.equal(
        await page.getByRole("navigation", { name: "Primary navigation" }).count(),
        1,
        "404 route must render MarketingNav"
      );
      assert.equal(
        await page.getByRole("navigation", { name: "Footer navigation" }).count(),
        1,
        "404 route must render MarketingFooter"
      );
      assert.match((await page.locator("main").textContent()) ?? "", /Page not found/);
      const backHomeLink = page.locator("main").getByRole("link", { name: /Back to home/i });
      assert.equal(await backHomeLink.getAttribute("href"), "/");
      await backHomeLink.click();
      await page.waitForURL(`${server.baseUrl}/`);

      // Sign out in place on /pricing reverts header back to Sign in & Generate video without navigating away
      await page.goto(`${server.baseUrl}/pricing`, { waitUntil: "networkidle" });
      await page.locator("header").getByTestId("public-identity-trigger").click();
      await page
        .locator("header")
        .getByRole("menu", { name: "Identity menu" })
        .getByRole("menuitem", { name: "Sign out" })
        .click();
      await page.locator("header").getByRole("link", { name: "Sign in" }).waitFor({ state: "visible" });
      assert.equal(new URL(page.url()).pathname, "/pricing");
      assert.equal(
        await page.locator("header").getByRole("link", { name: /Generate video/i }).getAttribute("href"),
        "/signup"
      );
      assert.equal(await page.locator("header").getByTestId("public-identity-trigger").count(), 0);
    } finally {
      await context.close();
      await server.close();
    }
  }

  // 2. Reduced motion, mobile layout (375px), and keyboard/focus accessibility
  {
    const server = await startE2eServer();
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    const page = await context.newPage();

    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });

      // Check reduced motion disables animations on distribution hub & clip cards
      const hubNode = page.locator("#dist-hub-node");
      await hubNode.waitFor({ state: "visible" });
      const motionInfo = await hubNode.evaluate((el) => {
        const style = window.getComputedStyle(el);
        return {
          animationName: style.animationName,
          animationDuration: style.animationDuration
        };
      });
      assert.ok(
        motionInfo.animationName === "none" || parseFloat(motionInfo.animationDuration) <= 0.001,
        `Expected reduced motion to disable/simplify animation, got ${JSON.stringify(motionInfo)}`
      );

      // Mobile layout: no horizontal overflow
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      }));
      assert.ok(
        overflow.scrollWidth <= overflow.innerWidth,
        `Mobile horizontal overflow detected: ${JSON.stringify(overflow)}`
      );

      // Keyboard accessibility: Tab reaches hero input & FAQ summary toggles on Enter
      const heroInput = page
        .getByTestId("hero-section")
        .getByPlaceholder("Paste a YouTube link...");
      await page.locator("#hero-pixel-gradient").waitFor({ state: "visible" });
      const mobileHero = page.getByTestId("hero-section");
      const mobileSubmit = mobileHero.getByRole("button", { name: "Create my clips" });
      const wall = mobileHero.getByTestId("mobile-cover-wall");
      const covers = wall.getByRole("link", { name: /watch the original on YouTube/i });
      assert.equal(await covers.count(), 3);
      assert.equal(await mobileHero.getByTestId("hero-studio-preview").isVisible(), false);
      assert.equal(await mobileHero.getByRole("heading", { name: "Shorts worth stopping for." }).isVisible(), true);
      for (const width of [320, 375, 390, 430]) {
        await page.setViewportSize({ width, height: 812 });
        for (const cover of await covers.all()) {
          const art = cover.locator("img");
          await art.evaluate((img: HTMLImageElement) => img.decode());
          const box = await art.boundingBox();
          assert.ok(box && Math.abs(box.width / box.height - 9 / 16) < 0.01);
          assert.ok(box.x >= 0 && box.x + box.width <= width);
          assert.match(await cover.getAttribute("href") ?? "", /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/);
          assert.equal(await cover.getAttribute("target"), "_blank");
        }
        const wallBox = await wall.boundingBox();
        const field = await heroInput.boundingBox();
        assert.ok(wallBox && field && wallBox.y + wallBox.height <= field.y, "Show the covers before the YouTube input");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
      await page.setViewportSize({ width: 375, height: 812 });
      const inputBox = await heroInput.boundingBox();
      const submitBox = await mobileSubmit.boundingBox();
      assert.ok(inputBox && submitBox);
      assert.ok(submitBox.y >= inputBox.y + inputBox.height, "Keep the entire YouTube field above its button on phones");
      assert.ok(inputBox.height >= 44 && submitBox.height >= 44);
      const mobileSampleLink = mobileHero.getByRole("link", { name: "Explore sample clips" });
      assert.equal(await mobileSampleLink.getAttribute("href"), "#multiply-clips");
      await mobileSampleLink.waitFor({ state: "visible" });
      await heroInput.focus();
      const isFocused = await heroInput.evaluate((el) => document.activeElement === el);
      assert.equal(isFocused, true);

      const secondFaqDetails = page.locator("[data-testid='landing-faq-item']").nth(1);
      const secondFaqSummary = secondFaqDetails.locator("summary");
      await secondFaqSummary.focus();
      assert.equal(await secondFaqDetails.getAttribute("open"), null);
      await page.keyboard.press("Enter");
      assert.equal(await secondFaqDetails.getAttribute("open"), "");

      // Explicit :focus-visible box-shadow ring on FAQ summary & footer links via keyboard navigation
      await page.keyboard.press("Tab");
      await secondFaqSummary.focus();
      const summaryFocusStyle = await secondFaqSummary.evaluate((el) => {
        const style = window.getComputedStyle(el);
        return {
          boxShadow: style.boxShadow,
          matchesFocusVisible: el.matches(":focus-visible")
        };
      });
      assert.equal(summaryFocusStyle.matchesFocusVisible, true);
      assert.notEqual(
        summaryFocusStyle.boxShadow,
        "none",
        "Expected explicit :focus-visible box-shadow on .sv-accordion-summary"
      );

      const footerLink = page.locator(".sv-footer-link").first();
      await footerLink.focus();
      const footerFocusStyle = await footerLink.evaluate((el) => ({
        boxShadow: window.getComputedStyle(el).boxShadow,
        matchesFocusVisible: el.matches(":focus-visible")
      }));
      assert.equal(footerFocusStyle.matchesFocusVisible, true);
      assert.notEqual(
        footerFocusStyle.boxShadow,
        "none",
        "Expected explicit :focus-visible box-shadow on .sv-footer-link"
      );

      // Mobile MarketingNav toggle opens drawer with navigation & sign-in links without overflow, and closes on Escape
      const navToggle = page.getByRole("button", { name: /navigation menu/i });
      await navToggle.waitFor({ state: "visible" });
      assert.equal(await navToggle.getAttribute("aria-expanded"), "false");
      await navToggle.click();
      assert.equal(await navToggle.getAttribute("aria-expanded"), "true");

      const mobileNav = page.getByRole("navigation", { name: "Mobile navigation" });
      await mobileNav.waitFor({ state: "visible" });
      assert.equal(await mobileNav.getByRole("link", { name: "Pricing" }).getAttribute("href"), "/pricing");
      assert.equal(await mobileNav.getByRole("link", { name: "Sign in" }).getAttribute("href"), "/login");

      const drawerOverflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      }));
      assert.ok(
        drawerOverflow.scrollWidth <= drawerOverflow.innerWidth,
        `Mobile nav drawer caused horizontal overflow: ${JSON.stringify(drawerOverflow)}`
      );

      await page.keyboard.press("Escape");
      assert.equal(await navToggle.getAttribute("aria-expanded"), "false");
      assert.equal(await mobileNav.count(), 0);

      // Secondary public routes on mobile (375px): zero horizontal overflow & keyboard accessibility
      for (const route of ["/pricing", "/faq", "/privacy", "/does-not-exist"]) {
        await page.goto(`${server.baseUrl}${route}`, { waitUntil: "networkidle" });
        const routeOverflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth
        }));
        assert.ok(
          routeOverflow.scrollWidth <= routeOverflow.innerWidth,
          `Mobile horizontal overflow on ${route}: ${JSON.stringify(routeOverflow)}`
        );
      }

      // Keyboard toggle on /pricing interval tab
      await page.goto(`${server.baseUrl}/pricing`, { waitUntil: "networkidle" });
      const mobileAnnualBtn = page.getByRole("tab", { name: /Annual.*20% off/i });
      await mobileAnnualBtn.focus();
      const pricingToggleFocus = await mobileAnnualBtn.evaluate((el) => ({
        boxShadow: window.getComputedStyle(el).boxShadow,
        matchesFocusVisible: el.matches(":focus-visible")
      }));
      assert.equal(pricingToggleFocus.matchesFocusVisible, true);
      assert.notEqual(pricingToggleFocus.boxShadow, "none");
      await page.keyboard.press("Enter");
      assert.equal(await mobileAnnualBtn.getAttribute("aria-selected"), "true");
      assert.match((await page.locator("main").textContent()) ?? "", /\$31\.20/);

      // Keyboard toggle on /faq accordion
      await page.goto(`${server.baseUrl}/faq`, { waitUntil: "networkidle" });
      const secondFaqItem = page.locator("main details.sv-accordion-item").nth(1);
      const secondFaqItemSummary = secondFaqItem.locator("summary");
      assert.equal(await secondFaqItem.getAttribute("open"), null);
      await secondFaqItemSummary.focus();
      const faqFocusStyle = await secondFaqItemSummary.evaluate((el) => ({
        boxShadow: window.getComputedStyle(el).boxShadow,
        matchesFocusVisible: el.matches(":focus-visible")
      }));
      assert.equal(faqFocusStyle.matchesFocusVisible, true);
      assert.notEqual(faqFocusStyle.boxShadow, "none");
      await page.keyboard.press("Enter");
      assert.equal(await secondFaqItem.getAttribute("open"), "");

      // Mobile signed-in flow (375px): Identity trigger + Go to app + mobile nav toggle without overflow, drawer omits Sign in, Sign out stays on /
      await signupAndVerifyOwner(page, server.baseUrl, "mobile.owner@example.com");
      for (const route of ["/", "/pricing"]) {
        await page.goto(`${server.baseUrl}${route}`, { waitUntil: "networkidle" });
        const mobileHeader = page.locator("header");
        await mobileHeader.getByTestId("public-identity-trigger").waitFor({ state: "visible" });
        assert.equal(
          await mobileHeader.getByRole("link", { name: /Go to app/i }).getAttribute("href"),
          "/dashboard"
        );
        await mobileHeader.getByRole("button", { name: /navigation menu/i }).waitFor({ state: "visible" });
        assert.equal(await mobileHeader.getByRole("link", { name: "Sign in" }).count(), 0);

        const signedInOverflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth
        }));
        assert.ok(
          signedInOverflow.scrollWidth <= signedInOverflow.innerWidth,
          `Mobile signed-in horizontal overflow on ${route}: ${JSON.stringify(signedInOverflow)}`
        );
      }

      await page.goto(server.baseUrl, { waitUntil: "networkidle" });
      const mobileToggle = page.getByRole("button", { name: /navigation menu/i });
      await mobileToggle.click();
      const signedInMobileNav = page.getByRole("navigation", { name: "Mobile navigation" });
      await signedInMobileNav.waitFor({ state: "visible" });
      assert.equal(await signedInMobileNav.getByRole("link", { name: "Sign in" }).count(), 0);
      await page.keyboard.press("Escape");

      const mobileIdentityTrigger = page.locator("header").getByTestId("public-identity-trigger");
      await mobileIdentityTrigger.click();
      const mobileIdentityMenu = page.locator("header").getByRole("menu", { name: "Identity menu" });
      await mobileIdentityMenu.waitFor({ state: "visible" });
      const menuBox = await mobileIdentityMenu.boundingBox();
      assert.ok(menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= 375, `Mobile menu out of viewport: ${JSON.stringify(menuBox)}`);
      const menuOverflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      }));
      assert.ok(
        menuOverflow.scrollWidth <= menuOverflow.innerWidth,
        `Mobile dropdown caused horizontal overflow: ${JSON.stringify(menuOverflow)}`
      );

      // Sign out on / at mobile viewport stays on / and reverts header & mobile drawer
      await mobileIdentityMenu.getByRole("menuitem", { name: "Sign out" }).click();
      await page
        .locator("header")
        .getByRole("link", { name: /Generate video/i })
        .waitFor({ state: "visible" });
      assert.equal(new URL(page.url()).pathname, "/");
      assert.equal(
        await page.locator("header").getByRole("link", { name: /Generate video/i }).getAttribute("href"),
        "/signup"
      );
      assert.equal(await page.locator("header").getByTestId("public-identity-trigger").count(), 0);
      await mobileToggle.click();
      assert.equal(
        await page
          .getByRole("navigation", { name: "Mobile navigation" })
          .getByRole("link", { name: "Sign in" })
          .getAttribute("href"),
        "/login"
      );
    } finally {
      await context.close();
      await server.close();
    }
  }
}
