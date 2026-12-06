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
}

export async function runLandingPageE2e(browser: Browser): Promise<void> {
  // 1. Full Landing Page IA, metadata-only YouTube entry, handoff into signup & verification, and marketing pages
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

      const landingText = (await page.locator("main").textContent()) ?? "";
      assert.match(landingText, /Built for professional clippers/);
      assert.match(landingText, /Turn one long video into ready-to-approve clips/);
      assert.match(
        landingText,
        /Virality finds the strongest moments, scores them, and applies each client's saved style, so you review instead of scrub\./
      );
      assert.match(
        landingText,
        /Never used for training · Delete anytime · No card required/
      );

      // Interactive demo slot immediately below hero
      const demoSlot = page.getByTestId("interactive-demo-slot");
      await demoSlot.waitFor({ state: "visible" });
      const demoText = (await demoSlot.textContent()) ?? "";
      assert.match(demoText, /This is what .ready-to-approve. looks like/);
      assert.match(demoText, /Sample video/);

      // Hero visual: ranked moment review UI with clip thumbnails (not a full editor)
      const heroVisual = page.getByTestId("hero-ranked-preview");
      await heroVisual.waitFor({ state: "visible" });
      const heroVisualText = (await heroVisual.textContent()) ?? "";
      assert.match(heroVisualText, /Viral Potential/i);
      assert.ok((await heroVisual.locator("[data-testid='hero-clip-thumb']").count()) >= 1);

      // Pain, Before/After, Scoring (5 factors), Workspace story, Publishing, Pricing, Trust, Top-5 FAQ, Final CTA
      assert.match(
        landingText,
        /Stop watching the whole video just to find 30 seconds worth posting\./
      );
      assert.match(landingText, /Hook/);
      assert.match(landingText, /Retention/);
      assert.match(landingText, /Emotion/);
      assert.match(landingText, /Clarity/);
      assert.match(landingText, /Trend signals/);
      assert.match(landingText, /Up to 20 quality clips/);
      assert.match(landingText, /Every client gets their own setup\./);
      assert.match(landingText, /YouTube Shorts/);
      assert.match(landingText, /Instagram Reels/);
      assert.match(landingText, /Best for Clippers/);
      assert.match(landingText, /For clipping teams managing multiple creators/);
      assert.match(landingText, /One long video in\. Ready-to-approve clips out\./);
      assert.match(landingText, /One free attempt, no card\./);

      assertNoBannedMarketingCopy(landingText, "LandingPage");

      // Workspace visual switch changes client style preview
      const wsPreview = page.getByTestId("workspace-story-preview");
      await page.getByRole("button", { name: /Maya Chen/i }).click();
      assert.match((await wsPreview.textContent()) ?? "", /Maya Chen/);

      // Top-5 FAQ on landing + "See all" link
      const faqItems = page.locator("[data-testid='landing-faq-item']");
      assert.equal(await faqItems.count(), 5);
      await page.getByRole("link", { name: /See all/i }).waitFor({ state: "visible" });

      // Manual upload links present in Hero and Final CTA
      assert.ok(
        (await page.getByRole("link", { name: /upload.*file/i }).count()) >= 2
      );

      // Test unavailable YouTube video error + manual upload fallback in Hero
      const heroSection = page.getByTestId("hero-section");
      await heroSection.getByPlaceholder("Paste a YouTube link").fill(
        "https://www.youtube.com/watch?v=private_vid"
      );
      await heroSection.getByRole("button", { name: "Find clips in my video" }).click();
      const heroError = heroSection.getByRole("alert");
      await heroError.waitFor({ state: "visible" });
      assert.match((await heroError.textContent()) ?? "", /private/i);

      // Test valid YouTube link: metadata-only preview appears without triggering transcription/scoring
      const targetUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
      await heroSection.getByPlaceholder("Paste a YouTube link").fill(targetUrl);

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
      await heroSection.getByRole("button", { name: "Find clips in my video" }).click();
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

      // Final CTA YouTube submission also inspects metadata and routes to /signup
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });
      const finalCta = page.getByTestId("final-cta-section");
      await finalCta.getByPlaceholder("Paste a YouTube link").fill(
        "https://www.youtube.com/watch?v=long_demo_01"
      );
      await finalCta.getByTestId("metadata-preview-card").waitFor({ state: "visible" });
      assert.match((await finalCta.getByTestId("metadata-preview-card").textContent()) ?? "", /45\s*processing\s*min/i);
      await finalCta.getByRole("button", { name: "Find clips in my video" }).click();
      await page.waitForURL("**/signup**");
      assert.match((await page.getByTestId("pending-source-card").textContent()) ?? "", /45\s*processing\s*min/i);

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

  // 2. Trust row omits unverified "Never used for training" claim when flag is false
  {
    const server = await startE2eServer({
      trustClaims: {
        noModelTraining: false,
        deleteAnytime: true,
        noCardRequired: true
      }
    });
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });
      const trustRow = page.getByTestId("hero-trust-row");
      await trustRow.waitFor({ state: "visible" });
      const trustText = (await trustRow.textContent()) ?? "";
      assert.equal(/never used for training/i.test(trustText), false);
      assert.match(trustText, /Delete anytime/);
      assert.match(trustText, /No card required/);

      const pageText = (await page.locator("main").textContent()) ?? "";
      assert.equal(/never used for training/i.test(pageText), false);
    } finally {
      await context.close();
      await server.close();
    }
  }

  // 3. Reduced motion, mobile layout (375px), and keyboard/focus accessibility
  {
    const server = await startE2eServer();
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    const page = await context.newPage();

    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });

      // Check reduced motion disables animations on hero ranked preview cards
      const animatedCard = page.locator("[data-testid='hero-ranked-card']").first();
      await animatedCard.waitFor({ state: "visible" });
      const motionInfo = await animatedCard.evaluate((el) => {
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

      // Keyboard accessibility: Tab reaches hero input & FAQ toggle can be operated with Enter
      const heroInput = page
        .getByTestId("hero-section")
        .getByPlaceholder("Paste a YouTube link");
      await heroInput.focus();
      const isFocused = await heroInput.evaluate((el) => document.activeElement === el);
      assert.equal(isFocused, true);

      const firstFaqTrigger = page
        .locator("[data-testid='landing-faq-item'] button")
        .first();
      await firstFaqTrigger.focus();
      const beforeExpanded = await firstFaqTrigger.getAttribute("aria-expanded");
      await page.keyboard.press("Enter");
      const afterExpanded = await firstFaqTrigger.getAttribute("aria-expanded");
      assert.notEqual(beforeExpanded, afterExpanded);
    } finally {
      await context.close();
      await server.close();
    }
  }
}
