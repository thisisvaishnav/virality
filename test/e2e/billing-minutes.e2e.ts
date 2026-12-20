import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import { openCompletedClips, getBearerHeaders, startE2eServer } from "./harness.js";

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

async function checkUnavailableProviders(browser: Browser): Promise<void> {
  const server = await startE2eServer({ env: { NODE_ENV: "production" } });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await signupAndVerify(page, server.baseUrl, "billing-disabled.e2e@example.com");

    await page.goto(`${server.baseUrl}/dashboard/billing`);
    await page.getByText("Billing purchases are unavailable.", { exact: false }).waitFor();
    assert.ok(await page.getByTestId("checkout-pro-btn").isDisabled());
    assert.ok(await page.getByTestId("checkout-agency-btn").isDisabled());

    await page.goto(`${server.baseUrl}/dashboard/calendar`);
    await page.getByText("Social scheduling is unavailable.", { exact: false }).waitFor();
    assert.ok(await page.getByRole("button", { name: "Schedule post" }).isDisabled());

    await page.goto(`${server.baseUrl}/dashboard/board`);
    await page.getByText("Social publishing is unavailable.", { exact: false }).waitFor();

    await page.goto(`${server.baseUrl}/dashboard/workspaces`);
    const destination = page.locator('[data-testid^="connect-yt-"]').first();
    await destination.waitFor();
    assert.ok(await destination.isDisabled());
  } finally {
    await context.close();
    await server.close();
  }
}

export async function runBillingMinutesE2e(browser: Browser): Promise<void> {
  await checkUnavailableProviders(browser);
  const server = await startE2eServer();
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    await signupAndVerify(page, server.baseUrl, "billing.e2e@example.com");

    // 1. Out-of-minutes modal when 45-min video exceeds 10-min Free Trial balance
    await page.getByRole("link", { name: "Add video & configure" }).click();
    await page.waitForURL("**/dashboard/configure");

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
    assert.equal(await page.getByTestId("oom-member-notice").count(), 0);
    assert.equal(await page.getByTestId("oom-upgrade-btn").isDisabled(), false);
    const trimCardText = (await page.getByTestId("oom-option-trim").textContent()) ?? "";
    assert.match(trimCardText, /Least-expensive option/i);

    // Apply trim (0..600s = 10 min) and generate clips within balance
    await page.getByTestId("oom-trim-btn").click();
    await modal.waitFor({ state: "hidden" });

    await page.getByTestId("generate-clips-btn").click();
    await openCompletedClips(page);
    const projectUrl = new URL(page.url());
    const projectId = projectUrl.pathname.split("/").pop()!;

    // Return to Configure -> cached transcript reuse shows 10 min reused, 0 newly billed
    await page.getByRole("link", { name: "Adjust settings in Configure" }).click();
    await page.waitForURL(`**/dashboard/configure?projectId=${projectId}`);
    await page.getByTestId("configure-more-options").locator("summary").click();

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

    // 2. Visit /dashboard/billing -> test 20%-off Annual toggle, Pro Annual, Agency, Extra Seats, Top-ups, and Ledger
    await page.getByRole("link", { name: "Billing" }).click();
    await page.waitForURL("**/dashboard/billing");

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

    // Skeuomorphic studio surface, tabular numerals/ledger, :focus-visible, and desktop + 375px mobile layout checks
    const billingSkeuoCheck = await page.evaluate(() => {
      const root = document.querySelector(".sv-root");
      const chassisIds = [
        "billing-balance-card",
        "billing-plans-section",
        "billing-topups-section",
        "billing-seats-section",
        "billing-ledger-section"
      ];
      const missingChassis = chassisIds.filter((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        return !el || !el.classList.contains("skeuo-chassis");
      });
      const wellCount = document.querySelectorAll(".sv-root .skeuo-well").length;
      const ledgerTable = document.querySelector('[data-testid="minute-ledger-table"]');
      const ledgerIsSkeuoTable = Boolean(
        ledgerTable?.closest(".sv-table-wrap.skeuo-well") &&
          ledgerTable.classList.contains("sv-table")
      );
      const tabularSelectors = [
        '[data-testid="billing-total-remaining"]',
        '[data-testid="billing-pro-price"]',
        '[data-testid="billing-agency-price"]',
        '[data-testid="minute-ledger-table"] tbody td:nth-child(3)'
      ];
      const nonTabular = tabularSelectors.filter((sel) => {
        const el = document.querySelector(sel);
        return !el || !getComputedStyle(el).fontVariantNumeric.includes("tabular-nums");
      });
      return {
        hasSvRoot: Boolean(root),
        missingChassis,
        wellCount,
        ledgerIsSkeuoTable,
        nonTabular,
        desktopScrollWidth: document.documentElement.scrollWidth,
        desktopInnerWidth: window.innerWidth
      };
    });
    assert.equal(billingSkeuoCheck.hasSvRoot, true);
    assert.deepEqual(
      billingSkeuoCheck.missingChassis,
      [],
      `Expected skeuo-chassis on all billing sections: ${billingSkeuoCheck.missingChassis.join(", ")}`
    );
    assert.ok(
      billingSkeuoCheck.wellCount >= 5,
      `Expected recessed .skeuo-well surfaces on /dashboard/billing, got ${billingSkeuoCheck.wellCount}`
    );
    assert.equal(
      billingSkeuoCheck.ledgerIsSkeuoTable,
      true,
      "Expected minute-ledger-table to render inside .sv-table-wrap.skeuo-well with .sv-table"
    );
    assert.deepEqual(
      billingSkeuoCheck.nonTabular,
      [],
      `Expected tabular-nums on billing readouts and ledger delta: ${billingSkeuoCheck.nonTabular.join(", ")}`
    );
    assert.ok(
      billingSkeuoCheck.desktopScrollWidth <= billingSkeuoCheck.desktopInnerWidth,
      `Desktop overflow on /dashboard/billing: ${billingSkeuoCheck.desktopScrollWidth} > ${billingSkeuoCheck.desktopInnerWidth}`
    );

    const addSeatsInput = page.getByLabel("Add seats");
    await addSeatsInput.focus();
    const seatsInputFocus = await addSeatsInput.evaluate((el) => ({
      matchesFocusVisible: el.matches(":focus-visible"),
      boxShadow: window.getComputedStyle(el).boxShadow
    }));
    assert.equal(seatsInputFocus.matchesFocusVisible, true);
    assert.notEqual(
      seatsInputFocus.boxShadow,
      "none",
      "Expected explicit :focus-visible box-shadow on Add seats input"
    );

    await page.keyboard.press("Tab");
    const addSeatsBtn = page.getByTestId("add-extra-seats-btn");
    const addSeatsBtnFocus = await addSeatsBtn.evaluate((el) => ({
      isActiveElement: document.activeElement === el,
      matchesFocusVisible: el.matches(":focus-visible"),
      boxShadow: window.getComputedStyle(el).boxShadow
    }));
    assert.equal(addSeatsBtnFocus.isActiveElement, true);
    assert.equal(addSeatsBtnFocus.matchesFocusVisible, true);
    assert.notEqual(
      addSeatsBtnFocus.boxShadow,
      "none",
      "Expected explicit :focus-visible box-shadow on add-extra-seats-btn"
    );

    const originalViewport = page.viewportSize() ?? { width: 1280, height: 720 };
    await page.setViewportSize({ width: 375, height: 812 });
    const mobileOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    }));
    await page.setViewportSize(originalViewport);
    assert.ok(
      mobileOverflow.scrollWidth <= mobileOverflow.innerWidth,
      `375px mobile overflow on /dashboard/billing: ${JSON.stringify(mobileOverflow)}`
    );

    // 3. Expand timeframe on existing project to 0..900s (15 min) -> charges ONLY 5 newly uncovered minutes
    await page.goto(`${server.baseUrl}/dashboard/configure?projectId=${projectId}`, {
      waitUntil: "networkidle"
    });
    await page.getByTestId("configure-more-options").locator("summary").click();
    await page.getByLabel("End (sec)").fill("900");
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="cost-cache-reuse-note"]');
      return el?.textContent?.includes("10 min reused · 5 newly billed min") ?? false;
    });

    await page.getByTestId("generate-clips-btn").click();
    await openCompletedClips(page, `**/dashboard/projects/${projectId}`);

    await page.getByRole("link", { name: "Billing" }).click();
    await page.waitForURL("**/dashboard/billing");
    assert.match(
      (await page.getByTestId("billing-total-remaining").textContent()) ?? "",
      /3,055 min/
    );

    // 4. Invited Member sees OutOfMinutesModal with Owner-only billing controls strictly disabled
    const memberEmail = "member.oom.e2e@example.com";
    const ownerHeaders = await getBearerHeaders(page);
    const inviteRes = await page.request.post(`${server.baseUrl}/api/workspaces/seats`, {
      headers: ownerHeaders,
      data: { email: memberEmail, name: "Taylor Member" }
    });
    assert.equal(inviteRes.status(), 201);

    const inviteOutboxRes = await page.request.get(
      `${server.baseUrl}/api/dev/outbox?to=${encodeURIComponent(memberEmail)}`
    );
    const inviteOutbox = (await inviteOutboxRes.json()) as { emails: SentEmail[] };
    const inviteEmail = [...inviteOutbox.emails]
      .reverse()
      .find((m) => m.kind === "team_invite");
    assert.equal(inviteEmail?.kind, "team_invite");
    if (inviteEmail?.kind !== "team_invite") {
      throw new Error("Expected team_invite email");
    }

    const memberContext = await browser.newContext();
    const memberPage = await memberContext.newPage();
    try {
      await memberPage.goto(`${server.baseUrl}${inviteEmail.inviteUrl}`, {
        waitUntil: "networkidle"
      });
      await memberPage.getByLabel("Create password").fill("member-password-123");
      await memberPage.getByTestId("accept-invite-submit").click();
      await memberPage.waitForURL((url) => url.pathname === "/dashboard");

      const memberHeaders = await getBearerHeaders(memberPage);
      const uploadRes = await memberPage.request.post(`${server.baseUrl}/api/sources/upload`, {
        headers: memberHeaders,
        data: {
          fileName: "agency-long-stream.mp4",
          mimeType: "video/mp4",
          sizeBytes: 102400,
          durationHintSec: 210000
        }
      });
      assert.equal(uploadRes.status(), 201);
      const uploadJson = (await uploadRes.json()) as { project: { id: string } };

      await memberPage.goto(
        `${server.baseUrl}/dashboard/configure?projectId=${uploadJson.project.id}`,
        { waitUntil: "networkidle" }
      );
      await memberPage.getByTestId("generate-clips-btn").click();
      const memberModal = memberPage.getByTestId("out-of-minutes-modal");
      await memberModal.waitFor({ state: "visible" });

      await memberModal.getByTestId("oom-member-notice").waitFor({ state: "visible" });
      await memberModal.getByTestId("oom-option-topup").waitFor({ state: "visible" });
      await memberModal.getByTestId("oom-option-upgrade").waitFor({ state: "visible" });

      assert.equal(await memberModal.getByTestId("oom-trim-btn").isDisabled(), false);
      assert.equal(await memberModal.getByTestId("oom-topup-btn").isDisabled(), true);
      assert.equal(await memberModal.getByTestId("oom-upgrade-btn").isDisabled(), true);
      assert.match(
        (await memberModal.getByTestId("oom-topup-btn").textContent()) ?? "",
        /Account Owner required/
      );
      assert.match(
        (await memberModal.getByTestId("oom-upgrade-btn").textContent()) ?? "",
        /Account Owner required/
      );
      assert.equal(await memberModal.locator('[role="tablist"]').count(), 0);

      // Member can still apply $0 trim timeframe
      await memberModal.getByTestId("oom-trim-btn").click();
      await memberModal.waitFor({ state: "hidden" });
    } finally {
      await memberContext.close();
    }
  } finally {
    await context.close();
    await server.close();
  }
}
