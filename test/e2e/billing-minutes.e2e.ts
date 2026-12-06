import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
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

export async function runBillingMinutesE2e(browser: Browser): Promise<void> {
  const server = await startE2eServer();
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    await signupAndVerify(page, server.baseUrl, "billing.e2e@example.com");

    // 1. Out-of-minutes modal when 45-min video exceeds 10-min Free Trial balance
    await page.getByRole("link", { name: "Add video & configure" }).click();
    await page.waitForURL("**/app/configure");

    await page
      .getByLabel("YouTube source URL")
      .fill("https://www.youtube.com/watch?v=long_vid_001");
    await page.getByRole("button", { name: "Load YouTube video" }).click();
    await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });

    await page.getByTestId("generate-clips-btn").click();
    const modal = page.getByTestId("out-of-minutes-modal");
    await modal.waitFor({ state: "visible" });

    // All three structured routes are shown and Trim Timeframe ($0) is highlighted
    await page.getByTestId("oom-option-trim").waitFor({ state: "visible" });
    await page.getByTestId("oom-option-topup").waitFor({ state: "visible" });
    await page.getByTestId("oom-option-upgrade").waitFor({ state: "visible" });
    const trimCardText = (await page.getByTestId("oom-option-trim").textContent()) ?? "";
    assert.match(trimCardText, /Least-expensive option/i);

    // Apply trim (0..600s = 10 min) and generate clips within balance
    await page.getByTestId("oom-trim-btn").click();
    await modal.waitFor({ state: "hidden" });

    await page.getByTestId("generate-clips-btn").click();
    await page.waitForURL("**/app/projects/**");
    const projectUrl = new URL(page.url());
    const projectId = projectUrl.pathname.split("/").pop()!;

    // Return to Configure -> cached transcript reuse shows 10 min reused, 0 newly billed
    await page.getByRole("link", { name: "Adjust settings in Configure" }).click();
    await page.waitForURL(`**/app/configure?projectId=${projectId}`);

    const cacheNote = page.getByTestId("cost-cache-reuse-note");
    await cacheNote.waitFor({ state: "visible" });
    assert.match(
      (await cacheNote.textContent()) ?? "",
      /10 min reused · 0 newly billed min/
    );
    assert.match(
      (await page.getByTestId("cost-estimated-minutes").textContent()) ?? "",
      /0 processing min \(10 min cached\)/
    );

    // 2. Visit /app/billing -> test 20%-off Annual toggle, Pro Annual, Agency, Extra Seats, Top-ups, and Ledger
    await page.getByRole("link", { name: "Billing" }).click();
    await page.waitForURL("**/app/billing");

    await page.getByTestId("billing-interval-annual").click();
    assert.equal(
      (await page.getByTestId("billing-pro-price").textContent())?.trim(),
      "$31.20"
    );
    assert.equal(
      (await page.getByTestId("billing-agency-price").textContent())?.trim(),
      "$119.20"
    );

    // Checkout Pro Annual -> 300 monthly minutes (not 3,600)
    await page.getByTestId("checkout-pro-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-current-plan-badge"]');
      return el?.textContent?.includes("Pro · Annual (20% off)") ?? false;
    });
    assert.match(
      (await page.getByTestId("billing-total-remaining").textContent()) ?? "",
      /300 min/
    );

    // Upgrade to Agency Monthly -> 3,000 monthly minutes, 3 seats, then add 2 extra seats -> 5 seats
    await page.getByTestId("billing-interval-monthly").click();
    await page.getByTestId("checkout-agency-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-total-remaining"]');
      return el?.textContent?.includes("3,000 min") ?? false;
    });

    await page.getByLabel("Add seats").fill("2");
    await page.getByTestId("add-extra-seats-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-total-seats"]');
      return el?.textContent?.includes("5 seats") ?? false;
    });

    // Purchase 60-minute top-up pack -> 3,060 min total
    await page.getByTestId("buy-topup-topup_60").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-total-remaining"]');
      return el?.textContent?.includes("3,060 min") ?? false;
    });
    await page.getByTestId("purchased-topup-packs").waitFor({ state: "visible" });

    const ledgerText = (await page.getByTestId("minute-ledger-table").textContent()) ?? "";
    assert.match(ledgerText, /Monthly grant/);
    assert.match(ledgerText, /Top-up pack/);

    // 3. Expand timeframe on existing project to 0..900s (15 min) -> charges ONLY 5 newly uncovered minutes
    await page.goto(`${server.baseUrl}/app/configure?projectId=${projectId}`, {
      waitUntil: "networkidle"
    });
    await page.getByLabel("End (sec)").fill("900");
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="cost-cache-reuse-note"]');
      return el?.textContent?.includes("10 min reused · 5 newly billed min") ?? false;
    });

    await page.getByTestId("generate-clips-btn").click();
    await page.waitForURL(`**/app/projects/${projectId}`);

    await page.getByRole("link", { name: "Billing" }).click();
    await page.waitForURL("**/app/billing");
    assert.match(
      (await page.getByTestId("billing-total-remaining").textContent()) ?? "",
      /3,055 min/
    );
  } finally {
    await context.close();
    await server.close();
  }
}
