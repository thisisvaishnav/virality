import assert from "node:assert/strict";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import { StubSocialPublishAdapter } from "../../src/server/adapters/stubs.js";
import { assertActiveCreatorWorkspace, openCompletedClips, startE2eServer } from "./harness.js";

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
  await page.waitForURL((url) => url.pathname === "/dashboard");
}

async function ingestAnalyzeAndRenderTopN(
  page: Page,
  topN: number
): Promise<void> {
  await page.goto(`${new URL(page.url()).origin}/dashboard/configure`, {
    waitUntil: "networkidle"
  });
  await page
    .getByLabel("YouTube source URL")
    .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await page.getByRole("button", { name: "Load YouTube video" }).click();
  await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });

  await page.getByTestId("generate-clips-btn").click();
  await openCompletedClips(page);
  await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });

  await page.getByLabel("Top N:").fill(String(topN));
  await page.getByTestId("generate-top-n-btn").click();
  await page.getByTestId("rendered-clips-section").waitFor({ state: "visible" });

  await page.waitForFunction(
    (expectedCount) => {
      const cards = Array.from(
        document.querySelectorAll('[data-testid^="clip-card-"]')
      );
      return (
        cards.length === expectedCount &&
        cards.every((c) => c.getAttribute("data-clip-status") === "ready")
      );
    },
    topN
  );
}

export async function runPublishingBoardE2e(browser: Browser): Promise<void> {
  const socialPublish = new StubSocialPublishAdapter();
  const server = await startE2eServer({ socialPublish });
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    // 1. Free trial user: pressing Publish on Approval Board triggers `post` contextual paywall and never posts
    await signupAndVerify(page, server.baseUrl, "board.e2e@example.com");
    await ingestAnalyzeAndRenderTopN(page, 2);

    await page.getByTestId("review-board-link").click();
    await page.waitForURL("**/dashboard/board");
    await page.getByTestId("board-destinations-banner").waitFor({ state: "visible" });

    await page.locator('[data-testid^="board-publish-btn-"]').first().click();
    const paywall = page.getByTestId("contextual-paywall");
    await paywall.waitFor({ state: "visible" });
    assert.equal(await paywall.getAttribute("data-paywall-feature"), "post");
    assert.equal(socialPublish.publishedPosts.length, 0);

    // ContextualPaywall skeuomorphic modal chassis, screws, :focus-visible, and 375px zero-overflow
    const paywallHardware = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="contextual-paywall"]');
      return {
        hasChassis: Boolean(dialog?.querySelector(".skeuo-chassis")),
        screwCount: dialog?.querySelectorAll(".skeuo-screw").length ?? 0,
        wellCount: dialog?.querySelectorAll(".skeuo-well").length ?? 0
      };
    });
    assert.equal(paywallHardware.hasChassis, true, "ContextualPaywall must render .skeuo-chassis");
    assert.equal(paywallHardware.screwCount, 4, "ContextualPaywall must render 4 corner screws");
    assert.ok(paywallHardware.wellCount >= 2, "ContextualPaywall must render .skeuo-well cards");

    await page.setViewportSize({ width: 375, height: 812 });
    const mobilePaywallOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    }));
    assert.ok(
      mobilePaywallOverflow.scrollWidth <= mobilePaywallOverflow.innerWidth,
      `Mobile 375px ContextualPaywall horizontal overflow: ${JSON.stringify(mobilePaywallOverflow)}`
    );
    await page.setViewportSize({ width: 1280, height: 800 });

    const paywallUpgradeBtn = page.getByTestId("paywall-upgrade-btn");
    await paywallUpgradeBtn.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    const paywallUpgradeFocus = await paywallUpgradeBtn.evaluate((el) => ({
      isActiveElement: document.activeElement === el,
      matchesFocusVisible: el.matches(":focus-visible"),
      boxShadow: window.getComputedStyle(el).boxShadow
    }));
    assert.equal(paywallUpgradeFocus.isActiveElement, true);
    assert.equal(paywallUpgradeFocus.matchesFocusVisible, true);
    assert.notEqual(
      paywallUpgradeFocus.boxShadow,
      "none",
      "Expected explicit :focus-visible box-shadow on Paywall upgrade button"
    );

    await page.getByTestId("paywall-close-btn").click();

    // 2. Upgrade to Pro and create a new client workspace "Creator Studio" (no social connections yet)
    await page.getByRole("link", { name: "Billing" }).click();
    await page.waitForURL("**/dashboard/billing");
    await page.getByTestId("checkout-pro-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-current-plan-badge"]');
      return el?.textContent?.includes("Pro") ?? false;
    });

    await page.getByRole("link", { name: "Workspaces", exact: true }).click();
    await page.waitForURL("**/dashboard/workspaces");
    await page.getByTestId("new-workspace-btn").click();
    await page.getByLabel("Workspace name").fill("Creator Studio");
    await page.getByLabel("Creator name").fill("Sam Creator");
    await page.getByLabel("Cadence note").fill("Mon & Thu mornings");
    await page.getByTestId("create-workspace-btn").click();

    await assertActiveCreatorWorkspace(page, "Creator Studio", "Sam Creator");

    // 3. Run #1 (with default workspace settings): render 2 clips
    await ingestAnalyzeAndRenderTopN(page, 2);

    // 4. Paid Dashboard prioritizes real work over history, without an empty queue
    await page.getByRole("link", { name: "Dashboard" }).click();
    await page.waitForURL("**/dashboard");
    await page.getByTestId("dashboard-projects-section").waitFor({ state: "visible" });
    await page.getByTestId("dashboard-secondary-section").waitFor({ state: "visible" });

    assert.equal(await page.getByTestId("dashboard-processing-queue").count(), 0);
    const approvalBox = await page.getByTestId("dashboard-projects-section").boundingBox();
    const secondaryBox = await page.getByTestId("dashboard-secondary-section").boundingBox();
    assert.ok(approvalBox && secondaryBox);
    assert.ok(
      approvalBox.y < secondaryBox.y,
      "Needs Approval must appear above secondary recent history/analytics"
    );

    // Review keeps the same dashboard navigation and selected workspace.
    const reviewNav = page.getByRole("navigation", { name: "Workspace navigation", exact: true });
    const reviewLink = reviewNav.getByRole("link", { name: "Review · Approval Board", exact: true });
    await reviewLink.click();
    await page.waitForURL("**/dashboard/board");
    await page.getByRole("heading", { name: "Operations Approval Board" }).waitFor();
    assert.equal(await reviewLink.getAttribute("aria-current", { timeout: 5_000 }), "page");
    assert.equal(await reviewNav.locator('[aria-current="page"]').count(), 1);
    await reviewNav.getByRole("link", { name: "Home · Dashboard" }).waitFor();
    await page.getByRole("button", { name: "Minimize sidebar" }).click();
    await page.getByRole("button", { name: "Expand sidebar" }).click();

    // The mobile drawer also stays part of Review, and closes on navigation.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole("button", { name: "Open workspace menu" }).click();
    const mobileReviewNav = page.getByRole("navigation", { name: "Mobile workspace navigation", exact: true });
    assert.equal(await mobileReviewNav.getByRole("link", { name: "Review · Approval Board", exact: true }).getAttribute("aria-current"), "page");
    await mobileReviewNav.getByRole("link", { name: "Home · Dashboard" }).click();
    await page.waitForURL("**/dashboard");
    await page.getByRole("button", { name: "Open workspace menu" }).click();
    await mobileReviewNav.getByRole("link", { name: "Review · Approval Board", exact: true }).click();
    await page.waitForURL("**/dashboard/board");
    await page.getByRole("heading", { name: "Operations Approval Board" }).waitFor();
    await mobileReviewNav.waitFor({ state: "hidden" });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.setViewportSize({ width: 1280, height: 800 });

    // 5. Approval Board displays destination labels, excludes TikTok, and allows status transitions
    const destBannerText =
      (await page.getByTestId("board-destinations-banner").textContent()) ?? "";
    assert.match(destBannerText, /Creator Studio/);
    assert.match(destBannerText, /YouTube Shorts/);
    assert.match(destBannerText, /Instagram Reels/);
    assert.ok(!/Publish to TikTok/i.test(destBannerText));

    const readyGroup = page.getByTestId("board-group-ready");
    await readyGroup.waitFor({ state: "visible" });

    // Approval Board skeuomorphic chassis, wells, and desktop + 375px mobile zero-overflow
    await page.setViewportSize({ width: 1280, height: 800 });
    assert.ok(
      (await page.locator(".sv-root main .skeuo-chassis").count()) >= 2,
      "ApprovalBoardPage must render .skeuo-chassis sections"
    );
    assert.ok(
      (await page.locator(".sv-root main .skeuo-well").count()) >= 2,
      "ApprovalBoardPage must render .skeuo-well surfaces"
    );
    const desktopBoardOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    }));
    assert.ok(
      desktopBoardOverflow.scrollWidth <= desktopBoardOverflow.innerWidth,
      `Desktop ApprovalBoardPage horizontal overflow: ${JSON.stringify(desktopBoardOverflow)}`
    );

    await page.setViewportSize({ width: 375, height: 812 });
    const mobileBoardOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    }));
    assert.ok(
      mobileBoardOverflow.scrollWidth <= mobileBoardOverflow.innerWidth,
      `Mobile 375px ApprovalBoardPage horizontal overflow: ${JSON.stringify(mobileBoardOverflow)}`
    );
    await page.setViewportSize({ width: 1280, height: 800 });

    const firstClipCard = readyGroup.locator('[data-testid^="board-clip-"]').first();
    const clip1TestId = await firstClipCard.getAttribute("data-testid");
    assert.ok(clip1TestId);
    const clip1Id = clip1TestId.replace("board-clip-", "");

    const approvalSelect = page.getByTestId(`board-status-select-${clip1Id}`);
    for (const state of ["scheduled", "published"]) {
      assert.equal(await approvalSelect.locator(`option[value="${state}"]`).isDisabled(), true);
    }

    // Transition clip 1: Ready -> Needs Review -> Approved
    await page.getByTestId(`board-status-select-${clip1Id}`).selectOption("needs_review");
    await page
      .getByTestId("board-group-needs_review")
      .locator(`[data-testid="board-clip-${clip1Id}"]`)
      .waitFor({ state: "visible" });

    await page.getByTestId(`board-status-select-${clip1Id}`).selectOption("approved");
    await page
      .getByTestId("board-group-approved")
      .locator(`[data-testid="board-clip-${clip1Id}"]`)
      .waitFor({ state: "visible" });

    // 6. Open Unified Publishing modal on clip 1 -> side-by-side YT & IG copy + advisory times + lazy OAuth
    await page.getByTestId(`board-publish-btn-${clip1Id}`).click();
    await page.getByTestId("publish-modal").waitFor({ state: "visible" });
    await page.getByTestId("publish-panel-youtube").waitFor({ state: "visible" });
    await page.getByTestId("publish-panel-instagram").waitFor({ state: "visible" });
    assert.equal(await page.getByTestId("publish-panel-tiktok").count(), 0);

    // PublishClipModal skeuomorphic chassis, screws, :focus-visible, and 375px zero-overflow
    const publishHardware = await page.evaluate(() => {
      const modal = document.querySelector('[data-testid="publish-modal"]');
      return {
        hasChassis: Boolean(modal?.querySelector(".skeuo-chassis")),
        screwCount: modal?.querySelectorAll(".skeuo-screw").length ?? 0,
        wellCount: modal?.querySelectorAll(".skeuo-well").length ?? 0
      };
    });
    assert.equal(publishHardware.hasChassis, true, "PublishClipModal must render .skeuo-chassis");
    assert.equal(publishHardware.screwCount, 4, "PublishClipModal must render 4 corner screws");
    assert.ok(publishHardware.wellCount >= 4, "PublishClipModal must render .skeuo-well surfaces");

    await page.setViewportSize({ width: 375, height: 812 });
    const mobilePublishOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    }));
    assert.ok(
      mobilePublishOverflow.scrollWidth <= mobilePublishOverflow.innerWidth,
      `Mobile 375px PublishClipModal horizontal overflow: ${JSON.stringify(mobilePublishOverflow)}`
    );
    await page.setViewportSize({ width: 1280, height: 800 });

    const publishSubmitBtn = page.getByTestId("publish-submit-btn");
    await publishSubmitBtn.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    const publishSubmitFocus = await publishSubmitBtn.evaluate((el) => ({
      isActiveElement: document.activeElement === el,
      matchesFocusVisible: el.matches(":focus-visible"),
      boxShadow: window.getComputedStyle(el).boxShadow
    }));
    assert.equal(publishSubmitFocus.isActiveElement, true);
    assert.equal(publishSubmitFocus.matchesFocusVisible, true);
    assert.notEqual(
      publishSubmitFocus.boxShadow,
      "none",
      "Expected explicit :focus-visible box-shadow on Publish submit button"
    );

    // Advisory posting times displayed without overriding workspace schedule
    const advisoryText =
      (await page.getByTestId("advisory-posting-times").textContent()) ?? "";
    assert.match(advisoryText, /11:30 UTC/);
    assert.match(advisoryText, /16:00 UTC/);

    // Edit side-by-side copy
    await page.getByTestId("publish-youtube-title").fill("Sam Shorts Custom Title #Shorts");
    await page
      .getByTestId("publish-instagram-description")
      .fill("Custom IG Reels caption for Sam Creator.");

    // Press Publish BEFORE connecting -> triggers lazy OAuth prompt inside publish screen
    await page.getByTestId("publish-submit-btn").click();
    await page.getByTestId("lazy-oauth-prompt").waitFor({ state: "visible" });
    assert.equal(socialPublish.publishedPosts.length, 0);

    // Connect lazily to Creator Studio and complete publish for both YT + IG
    await page.getByTestId("lazy-oauth-connect-btn").click();
    await page.getByTestId("publish-modal").waitFor({ state: "detached" });

    await page
      .getByTestId("board-group-published")
      .locator(`[data-testid="board-clip-${clip1Id}"]`)
      .waitFor({ state: "visible" });
    assert.equal(await approvalSelect.isDisabled(), true);
    assert.equal(socialPublish.publishedPosts.length, 2);
    assert.ok(
      socialPublish.publishedPosts.every((p) => p.title.length > 0 && p.destinationLabel.length > 0)
    );

    // 7. Schedule clip 2 to Instagram Reels ONLY using advisory suggestion
    const clip2Card = page
      .getByTestId("board-group-ready")
      .locator('[data-testid^="board-clip-"]')
      .first();
    const clip2Id = (await clip2Card.getAttribute("data-testid"))!.replace(
      "board-clip-",
      ""
    );
    await page.getByTestId(`board-publish-btn-${clip2Id}`).click();
    await page.getByTestId("publish-modal").waitFor({ state: "visible" });
    await page.getByTestId("publish-toggle-youtube").uncheck();
    await page.getByTestId("publish-mode-schedule").click();
    await page.getByTestId("advisory-time-chip-16:00 UTC").click();
    await page.getByTestId("publish-submit-btn").click();
    await page.getByTestId("publish-modal").waitFor({ state: "detached" });

    await page
      .getByTestId("board-group-scheduled")
      .locator(`[data-testid="board-clip-${clip2Id}"]`)
      .waitFor({ state: "visible" });
    assert.equal(socialPublish.publishedPosts.length, 3);
    assert.equal(socialPublish.publishedPosts[2]?.platform, "instagram");

    // The publishing calendar reads this workspace's real publish jobs and reuses the schedule form.
    await page.goto(`${server.baseUrl}/app/calendar?view=month#calendar`, { waitUntil: "networkidle" });
    await page.waitForURL("**/dashboard/calendar?view=month#calendar");
    await page.getByRole("heading", { name: "Calendar", exact: true }).waitFor();

    // Open Social Scheduler from the sidebar shown on Brand Templates.
    await page.getByRole("link", { name: "Brand Templates", exact: true }).click();
    await page.waitForURL("**/dashboard/workspaces?view=templates");
    const desktopNav = page.getByRole("navigation", { name: "Workspace navigation", exact: true });
    const schedulerLink = desktopNav.getByRole("link", { name: "Social Scheduler", exact: true });
    assert.equal(await schedulerLink.getAttribute("href"), "/dashboard/calendar");
    await schedulerLink.click();
    await page.waitForURL("**/dashboard/calendar");
    await page.getByRole("heading", { name: "Calendar", exact: true }).waitFor();
    assert.equal(await schedulerLink.getAttribute("aria-current"), "page");
    assert.equal(await desktopNav.locator('[aria-current="page"]').count(), 1);

    // Mobile uses the same destination and closes the drawer after navigation.
    await page.setViewportSize({ width: 390, height: 950 });
    await page.getByRole("button", { name: "Open workspace menu" }).click();
    const mobileNav = page.getByRole("navigation", { name: "Mobile workspace navigation", exact: true });
    await mobileNav.getByRole("link", { name: "Brand Templates", exact: true }).click();
    await page.waitForURL("**/dashboard/workspaces?view=templates");
    await page.getByRole("button", { name: "Open workspace menu" }).click();
    await mobileNav.getByRole("link", { name: "Social Scheduler", exact: true }).click();
    await page.waitForURL("**/dashboard/calendar");
    await page.getByRole("heading", { name: "Calendar", exact: true }).waitFor();
    await mobileNav.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1440, height: 1100 });
    const month = page.locator(".sv-calendar-month h2");
    const initialMonth = await month.innerText();
    await page.getByRole("button", { name: "Next month" }).click();
    assert.notEqual(await month.innerText(), initialMonth);
    await page.getByRole("button", { name: "Previous month" }).click();
    assert.equal(await month.innerText(), initialMonth);
    await page.getByRole("button", { name: "Today", exact: true }).click();
    assert.equal(await month.innerText(), initialMonth);
    assert.equal(await page.locator('.sv-calendar-grid time[aria-current="date"]').count(), 1);
    await page.getByRole("button", { name: "Schedule post", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Choose a clip to schedule" });
    await picker.locator(".sv-calendar-picker button").first().click();
    await page.getByTestId("publish-schedule-input").waitFor();
    await page.getByTestId("publish-toggle-instagram").uncheck();
    const scheduledFor = new Date(Date.now() + 25 * 3_600_000).toISOString().slice(0, 16);
    await page.getByTestId("publish-schedule-input").fill(scheduledFor);
    const scheduledTitle = "How to find the hook in a long podcast";
    await page.getByTestId("publish-youtube-title").fill(scheduledTitle);
    await page.getByTestId("publish-submit-btn").click();
    await page.getByTestId("publish-modal").waitFor({ state: "detached" });
    await page.locator('.sv-calendar-grid .sv-calendar-post[data-state="scheduled"]').filter({ hasText: scheduledTitle }).waitFor();
    assert.equal(socialPublish.publishedPosts.length, 4);

    const previewDir = process.env.VIRALITY_CALENDAR_PREVIEW_DIR;
    await page.setViewportSize({ width: 1440, height: 1100 });
    if (previewDir) await page.screenshot({ path: join(previewDir, "virality-calendar-desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 320, height: 840 });
    await page.getByRole("region", { name: "Posts this month" }).getByText(scheduledTitle).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.setViewportSize({ width: 390, height: 950 });
    if (previewDir) await page.screenshot({ path: join(previewDir, "virality-calendar-mobile.png") });
    await page.getByRole("link", { name: "Upload local video" }).click();
    await page.waitForURL("**/dashboard/configure?source=upload");
    await page.getByLabel("Upload video file").waitFor({ state: "visible" });
    assert.equal(await page.getByLabel("Upload video file").evaluate((input) => input === document.activeElement), true);

    // 8. Run #2 and Run #3 with unchanged defaults -> Auto-Generate proposal appears and requires explicit approval
    await ingestAnalyzeAndRenderTopN(page, 1);
    await ingestAnalyzeAndRenderTopN(page, 1);

    await page.getByTestId("review-board-link").click();
    await page.waitForURL("**/dashboard/board");
    const proposalBanner = page.getByTestId("auto-generate-proposal-banner");
    await proposalBanner.waitFor({ state: "visible" });

    // Confirm not silently enabled before clicking approve
    assert.equal(await page.getByTestId("auto-generate-active-badge").count(), 0);

    await page.getByTestId("approve-auto-generate-btn").click();
    await page.getByTestId("auto-generate-active-badge").waitFor({ state: "visible" });
  } finally {
    await context.close();
    await server.close();
  }
}
