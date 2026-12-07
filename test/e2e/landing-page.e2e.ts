import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import {
  StubRenderAdapter,
  StubTranscriptionScoringAdapter
} from "../../src/server/adapters/stubs.js";
import { startE2eServer } from "./harness.js";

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

      const rootText = (await page.locator(".sv-root").textContent()) ?? "";
      assert.match(rootText, /One long video\. Endless short-form content\./);
      assert.match(
        rootText,
        /Find the best moments, add captions, and create scroll-stopping shorts without hours of editing\./
      );
      assert.match(rootText, /Everything you need to clip faster\./);
      assert.match(rootText, /Find the moment/);
      assert.match(rootText, /Make captions yours/);
      assert.match(rootText, /Frame it for the feed/);
      assert.match(rootText, /Trim & export everywhere/);
      assert.match(rootText, /YouTube links & MP4 upload/);
      assert.match(rootText, /Client workspace presets/);
      assert.match(rootText, /Team seat approvals/);
      assert.match(rootText, /Direct MP4 export/);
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

      // Submit from Hero -> /signup preserves full metadata through email verification -> /app/configure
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
      await page.waitForURL("**/app/configure");

      const configurePending = page.getByTestId("configure-pending-source");
      await configurePending.waitFor({ state: "visible" });
      const configurePendingText = (await configurePending.textContent()) ?? "";
      assert.match(
        configurePendingText,
        /Creator Podcast Ep\. 42: Retention Hooks & Short-Form Storytelling/
      );
      assert.match(configurePendingText, /8\s*processing\s*min/i);

      // Final CTA routes to /signup
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });
      const finalCta = page.getByTestId("final-cta-section");
      const finalCtaLink = finalCta.getByRole("link", { name: /Generate video/i });
      assert.equal(await finalCtaLink.getAttribute("href"), "/signup");
      await finalCtaLink.click();
      await page.waitForURL("**/signup");

      // Dedicated /pricing page: annual 20% toggle, top-ups, extra seats, comparison
      await page.goto(`${server.baseUrl}/pricing`, { waitUntil: "networkidle" });
      const pricingText = (await page.locator("main").textContent()) ?? "";
      assert.match(pricingText, /\$39/);
      assert.match(pricingText, /\$149/);
      assert.match(pricingText, /Best for Clippers/);
      assert.match(pricingText, /60 minutes/);
      assert.match(pricingText, /250 minutes/);
      assert.match(pricingText, /600 minutes/);
      assert.match(pricingText, /\$29/);
      assertNoBannedMarketingCopy(pricingText, "PricingPage");

      await page.getByRole("button", { name: /Annual.*20% off/i }).click();
      const annualText = (await page.locator("main").textContent()) ?? "";
      assert.match(annualText, /\$31\.20/);
      assert.match(annualText, /\$119\.20/);

      // Dedicated /faq page: grouped sections
      await page.goto(`${server.baseUrl}/faq`, { waitUntil: "networkidle" });
      const faqPageText = (await page.locator("main").textContent()) ?? "";
      assert.match(faqPageText, /Trial/);
      assert.match(faqPageText, /Minutes/);
      assert.match(faqPageText, /Privacy/);
      assert.match(faqPageText, /Publishing/);
      assertNoBannedMarketingCopy(faqPageText, "FaqPage");

      // Dedicated /privacy page
      await page.goto(`${server.baseUrl}/privacy`, { waitUntil: "networkidle" });
      const privacyPageText = (await page.locator("main").textContent()) ?? "";
      assert.match(privacyPageText, /24 hours/);
      assert.match(privacyPageText, /30 days/);
      assert.match(privacyPageText, /90 days/);
      assert.match(privacyPageText, /Never used for model training/i);
      assertNoBannedMarketingCopy(privacyPageText, "PrivacyPage");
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
    } finally {
      await context.close();
      await server.close();
    }
  }
}
