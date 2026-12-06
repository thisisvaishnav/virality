import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import { StubSocialPublishAdapter } from "../../src/server/adapters/stubs.js";
import { startE2eServer } from "./harness.js";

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

async function ingestAnalyzeAndRenderTopN(
  page: Page,
  topN: number
): Promise<void> {
  await page.goto(`${new URL(page.url()).origin}/app/configure`, {
    waitUntil: "networkidle"
  });
  await page
    .getByLabel("YouTube source URL")
    .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await page.getByRole("button", { name: "Load YouTube video" }).click();
  await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });

  await page.getByTestId("generate-clips-btn").click();
  await page.waitForURL("**/app/projects/**");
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
    await page.waitForURL("**/app/board");
    await page.getByTestId("board-destinations-banner").waitFor({ state: "visible" });

    await page.locator('[data-testid^="board-publish-btn-"]').first().click();
    const paywall = page.getByTestId("contextual-paywall");
    await paywall.waitFor({ state: "visible" });
    assert.equal(await paywall.getAttribute("data-paywall-feature"), "post");
    assert.equal(socialPublish.publishedPosts.length, 0);
    await page.getByTestId("paywall-close-btn").click();

    // 2. Upgrade to Pro and create a new client workspace "Creator Studio" (no social connections yet)
    await page.getByRole("link", { name: "Billing" }).click();
    await page.waitForURL("**/app/billing");
    await page.getByTestId("checkout-pro-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-current-plan-badge"]');
      return el?.textContent?.includes("Pro") ?? false;
    });

    await page.getByRole("link", { name: "Workspaces", exact: true }).click();
    await page.waitForURL("**/app/workspaces");
    await page.getByTestId("new-workspace-btn").click();
    await page.getByLabel("Workspace name").fill("Creator Studio");
    await page.getByLabel("Creator name").fill("Sam Creator");
    await page.getByLabel("Cadence note").fill("Mon & Thu mornings");
    await page.getByTestId("create-workspace-btn").click();

    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="workspace-switcher"]');
      return el?.textContent?.includes("Sam Creator") ?? false;
    });

    // 3. Run #1 (with default workspace settings): render 2 clips
    await ingestAnalyzeAndRenderTopN(page, 2);

    // 4. Paid Dashboard prioritizes Processing Queue & Needs Approval above secondary history/defaults
    await page.getByRole("link", { name: "Dashboard" }).click();
    await page.waitForURL("**/app");
    await page.getByTestId("dashboard-processing-queue").waitFor({ state: "visible" });
    await page.getByTestId("dashboard-projects-section").waitFor({ state: "visible" });
    await page.getByTestId("dashboard-secondary-section").waitFor({ state: "visible" });

    const queueBox = await page.getByTestId("dashboard-processing-queue").boundingBox();
    const approvalBox = await page.getByTestId("dashboard-projects-section").boundingBox();
    const secondaryBox = await page.getByTestId("dashboard-secondary-section").boundingBox();
    assert.ok(queueBox && approvalBox && secondaryBox);
    assert.ok(
      queueBox.y < secondaryBox.y && approvalBox.y < secondaryBox.y,
      "Processing Queue and Needs Approval must appear above secondary recent history/analytics"
    );

    // Quick link to Approval Board works
    await page.getByTestId("dashboard-board-link").click();
    await page.waitForURL("**/app/board");

    // 5. Approval Board displays destination labels, excludes TikTok, and allows status transitions
    const destBannerText =
      (await page.getByTestId("board-destinations-banner").textContent()) ?? "";
    assert.match(destBannerText, /Creator Studio/);
    assert.match(destBannerText, /YouTube Shorts/);
    assert.match(destBannerText, /Instagram Reels/);
    assert.ok(!/Publish to TikTok/i.test(destBannerText));

    const readyGroup = page.getByTestId("board-group-ready");
    await readyGroup.waitFor({ state: "visible" });
    const firstClipCard = readyGroup.locator('[data-testid^="board-clip-"]').first();
    const clip1TestId = await firstClipCard.getAttribute("data-testid");
    assert.ok(clip1TestId);
    const clip1Id = clip1TestId.replace("board-clip-", "");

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

    // 8. Run #2 and Run #3 with unchanged defaults -> Auto-Generate proposal appears and requires explicit approval
    await ingestAnalyzeAndRenderTopN(page, 1);
    await ingestAnalyzeAndRenderTopN(page, 1);

    await page.getByTestId("review-board-link").click();
    await page.waitForURL("**/app/board");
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
