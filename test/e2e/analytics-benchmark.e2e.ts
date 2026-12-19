import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import {
  StubRenderAdapter,
  StubSocialPublishAdapter
} from "../../src/server/adapters/stubs.js";
import {
  ANALYTICS_EVENT_NAMES,
  type AnalyticsEventsResponseDto
} from "../../src/shared/types.js";
import { assertActiveCreatorWorkspace, openCompletedClips, getBearerHeaders, startE2eServer } from "./harness.js";

export async function runAnalyticsBenchmarkE2e(browser: Browser): Promise<void> {
  const render = new StubRenderAdapter();
  const socialPublish = new StubSocialPublishAdapter();
  const server = await startE2eServer({ render, socialPublish });
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    const targetUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const emailAddress = "analytics.e2e@example.com";

    // 1. Landing page -> paste YouTube URL -> landing_video_pasted
    await page.goto(server.baseUrl, { waitUntil: "networkidle" });
    await page.getByPlaceholder(/Paste a YouTube/i).first().fill(targetUrl);
    await page.getByRole("button", { name: "Continue", exact: true }).first().click();
    await page.waitForURL("**/signup**");

    // 2. Signup -> email verification -> email_verified + default workspace_created
    await page.getByLabel("Work email").fill(emailAddress);
    await page.getByLabel("Password").fill("super-secure-password");
    await page
      .getByRole("button", { name: "Create account & send verification" })
      .click();
    await page.getByTestId("verification-pending").waitFor({ state: "visible" });

    const outboxRes = await page.request.get(
      `${server.baseUrl}/api/dev/outbox?to=${encodeURIComponent(emailAddress)}`
    );
    const outboxJson = (await outboxRes.json()) as { emails: SentEmail[] };
    const verificationEmail = outboxJson.emails.find(
      (item) => item.kind === "verification"
    );
    assert.equal(verificationEmail?.kind, "verification");
    if (verificationEmail?.kind !== "verification") {
      throw new Error("Expected verification email");
    }

    await page.goto(`${server.baseUrl}${verificationEmail.verifyUrl}`, {
      waitUntil: "networkidle"
    });
    await page.waitForURL("**/dashboard/configure");

    // Wait for configure-context (configure_viewed) to settle
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="cost-remaining-balance"]');
      return Boolean(el?.textContent && !el.textContent.includes("Loading"));
    });

    // 3. Load pending YouTube source & generate -> generation_started
    await page.getByRole("button", { name: "Load YouTube video" }).click();
    await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });
    await page.getByTestId("generate-clips-btn").click();
    await openCompletedClips(page);

    // 4. Moment Review -> first_strong_moment_seen (primary activation metric)
    await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });

    const midFlowEventsRes = await page.request.get(
      `${server.baseUrl}/api/analytics/events`,
      { headers: await getBearerHeaders(page) }
    );
    assert.equal(midFlowEventsRes.status(), 200);
    const midFlowEvents =
      (await midFlowEventsRes.json()) as AnalyticsEventsResponseDto;
    assert.equal(midFlowEvents.summary.firstStrongMomentSeen, true);

    // 5. Render trial clips -> first_clip_rendered
    await page.getByTestId("generate-top-n-btn").click();
    await page.getByTestId("rendered-clips-section").waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const cards = Array.from(
        document.querySelectorAll('[data-testid^="clip-card-"]')
      );
      return (
        cards.length > 0 &&
        cards.every((c) => c.getAttribute("data-clip-status") === "ready")
      );
    });

    // 6. Download 720p watermarked trial clip -> trial_clip_downloaded (primary trial success)
    const dlHref = await page
      .locator('[data-testid^="download-clip-btn-"]')
      .first()
      .getAttribute("href");
    assert.ok(dlHref);
    const dlRes = await page.request.get(`${server.baseUrl}${dlHref}`, {
      headers: await getBearerHeaders(page)
    });
    assert.equal(dlRes.status(), 200);

    const postTrialEventsRes = await page.request.get(
      `${server.baseUrl}/api/analytics/events`,
      { headers: await getBearerHeaders(page) }
    );
    assert.equal(postTrialEventsRes.status(), 200);
    const postTrialEvents =
      (await postTrialEventsRes.json()) as AnalyticsEventsResponseDto;
    assert.equal(postTrialEvents.summary.trialClipDownloaded, true);

    // 7. Click Post (contextual paywall) -> click Upgrade -> upgrade_clicked -> /dashboard/billing
    await page.locator('[data-testid^="post-clip-btn-"]').first().click();
    await page.getByTestId("contextual-paywall").waitFor({ state: "visible" });
    await page.getByTestId("paywall-upgrade-btn").click();
    await page.waitForURL("**/dashboard/billing");

    // 8. Checkout Pro -> upgrade_completed
    await page.getByTestId("checkout-pro-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-current-plan-badge"]');
      return el?.textContent?.includes("Pro") ?? false;
    });

    // 9. Create client workspace -> workspace_created
    await page.getByRole("link", { name: "Workspaces", exact: true }).click();
    await page.waitForURL("**/dashboard/workspaces");
    await page.getByTestId("new-workspace-btn").click();
    await page.getByLabel("Workspace name").fill("Benchmark Client Studio");
    await page.getByLabel("Creator name").fill("Alex Benchmark");
    await page.getByTestId("create-workspace-btn").click();
    await assertActiveCreatorWorkspace(page, "Benchmark Client Studio", "Alex Benchmark");

    // 10. Generate & render in new client workspace, publish -> publish_clicked & publish_completed
    await page.goto(`${server.baseUrl}/dashboard/configure`, { waitUntil: "networkidle" });
    await page
      .getByLabel("YouTube source URL")
      .fill("https://www.youtube.com/watch?v=pub_bench_01");
    await page.getByRole("button", { name: "Load YouTube video" }).click();
    await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });
    await page.getByTestId("generate-clips-btn").click();
    await openCompletedClips(page);
    await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });

    const proProjectId = page.url().split("/dashboard/projects/")[1]!;

    await page.getByLabel("Top N:").fill("1");
    await page.getByTestId("generate-top-n-btn").click();
    await page.getByTestId("rendered-clips-section").waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const cards = Array.from(
        document.querySelectorAll('[data-testid^="clip-card-"]')
      );
      return (
        cards.length >= 1 &&
        cards.every((c) => c.getAttribute("data-clip-status") === "ready")
      );
    });

    await page.getByTestId("review-board-link").click();
    await page.waitForURL("**/dashboard/board");
    await page.locator('[data-testid^="board-publish-btn-"]').first().click();
    await page.getByTestId("publish-modal").waitFor({ state: "visible" });
    await page.getByTestId("publish-submit-btn").click();
    await page.getByTestId("lazy-oauth-prompt").waitFor({ state: "visible" });
    await page.getByTestId("lazy-oauth-connect-btn").click();
    await page.getByTestId("publish-modal").waitFor({ state: "detached" });

    // 11. Trigger controlled render failure -> processing_failed
    const headers = await getBearerHeaders(page);
    const momentsApiRes = await page.request.get(
      `${server.baseUrl}/api/projects/${proProjectId}/moments`,
      { headers }
    );
    const momentsApiBody = (await momentsApiRes.json()) as {
      moments: Array<{ id: string }>;
    };
    const clipsApiRes = await page.request.get(
      `${server.baseUrl}/api/projects/${proProjectId}/clips`,
      { headers }
    );
    const clipsApiBody = (await clipsApiRes.json()) as {
      clips: Array<{ momentId: string }>;
    };
    const renderedMomentIds = new Set(clipsApiBody.clips.map((c) => c.momentId));
    const failingMomentId = (
      momentsApiBody.moments.find((m) => !renderedMomentIds.has(m.id)) ??
      momentsApiBody.moments.at(-1)!
    ).id;
    render.failAlwaysForClip(failingMomentId);

    const failRenderRes = await page.request.post(
      `${server.baseUrl}/api/projects/${proProjectId}/render`,
      { headers, data: { momentIds: [failingMomentId] } }
    );
    assert.equal(failRenderRes.status(), 202);

    await page.goto(`${server.baseUrl}/dashboard/projects/${proProjectId}`, {
      waitUntil: "networkidle"
    });
    await page.waitForFunction(() => {
      const cards = Array.from(
        document.querySelectorAll('[data-testid^="clip-card-"]')
      );
      return cards.some((c) => c.getAttribute("data-clip-status") === "failed");
    });

    // 12. Verify all 13 analytics events via authenticated GET /api/analytics/events
    const finalEventsRes = await page.request.get(
      `${server.baseUrl}/api/analytics/events`,
      { headers }
    );
    assert.equal(finalEventsRes.status(), 200);
    const finalEvents =
      (await finalEventsRes.json()) as AnalyticsEventsResponseDto;

    assert.equal(finalEvents.summary.firstStrongMomentSeen, true);
    assert.equal(finalEvents.summary.trialClipDownloaded, true);
    for (const eventName of ANALYTICS_EVENT_NAMES) {
      assert.ok(
        finalEvents.summary.countsByEvent[eventName] >= 1,
        `Expected analytics event "${eventName}" to be recorded at least once`
      );
    }
  } finally {
    await context.close();
    await server.close();
  }
}
