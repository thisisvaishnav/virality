import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import { MutableClock } from "../../src/server/adapters/stubs.js";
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

export async function runFreeTrialE2e(browser: Browser): Promise<void> {
  const clock = new MutableClock("2026-07-01T10:00:00.000Z");
  const server = await startE2eServer({ clock });
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    const trialEmail = "trial.e2e@example.com";
    await signupAndVerify(page, server.baseUrl, trialEmail);

    // Slim persistent plan banner explains 24h trial expiry
    const planBanner = page.getByTestId("plan-banner");
    await planBanner.waitFor({ state: "visible" });
    assert.match((await planBanner.textContent()) ?? "", /24h trial expiry/i);

    await page.getByRole("link", { name: "Add video & configure" }).click();
    await page.waitForURL("**/app/configure");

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
    await page.waitForURL("**/app/projects/**");

    const projectUrl = page.url();
    const projectId = projectUrl.split("/app/projects/")[1]!;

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

    await page.getByTestId("unlock-advanced-crop-btn").click();
    await paywall.waitFor({ state: "visible" });
    assert.equal(await paywall.getAttribute("data-paywall-feature"), "edit");
    await page.getByTestId("paywall-close-btn").click();
    await paywall.waitFor({ state: "hidden" });

    // Download 720p watermarked clip via API href -> triggers trial_clip_downloaded
    const dlHref = await page
      .getByTestId("editor-download-clip-btn")
      .getAttribute("href");
    assert.ok(dlHref);
    const dlRes = await page.request.get(`${server.baseUrl}${dlHref}`);
    assert.equal(dlRes.status(), 200);
    assert.equal(dlRes.headers()["x-virality-resolution"], "720p");
    assert.equal(dlRes.headers()["x-virality-watermarked"], "true");

    // Clicking Upgrade in PlanBanner tracks upgrade_clicked
    await page.getByTestId("plan-banner-upgrade-btn").click();
    await page.waitForURL("**/app/billing");

    // Verify analytics events recorded
    const trackedEvents = server.instance.services.db
      .prepare(`SELECT event_name FROM analytics_events`)
      .all() as Array<{ event_name: string }>;
    const eventNames = trackedEvents.map((e) => e.event_name);
    assert.ok(eventNames.includes("trial_clip_downloaded"));
    assert.ok(eventNames.includes("upgrade_clicked"));

    // 4. Sign out and try second signup from same browser device -> blocked by abuse guard
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL("**/login");

    await page.goto(`${server.baseUrl}/signup`, { waitUntil: "networkidle" });
    await page.getByLabel("Work email").fill("second.abuse@example.com");
    await page.getByLabel("Password").fill("super-secure-password");
    await page
      .getByRole("button", { name: "Create account & send verification" })
      .click();
    const signupErr = page.locator(".error-banner");
    await signupErr.waitFor({ state: "visible" });
    assert.match((await signupErr.textContent()) ?? "", /already been used/i);

    // 5. Log back in, advance clock by 24h -> expired project visible & locked, workspace creation open
    await page.goto(`${server.baseUrl}/login`, { waitUntil: "networkidle" });
    await page.getByLabel("Email").fill(trialEmail);
    await page.getByLabel("Password").fill("super-secure-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((url) => url.pathname === "/app");

    clock.advanceHours(24);

    await page.goto(`${server.baseUrl}/app`, { waitUntil: "networkidle" });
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
    await page.goto(`${server.baseUrl}/app/workspaces`, { waitUntil: "networkidle" });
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
