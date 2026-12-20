import assert from "node:assert/strict";
import { MutableClock } from "../../src/server/adapters/stubs.js";
import type { Browser, Page } from "playwright-core";
import { openCompletedClips,
  getBearerHeaders,
  signupAndVerifyOwner,
  startE2eServer
} from "./harness.js";

export async function runFreeTrialE2e(browser: Browser): Promise<void> {
  const clock = new MutableClock("2026-07-01T10:00:00.000Z");
  const server = await startE2eServer({ clock });
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    const trialEmail = "trial.e2e@example.com";
    await signupAndVerifyOwner(page, server.baseUrl, trialEmail);

    // Slim persistent plan banner explains 24h trial expiry
    const planBanner = page.getByTestId("plan-banner");
    await planBanner.waitFor({ state: "visible" });
    assert.match((await planBanner.textContent()) ?? "", /24h trial expiry/i);

    // Skeuomorphic Workspace shell, header minutes readout, and desktop/mobile layout checks
    await page.getByTestId("app-header").waitFor({ state: "visible" });
    const minutesBadge = page.getByTestId("header-minutes-badge");
    await minutesBadge.waitFor({ state: "visible" });
    assert.match((await minutesBadge.textContent()) ?? "", /\b10\s*min\b/i);

    await page.getByTestId("dashboard-intake-panel").waitFor({ state: "visible" });

    const desktopShellCheck = await page.evaluate(() => {
      const root = document.querySelector(".sv-root");
      const font = root ? getComputedStyle(root).fontFamily : "";
      const intake = document.querySelector('[data-testid="dashboard-intake-panel"]');
      return {
        hasSvRoot: Boolean(root),
        font,
        intakeWidth: intake?.getBoundingClientRect().width ?? 0,
        overflowX: document.documentElement.scrollWidth - window.innerWidth
      };
    });
    assert.equal(desktopShellCheck.hasSvRoot, true);
    assert.ok(desktopShellCheck.intakeWidth > 0);
    assert.equal(await page.getByTestId("dashboard-processing-queue").count(), 0);
    assert.match(desktopShellCheck.font, /Geist|Space Grotesk/i);
    assert.ok(
      desktopShellCheck.overflowX <= 0,
      `Expected no horizontal overflow on desktop, got ${desktopShellCheck.overflowX}`
    );

    await page.setViewportSize({ width: 375, height: 812 });
    const mobileMenuBtn = page.getByTestId("app-mobile-menu-btn");
    await mobileMenuBtn.waitFor({ state: "visible" });
    await mobileMenuBtn.click();
    const mobileDrawer = page.getByTestId("app-mobile-drawer");
    await mobileDrawer.waitFor({ state: "visible" });
    const clipSettings = mobileDrawer.getByRole("link", { name: "Clip Settings · Configure", exact: true });
    const minuteUsage = mobileDrawer.getByRole("link", { name: "Billing and Minute Usage", exact: true });
    await clipSettings.waitFor({ state: "visible" });
    await minuteUsage.waitFor({ state: "visible" });
    assert.equal(await clipSettings.getAttribute("href"), "/dashboard/configure");
    assert.equal(await minuteUsage.getAttribute("href"), "/dashboard/billing");
    const mobileOverflowX = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    assert.ok(
      mobileOverflowX <= 0,
      `Expected no horizontal overflow on mobile 375px, got ${mobileOverflowX}`
    );
    await mobileMenuBtn.click();
    await mobileDrawer.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.getByRole("link", { name: "Add video & configure" }).click();
    await page.waitForURL("**/dashboard/configure");

    // 1. 10-minute source cap on 45-min video -> trim to first 10:00 -> generate
    await page
      .getByLabel("YouTube source URL")
      .fill("https://www.youtube.com/watch?v=long_vid_001");
    await page.getByRole("button", { name: "Load YouTube video" }).click();
    await page.getByTestId("trial-cap-banner").waitFor({ state: "visible" });
    assert.match(
      (await page.getByTestId("trial-cap-banner").textContent()) ?? "",
      /10-minute Free Trial cap/i
    );

    await page.getByTestId("trim-to-10m-btn").click();
    await page.getByTestId("generate-clips-btn").click();
    await openCompletedClips(page);

    const projectUrl = page.url();
    const projectId = projectUrl.split("/dashboard/projects/")[1]!;

    // 2. NO blocking upgrade modal immediately when initial results appear
    await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });
    assert.equal(await page.getByTestId("contextual-paywall").count(), 0);

    // At most 3 diverse clips returned
    const momentCardsCount = await page
      .getByTestId("moment-ranked-list")
      .locator("[data-testid^='moment-card-']")
      .count();
    assert.ok(momentCardsCount >= 1 && momentCardsCount <= 3);

    // Plan banner now displays active 24h expiry countdown
    assert.match((await planBanner.textContent()) ?? "", /24h left|Expires/i);

    // 3. Render clips -> 720p watermarked -> contextual paywalls at intent moments
    await page.getByTestId("generate-top-n-btn").click();
    await page.getByTestId("rendered-clips-section").waitFor({ state: "visible" });
    await page.waitForFunction((expected) => {
      const summary = document.querySelector('[data-testid="render-progress-summary"]');
      return summary?.textContent?.includes(`${expected} of ${expected} ready`) ?? false;
    }, momentCardsCount);

    // Contextual paywall on Post
    await page.locator('[data-testid^="post-clip-btn-"]').first().click();
    const paywall = page.getByTestId("contextual-paywall");
    await paywall.waitFor({ state: "visible" });
    assert.equal(await paywall.getAttribute("data-paywall-feature"), "post");
    await page.getByTestId("paywall-close-btn").click();
    await paywall.waitFor({ state: "hidden" });

    // Contextual paywall on 1080p
    await page.locator('[data-testid^="export-1080p-btn-"]').first().click();
    await paywall.waitFor({ state: "visible" });
    assert.equal(await paywall.getAttribute("data-paywall-feature"), "resolution_1080p");
    await page.getByTestId("paywall-close-btn").click();
    await paywall.waitFor({ state: "hidden" });

    // Contextual paywall on Clean export
    await page.locator('[data-testid^="clean-export-btn-"]').first().click();
    await paywall.waitFor({ state: "visible" });
    assert.equal(await paywall.getAttribute("data-paywall-feature"), "clean_export");
    await page.getByTestId("paywall-close-btn").click();
    await paywall.waitFor({ state: "hidden" });

    // Basic trim & caption edit succeeds while advanced crop/appearance triggers paywall
    await page.locator('[data-testid^="edit-clip-btn-"]').first().click();
    await page.getByTestId("clip-editor-panel").waitFor({ state: "visible" });
    await page.getByLabel(/Caption line 1/i).fill("Trial basic caption preview.");
    await page.getByTestId("save-clip-edits-btn").click();
    await page.getByTestId("clip-editor-saved-banner").waitFor({ state: "visible" });

    // Fixed-layout clips omit crop pan controls; advanced appearance triggers the edit paywall
    assert.equal(await page.getByTestId("unlock-advanced-crop-btn").count(), 0);
    await page.getByTestId("unlock-advanced-appearance-btn").click();
    await paywall.waitFor({ state: "visible" });
    assert.equal(await paywall.getAttribute("data-paywall-feature"), "edit");
    await page.getByTestId("paywall-close-btn").click();
    await paywall.waitFor({ state: "hidden" });

    // Download 720p watermarked clip via API href -> triggers trial_clip_downloaded
    const dlHref = await page
      .getByTestId("editor-download-clip-btn")
      .getAttribute("href");
    assert.ok(dlHref);
    const dlRes = await page.request.get(`${server.baseUrl}${dlHref}`, {
      headers: await getBearerHeaders(page)
    });
    assert.equal(dlRes.status(), 200);
    assert.equal(dlRes.headers()["x-virality-resolution"], "720p");
    assert.equal(dlRes.headers()["x-virality-watermarked"], "true");

    // Clicking Upgrade in PlanBanner tracks upgrade_clicked (async fetch via getCurrentAccessToken)
    const trackPromise = page.waitForResponse(
      (res) =>
        res.url().includes("/api/analytics/events") &&
        res.request().method() === "POST" &&
        res.status() === 201
    );
    await page.getByTestId("plan-banner-upgrade-btn").click();
    await page.waitForURL("**/dashboard/billing");
    await trackPromise;

    // Verify analytics events recorded
    const trackedEvents = await server.instance.services.pg!<Array<{ event_name: string }>>`
      SELECT event_name FROM analytics_events
    `;
    const eventNames = trackedEvents.map((e) => e.event_name);
    assert.ok(eventNames.includes("trial_clip_downloaded"));
    assert.ok(eventNames.includes("upgrade_clicked"));

    // 4. Sign out and try second signup from same browser device -> account marked trial_ineligible and blocked on analyze
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL("**/login");

    await signupAndVerifyOwner(page, server.baseUrl, "second.abuse@example.com");
    assert.match(
      (await page.getByTestId("plan-banner").textContent()) ?? "",
      /Free trial already used/i
    );
    await page.getByRole("link", { name: "Add video & configure" }).click();
    await page.waitForURL("**/dashboard/configure");
    await page
      .getByLabel("YouTube source URL")
      .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await page.getByRole("button", { name: "Load YouTube video" }).click();
    await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });
    await page.getByTestId("generate-clips-btn").click();

    await paywall.waitFor({ state: "visible" });
    assert.equal(await paywall.getAttribute("data-paywall-feature"), "trial_used");
    await page.getByTestId("paywall-close-btn").click();
    await paywall.waitFor({ state: "hidden" });

    // Log out of second account before signing back into original trial account
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL("**/login");

    // 5. Log back in, advance clock by 24h -> expired project visible & locked, workspace creation open
    await page.goto(`${server.baseUrl}/login`, { waitUntil: "networkidle" });
    await page.getByLabel("Email").fill(trialEmail);
    await page.getByLabel("Password").fill("super-secure-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((url) => url.pathname === "/dashboard");

    clock.advanceHours(24);

    await page.goto(`${server.baseUrl}/dashboard`, { waitUntil: "networkidle" });
    await page
      .getByTestId(`project-expired-badge-${projectId}`)
      .waitFor({ state: "visible" });
    assert.match((await planBanner.textContent()) ?? "", /24h trial expired/i);

    await page.goto(projectUrl, { waitUntil: "networkidle" });
    await page.getByTestId("expired-project-banner").waitFor({ state: "visible" });
    // Still no blocking modal on initial load
    assert.equal(await page.getByTestId("contextual-paywall").count(), 0);

    // Clicking locked download triggers expired paywall
    await page.locator('[data-testid^="download-clip-locked-"]').first().click();
    await paywall.waitFor({ state: "visible" });
    assert.equal(await paywall.getAttribute("data-paywall-feature"), "expired");
    await page.getByTestId("paywall-close-btn").click();
    await paywall.waitFor({ state: "hidden" });

    // Workspace creation remains available after 24h expiry
    await page.goto(`${server.baseUrl}/dashboard/workspaces`, { waitUntil: "networkidle" });
    await page.getByLabel("Workspace name").fill("Prepared Client Channel");
    await page.getByLabel("Creator name").fill("Jordan");
    await page.getByTestId("create-workspace-btn").click();
    await page.getByTestId("workspace-created-banner").waitFor({ state: "visible" });
    assert.match(
      (await page.getByTestId("workspaces-list-section").textContent()) ?? "",
      /Prepared Client Channel/
    );
  } finally {
    await context.close();
    await server.close();
  }
}
