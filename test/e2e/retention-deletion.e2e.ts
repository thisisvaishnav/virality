import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import {
  MutableClock,
  StubSocialPublishAdapter
} from "../../src/server/adapters/stubs.js";
import { openCompletedClips, startE2eServer } from "./harness.js";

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

export async function runRetentionDeletionE2e(browser: Browser): Promise<void> {
  // 1. Paid retention countdowns, clip/source/project deletion with confirmation, and published post preservation
  {
    const clock = new MutableClock("2026-08-01T12:00:00.000Z");
    const socialPublish = new StubSocialPublishAdapter(clock);
    const server = await startE2eServer({ clock, socialPublish });
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await signupAndVerify(page, server.baseUrl, "retention.e2e@example.com");

      // Upgrade to Pro
      await page.getByRole("link", { name: "Billing" }).click();
      await page.waitForURL("**/dashboard/billing");
      await page.getByTestId("checkout-pro-btn").click();
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="billing-current-plan-badge"]');
        return el?.textContent?.includes("Pro") ?? false;
      });

      // Ingest, analyze, render 2 clips
      await page.goto(`${server.baseUrl}/dashboard/configure`, { waitUntil: "networkidle" });
      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
      await page.getByRole("button", { name: "Load YouTube video" }).click();
      await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });

      await page.getByTestId("generate-clips-btn").click();
      await openCompletedClips(page);
      await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });

      const projectId = new URL(page.url()).pathname.split("/").pop()!;

      await page.getByLabel("Top N:").fill("2");
      await page.getByTestId("generate-top-n-btn").click();
      await page.getByTestId("rendered-clips-section").waitFor({ state: "visible" });

      await page.waitForFunction(() => {
        const cards = Array.from(document.querySelectorAll('[data-testid^="clip-card-"]'));
        return (
          cards.length === 2 &&
          cards.every((c) => c.getAttribute("data-clip-status") === "ready")
        );
      });

      // Verify 30d source and 90d clip countdowns on ProjectReviewPage
      const srcBadgeText =
        (await page.getByTestId("project-source-retention").textContent()) ?? "";
      const clipBadgeText =
        (await page.getByTestId("project-clip-retention").textContent()) ?? "";
      assert.match(srcBadgeText, /Source:\s*30d left/);
      assert.match(clipBadgeText, /Clips:\s*90d left/);

      const clipCards = page.locator('[data-testid^="clip-card-"]');
      const clip1Id = ((await clipCards.nth(0).getAttribute("data-testid")) ?? "").replace(
        "clip-card-",
        ""
      );
      const clip2Id = ((await clipCards.nth(1).getAttribute("data-testid")) ?? "").replace(
        "clip-card-",
        ""
      );
      assert.ok(clip1Id && clip2Id);

      assert.match(
        (await page.getByTestId(`clip-retention-${clip1Id}`).textContent()) ?? "",
        /90d left/
      );

      // Verify countdowns on DashboardPage
      await page.getByRole("link", { name: "Dashboard" }).click();
      await page.waitForURL("**/dashboard");
      const dashSourceBadge =
        (await page
          .getByTestId(`project-source-retention-${projectId}`)
          .first()
          .textContent()) ?? "";
      const dashClipBadge =
        (await page
          .getByTestId(`project-clip-retention-${projectId}`)
          .first()
          .textContent()) ?? "";
      assert.match(dashSourceBadge, /Source:\s*30d left/);
      assert.match(dashClipBadge, /Clips:\s*90d left/);

      // Go to Approval Board, verify countdowns, and publish Clip #1 to YT Shorts + IG Reels
      await page.getByTestId("dashboard-board-link").click();
      await page.waitForURL("**/dashboard/board");
      assert.match(
        (await page.getByTestId(`board-clip-retention-${clip1Id}`).textContent()) ?? "",
        /90d left/
      );

      await page.getByTestId(`board-publish-btn-${clip1Id}`).click();
      await page.getByTestId("publish-modal").waitFor({ state: "visible" });
      await page.getByTestId("publish-submit-btn").click();
      await page.getByTestId("lazy-oauth-prompt").waitFor({ state: "visible" });
      await page.getByTestId("lazy-oauth-connect-btn").click();
      await page.getByTestId("publish-modal").waitFor({ state: "detached" });

      assert.equal(socialPublish.publishedPosts.length, 2);
      const publishedSnapshot = structuredClone([...socialPublish.publishedPosts]);

      // Delete Clip #2 from Approval Board with explicit impact confirmation
      await page.getByTestId(`board-delete-clip-btn-${clip2Id}`).click();
      await page.getByTestId("delete-confirmation-modal").waitFor({ state: "visible" });
      const clipModalImpact =
        (await page.getByTestId("delete-impact-summary").textContent()) ?? "";
      const clipModalGuarantee =
        (await page.getByTestId("delete-published-guarantee").textContent()) ?? "";
      assert.match(clipModalImpact, /Rendered clip media file and caption tracks/i);
      assert.match(
        clipModalGuarantee,
        /YouTube Shorts or Instagram Reels posts that have already been published/i
      );

      await page.getByTestId("confirm-delete-btn").click();
      await page.getByTestId("delete-confirmation-modal").waitFor({ state: "detached" });
      await page.getByTestId(`board-clip-${clip2Id}`).waitFor({ state: "detached" });
      assert.equal(await page.getByTestId(`board-clip-${clip2Id}`).count(), 0);
      assert.equal(await page.getByTestId(`board-clip-${clip1Id}`).count(), 1);

      // Navigate to ProjectReviewPage and delete the Source asset with confirmation
      await page.goto(`${server.baseUrl}/dashboard/projects/${projectId}`, {
        waitUntil: "networkidle"
      });
      await page.getByTestId("delete-source-btn").click();
      await page.getByTestId("delete-confirmation-modal").waitFor({ state: "visible" });
      const srcModalImpact =
        (await page.getByTestId("delete-impact-summary").textContent()) ?? "";
      assert.match(srcModalImpact, /cached transcripts/i);
      await page.getByTestId("confirm-delete-btn").click();
      await page.getByTestId("delete-confirmation-modal").waitFor({ state: "detached" });

      await page.getByTestId("source-deleted-banner").waitFor({ state: "visible" });
      assert.equal(await page.getByTestId("delete-source-btn").count(), 0);

      // Navigate to DashboardPage and delete the entire project with confirmation
      await page.getByRole("link", { name: "Dashboard" }).click();
      await page.waitForURL("**/dashboard");
      await page.getByTestId(`dashboard-delete-project-${projectId}`).click();
      await page.getByTestId("delete-confirmation-modal").waitFor({ state: "visible" });

      // Verify skeuomorphic modal chassis, corner screws, and zero mobile overflow
      const modalHardware = await page.evaluate(() => {
        const modal = document.querySelector('[data-testid="delete-confirmation-modal"]');
        return {
          hasChassis: Boolean(modal?.querySelector(".skeuo-chassis")),
          screwCount: modal?.querySelectorAll(".skeuo-screw").length ?? 0
        };
      });
      assert.equal(modalHardware.hasChassis, true);
      assert.equal(modalHardware.screwCount, 4);

      await page.setViewportSize({ width: 375, height: 812 });
      const mobileModalOverflowX = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      assert.ok(
        mobileModalOverflowX <= 0,
        `Expected no horizontal overflow in delete modal on mobile, got ${mobileModalOverflowX}`
      );
      await page.getByTestId("cancel-delete-btn").click();
      await page.getByTestId("delete-confirmation-modal").waitFor({ state: "detached" });
      await page.setViewportSize({ width: 1280, height: 720 });

      await page.getByTestId(`dashboard-delete-project-${projectId}`).click();
      await page.getByTestId("delete-confirmation-modal").waitFor({ state: "visible" });

      const projImpact =
        (await page.getByTestId("delete-impact-summary").textContent()) ?? "";
      const projGuarantee =
        (await page.getByTestId("delete-published-guarantee").textContent()) ?? "";
      assert.match(projImpact, /source video reference and cached transcripts/i);
      assert.match(projImpact, /candidate moments, rendered clips/i);
      assert.match(projGuarantee, /Already-published social posts remain untouched/i);

      await page.getByTestId("confirm-delete-btn").click();
      await page.getByTestId("delete-confirmation-modal").waitFor({ state: "detached" });
      await page.getByTestId("dashboard-action-notice").waitFor({ state: "visible" });
      await page.getByTestId(`dashboard-recent-project-${projectId}`).waitFor({
        state: "detached"
      });

      assert.equal(await page.getByTestId(`dashboard-recent-project-${projectId}`).count(), 0);

      // Confirm Approval Board no longer lists the deleted project's clips, while published external posts are untouched!
      await page.getByTestId("dashboard-board-link").click();
      await page.waitForURL("**/dashboard/board");
      await page.getByTestId("board-empty-state").waitFor({ state: "visible" });
      assert.deepEqual([...socialPublish.publishedPosts], publishedSnapshot);

      // Verify /privacy surface (verified no-training state)
      await page.goto(`${server.baseUrl}/privacy`, { waitUntil: "networkidle" });
      const privacyText = (await page.locator("main").textContent()) ?? "";
      assert.match(privacyText, /24 hours/);
      assert.match(privacyText, /30 days/);
      assert.match(privacyText, /90 days/);
      assert.match(privacyText, /YouTube Shorts or Instagram Reels/);
      assert.match(privacyText, /Workspace isolation/i);
      assert.match(
        (await page.getByTestId("privacy-training-status").textContent()) ?? "",
        /Vendor-verified: No training/
      );
      assert.match(
        (await page.getByTestId("privacy-training-claim").textContent()) ?? "",
        /Never used for model training/
      );
    } finally {
      await context.close();
      await server.close();
    }
  }

  // 2. Verify /privacy suppresses verified no-training claim when noModelTraining is false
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
      await page.goto(`${server.baseUrl}/privacy`, { waitUntil: "networkidle" });
      assert.match(
        (await page.getByTestId("privacy-training-status").textContent()) ?? "",
        /Verification pending/
      );
      const claimText =
        (await page.getByTestId("privacy-training-claim").textContent()) ?? "";
      assert.equal(/Never used for model training/i.test(claimText), false);
      assert.match(claimText, /confirmed/i);
    } finally {
      await context.close();
      await server.close();
    }
  }
}
