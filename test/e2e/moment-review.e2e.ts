import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import { openCompletedClips,
  getBearerHeaders,
  signupAndVerifyOwner,
  startE2eServer,
  upgradeToProViaApi
} from "./harness.js";

export async function runMomentReviewE2e(browser: Browser): Promise<void> {
  // Flow 1: Configure -> Generate clips -> Moment Review (clip type weight shift, score breakdown, smart fixes, boundary edit, Generate top N)
  {
    const server = await startE2eServer();
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await signupAndVerifyOwner(page, server.baseUrl, "review.e2e@example.com");
      // Moment Review multi-run & 20-clip ceiling tests exercise paid Pro capacity
      await upgradeToProViaApi(page, server.baseUrl);
      await page.getByRole("link", { name: "Add video & configure" }).click();
      await page.waitForURL("**/dashboard/configure");
      await page.getByTestId("configure-more-options").locator("summary").click();

      await page.getByLabel("1. Clip type").waitFor({ state: "visible" });

      // Verify only the 4 launch clip types exist
      const clipOptions = await page
        .locator("#configure-clip-type option")
        .allTextContents();
      assert.deepEqual(clipOptions, [
        "Viral Clips",
        "Memorable Phrases",
        "Topic Clips",
        "Jokes / Funny Moments"
      ]);

      // Verify Quality control options hide numeric thresholds
      const qualityOptions = await page
        .locator("#configure-quality-mode option")
        .allTextContents();
      assert.deepEqual(qualityOptions, ["Stricter", "Balanced", "More volume"]);

      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
      await page.getByRole("button", { name: "Load YouTube video" }).click();
      await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });

      await page.getByLabel("1. Clip type").selectOption("jokes_funny_moments");
      await page.getByLabel("Quality control").selectOption("balanced");
      await page.getByTestId("generate-clips-btn").click();

      await openCompletedClips(page);
      await page.getByTestId("moment-visual-timeline").waitFor({ state: "visible" });
      await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });

      // Old export metadata must not block newly scored moments.
      const clipList = "**/api/projects/*/clips";
      const slowClips = async (route: import("playwright-core").Route) => {
        await route.fulfill({ status: 503, json: { error: { code: "TEST_CLIPS_UNAVAILABLE" } } });
      };
      await page.route(clipList, slowClips);
      try {
        await page.reload();
        await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });
        await page.getByText("Couldn’t load previous exports.", { exact: false }).waitFor();
      } finally {
        await page.unroute(clipList, slowClips);
      }
      await page.reload();
      await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });

      // Skeuomorphic surfaces, keyboard focus visibility, and desktop + 375px mobile zero-overflow
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.locator(".sv-root main .skeuo-chassis").first().waitFor({ state: "visible" });
      assert.ok(
        (await page.locator(".sv-root main .skeuo-well").count()) >= 2,
        "ProjectReviewPage must render recessed .skeuo-well surfaces"
      );
      const desktopOverflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      }));
      assert.ok(
        desktopOverflow.scrollWidth <= desktopOverflow.innerWidth,
        `Desktop ProjectReviewPage horizontal overflow: ${JSON.stringify(desktopOverflow)}`
      );

      await page.setViewportSize({ width: 375, height: 812 });
      const mobileOverflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      }));
      assert.ok(
        mobileOverflow.scrollWidth <= mobileOverflow.innerWidth,
        `Mobile 375px ProjectReviewPage horizontal overflow: ${JSON.stringify(mobileOverflow)}`
      );
      await page.setViewportSize({ width: 1280, height: 800 });

      const transcript = page.getByRole("region", { name: "Transcript around moment" });
      await page.getByRole("button", { name: "Preview moment" }).press("Tab");
      assert.equal(
        await transcript.evaluate((element) => document.activeElement === element &&
          element.matches(":focus-visible") &&
          getComputedStyle(element).outlineStyle !== "none"),
        true,
        "Moment transcript is reachable by keyboard with a visible focus ring"
      );
      await page.keyboard.press("Tab");
      assert.equal(await transcript.evaluate((element) => document.activeElement === element), false);

      const inBoundaryInput = page.getByLabel("In boundary (sec)");
      await inBoundaryInput.focus();
      const inputFocus = await inBoundaryInput.evaluate((el) => ({
        matchesFocusVisible: el.matches(":focus-visible"),
        boxShadow: window.getComputedStyle(el).boxShadow
      }));
      assert.equal(inputFocus.matchesFocusVisible, true);
      assert.notEqual(
        inputFocus.boxShadow,
        "none",
        "Expected explicit :focus-visible box-shadow on In boundary input"
      );

      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      const saveBoundariesBtn = page.getByRole("button", { name: "Save boundaries" });
      const saveFocus = await saveBoundariesBtn.evaluate((el) => ({
        isActiveElement: document.activeElement === el,
        matchesFocusVisible: el.matches(":focus-visible"),
        boxShadow: window.getComputedStyle(el).boxShadow
      }));
      assert.equal(saveFocus.isActiveElement, true);
      assert.equal(saveFocus.matchesFocusVisible, true);
      assert.notEqual(
        saveFocus.boxShadow,
        "none",
        "Expected explicit :focus-visible box-shadow on Save boundaries button"
      );

      // Top ranked moment under Jokes / Funny Moments is the comedic punchline
      const firstCardText =
        (await page.getByTestId("moment-card-1").textContent()) ?? "";
      assert.match(firstCardText, /Studio mic echo punchline/i);
      assert.match(firstCardText, /Viral Potential/);
      assert.match(firstCardText, /Strong/);

      // On-demand 5-factor score breakdown ("Why this clip works") without "predicts virality"
      await page
        .getByTestId("moment-card-1")
        .getByRole("button", { name: "Why this clip works" })
        .click();
      const breakdown = page
        .getByTestId("moment-card-1")
        .locator("[data-testid^='score-breakdown-']");
      await breakdown.waitFor({ state: "visible" });
      const breakdownText = (await breakdown.textContent()) ?? "";
      assert.match(
        breakdownText,
        /Prioritized using hook, retention, emotion, clarity, and trend signals/i
      );
      for (const factor of [
        "Hook",
        "Retention",
        "Emotion",
        "Clarity",
        "Trend Relevance"
      ]) {
        assert.match(breakdownText, new RegExp(factor));
      }
      assert.doesNotMatch(
        (await page.locator("body").textContent()) ?? "",
        /predicts virality|why this goes viral/i
      );

      // Verify auto-trimmed vs low-confidence suggested trim
      await page
        .locator("[data-testid^='auto-fixed-badge-']")
        .first()
        .waitFor({ state: "visible" });
      const acceptSuggestionBtn = page
        .locator("[data-testid^='accept-suggested-trim-']")
        .first();
      await acceptSuggestionBtn.waitFor({ state: "visible" });
      await acceptSuggestionBtn.click();
      await page.getByTestId("render-handoff-banner").waitFor({ state: "visible" });

      // Edit boundaries on active moment
      await page.getByLabel("In boundary (sec)").fill("12");
      await page.getByLabel("Out boundary (sec)").fill("47");
      await page.getByRole("button", { name: "Save boundaries" }).click();
      await page.waitForFunction(() => {
        const panel = document.querySelector('[data-testid="moment-detail-panel"]');
        return panel?.textContent?.includes("(35s)") ?? false;
      });

      // Bulk Generate top 2
      await page.getByLabel("Top N:").fill("2");
      await page.getByTestId("generate-top-n-btn").click();
      await page.waitForFunction(() => {
        const countEl = document.querySelector('[data-testid="selected-moments-count"]');
        return countEl?.textContent?.startsWith("2 of ") ?? false;
      });

      // Switch to Topic Clips and verify #1 moment shifts visibly
      await page.getByRole("link", { name: "Adjust settings in Configure" }).click();
      await page.waitForURL("**/dashboard/configure?projectId=**");
      await page.getByTestId("configure-more-options").locator("summary").click();
      await page.getByLabel("1. Clip type").selectOption("topic_clips");
      await page.getByTestId("generate-clips-btn").click();
      await openCompletedClips(page);
      await page.waitForFunction(() => {
        const card1 = document.querySelector('[data-testid="moment-card-1"]');
        return (
          card1?.textContent?.includes("Three-step client onboarding workflow") ?? false
        );
      });
    } finally {
      await context.close();
      await server.close();
    }
  }

  // Flow 2: Zero-result explanation + unselected weaker candidates + 20-clip ceiling
  {
    const server = await startE2eServer();
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await signupAndVerifyOwner(page, server.baseUrl, "zero.and.cap.e2e@example.com");
      await upgradeToProViaApi(page, server.baseUrl);
      await page.getByRole("link", { name: "Add video & configure" }).click();
      await page.waitForURL("**/dashboard/configure");

      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=zero_quality");
      await page.getByTestId("generate-clips-btn").click();
      await openCompletedClips(page);

      const zeroPanel = page.getByTestId("zero-result-panel");
      await zeroPanel.waitFor({ state: "visible" });
      const zeroText = (await zeroPanel.textContent()) ?? "";
      assert.match(zeroText, /Balanced quality bar/i);
      assert.doesNotMatch(zeroText, /68|78|58/);

      // Weaker candidates hidden by default, then revealed and unselected
      assert.equal(await page.getByTestId("weaker-candidates-list").count(), 0);
      await page.getByTestId("toggle-weaker-candidates").click();
      await page.getByTestId("weaker-candidates-list").waitFor({ state: "visible" });

      const firstWeakerCheckbox = page
        .getByTestId("weaker-candidates-list")
        .locator('input[type="checkbox"]')
        .first();
      assert.equal(await firstWeakerCheckbox.isChecked(), false);
      assert.match(
        (await page.getByTestId("weaker-candidates-list").textContent()) ?? "",
        /Strong hook, weak context/
      );

      // 20-clip hard ceiling on long_vid_001 (Pro 300 monthly minutes)
      await page.request.post(`${server.baseUrl}/api/billing/checkout`, {
        headers: await getBearerHeaders(page),
        data: { plan: "pro", interval: "monthly" }
      });
      await page.goto(`${server.baseUrl}/dashboard/configure`, { waitUntil: "networkidle" });
      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=long_vid_001");
      await page.getByTestId("generate-clips-btn").click();
      await openCompletedClips(page);
      await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });

      const cardCount = await page
        .getByTestId("moment-ranked-list")
        .locator("[data-testid^='moment-card-']")
        .count();
      assert.equal(cardCount, 20);
    } finally {
      await context.close();
      await server.close();
    }
  }
}
