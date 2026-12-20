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
  await page.waitForURL((url) => url.pathname === "/dashboard");
}

export async function runWorkspacesE2e(browser: Browser): Promise<void> {
  const server = await startE2eServer();
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    await signupAndVerify(page, server.baseUrl, "workspaces.e2e@example.com");

    // 1. Upgrade to Pro (max 3 workspaces)
    await page.getByRole("link", { name: "Billing" }).click();
    await page.waitForURL("**/dashboard/billing");
    await page.getByTestId("checkout-pro-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-current-plan-badge"]');
      return el?.textContent?.includes("Pro") ?? false;
    });

    // 2. Navigate to /dashboard/workspaces and verify 1/3 capacity + GLOSSARY-aligned eyebrow
    await page.getByRole("link", { name: "Workspaces", exact: true }).click();
    await page.waitForURL("**/dashboard/workspaces");
    await page.getByText("Workspace Management", { exact: true }).waitFor({ state: "visible" });
    assert.equal(
      await page.getByText("Workspace Management", { exact: true }).count(),
      1
    );
    assert.equal(
      (await page.getByTestId("workspace-capacity-badge").textContent())?.trim(),
      "1/3 workspaces"
    );

    // 3. Create Client Alpha workspace with distinct brand kit, enhancements, and schedule
    await page.getByTestId("new-workspace-btn").click();
    await page.getByLabel("Workspace name").fill("Client Alpha");
    await page.getByLabel("Creator name").fill("Alex Rivera");
    await page.getByLabel("Caption style").selectOption("high_contrast");
    await page.getByLabel("Default clip type").selectOption("topic_clips");
    await page.getByLabel("Framing / aspect ratio").selectOption("1:1");
    await page.getByLabel(/AI Music/).check();
    await page.getByLabel("Cadence note").fill("3 Shorts per week");
    await page.getByTestId("create-workspace-btn").click();

    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="workspace-capacity-badge"]');
      return el?.textContent?.includes("2/3 workspaces") ?? false;
    });

    // Identify Client Alpha from the shared workspace switcher
    const alphaId = await page.getByTestId("workspace-switcher").getAttribute("data-workspace-id");
    assert.ok(alphaId);

    // Connect YouTube & Instagram on Client Alpha
    await page.getByTestId(`connect-yt-${alphaId}`).click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="workspace-switcher-destinations"]');
      return el?.textContent?.includes("YT: @alex_rivera_shorts") ?? false;
    });
    await page.getByTestId(`connect-ig-${alphaId}`).click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="workspace-switcher-destinations"]');
      return el?.textContent?.includes("IG: @alex_rivera.reels") ?? false;
    });

    // Save two named presets on Client Alpha
    await page.getByLabel("Save current form settings as preset").fill("Deep Topic 1:1");
    await page.getByTestId("create-preset-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="workspace-presets-panel"]');
      return el?.textContent?.includes("Deep Topic 1:1") ?? false;
    });

    await page.getByLabel("Default clip type").selectOption("jokes_funny_moments");
    await page.getByLabel("Framing / aspect ratio").selectOption("9:16");
    await page.getByLabel("Save current form settings as preset").fill("Funny 9:16");
    await page.getByTestId("create-preset-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="workspace-presets-panel"]');
      return el?.textContent?.includes("Funny 9:16") ?? false;
    });

    // 4. Verify Configure prefills from Client Alpha and named preset selector updates immediately
    await page.getByRole("link", { name: "Configure" }).click();
    await page.waitForURL("**/dashboard/configure");

    const switcherTextOnConfig =
      (await page.getByTestId("workspace-switcher").textContent()) ?? "";
    assert.match(switcherTextOnConfig, /Client Alpha/);

    assert.equal(await page.getByLabel("1. Clip type").inputValue(), "topic_clips");
    assert.equal(await page.getByLabel("2. Aspect ratio").inputValue(), "1:1");

    // Select "Funny 9:16" preset -> prefills Configure immediately
    await page.getByText("Background video preset, saved presets, and settings", { exact: true }).click();
    const funnyOption = await page
      .locator('#configure-preset-select option', { hasText: "Funny 9:16" })
      .getAttribute("value");
    assert.ok(funnyOption, "Expected Funny 9:16 preset option");
    await page.getByTestId("configure-preset-select").selectOption(funnyOption);
    assert.equal(
      await page.getByLabel("1. Clip type").inputValue(),
      "jokes_funny_moments"
    );
    assert.equal(await page.getByLabel("2. Aspect ratio").inputValue(), "9:16");

    // Ingest a YouTube source into Client Alpha so Client Alpha has content
    await page
      .getByLabel("YouTube source URL")
      .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await page.getByRole("button", { name: "Load YouTube video" }).click();
    await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });

    // 5. Return to /dashboard/workspaces and run credential-safe Duplicate on Client Alpha
    await page.getByRole("link", { name: "Workspaces", exact: true }).click();
    await page.waitForURL("**/dashboard/workspaces");

    await page.getByTestId(`duplicate-ws-${alphaId}`).click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="workspace-capacity-badge"]');
      return el?.textContent?.includes("3/3 workspaces") ?? false;
    });

    const dupNotice =
      (await page.getByTestId("workspace-created-banner").textContent()) ?? "";
    assert.match(dupNotice, /2 preset\(s\) copied; social destinations are disconnected/);

    // Switch active workspace via WorkspaceSwitcher to the duplicate
    await page.getByRole("button", { name: /^Change workspace\. Current:/ }).click();
    const duplicate = page.getByRole("group", { name: "Choose a workspace" })
      .getByRole("button", { name: "Client Alpha (Copy)", exact: true });
    const dupOptionValue = await duplicate.getAttribute("data-workspace-id");
    assert.ok(dupOptionValue, "Expected Client Alpha (Copy) option in switcher");
    await duplicate.click();
    await page.getByRole("button", { name: "Change workspace. Current: Client Alpha (Copy)" })
      .waitFor({ state: "visible" });

    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="workspace-switcher-destinations"]');
      return el?.textContent?.includes("Destinations disconnected") ?? false;
    });

    const dupCardText =
      (await page.getByTestId(`workspace-card-${dupOptionValue}`).textContent()) ?? "";
    assert.match(dupCardText, /2 presets · 0 sources · 0 projects · 0 clips/);
    assert.match(dupCardText, /YouTube Shorts:\s*Disconnected/);
    assert.match(dupCardText, /Instagram Reels:\s*Disconnected/);

    // Original Client Alpha still retains its connected destinations & 1 source/project
    const alphaCardText =
      (await page.getByTestId(`workspace-card-${alphaId}`).textContent()) ?? "";
    assert.match(alphaCardText, /1 source · 1 project/);
    assert.match(alphaCardText, /@alex_rivera_shorts/);

    // 6. Pro 3-workspace limit blocks creating a 4th workspace
    await page.getByTestId("new-workspace-btn").click();
    await page.getByLabel("Workspace name").fill("Blocked Fourth");
    await page.getByTestId("create-workspace-btn").click();
    const limitBanner =
      (await page.getByTestId("workspaces-error-banner").textContent()) ?? "";
    assert.match(limitBanner, /3 workspaces \(3\/3 used\)/);

    // 7. Upgrade to Agency -> 3/10 workspaces & 3 included seats + 1 extra seat add-on
    await page
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Billing" })
      .click();
    await page.waitForURL("**/dashboard/billing");
    await page.getByTestId("checkout-agency-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-current-plan-badge"]');
      return el?.textContent?.includes("Agency") ?? false;
    });

    await page.getByRole("link", { name: "Workspaces", exact: true }).click();
    await page.waitForURL("**/dashboard/workspaces");
    assert.equal(
      (await page.getByTestId("workspace-capacity-badge").textContent())?.trim(),
      "3/10 workspaces"
    );
    assert.match(
      (await page.getByTestId("seat-capacity-badge").textContent()) ?? "",
      /1\/3 seats/
    );

    // Fill included seats (1 owner + 2 members = 3/3)
    await page.getByLabel("Member email", { exact: true }).fill("editor1@agency.com");
    await page.getByTestId("add-seat-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="seat-capacity-badge"]');
      return el?.textContent?.includes("2/3 seats") ?? false;
    });

    await page.getByLabel("Member email", { exact: true }).fill("editor2@agency.com");
    await page.getByTestId("add-seat-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="seat-capacity-badge"]');
      return el?.textContent?.includes("3/3 seats") ?? false;
    });

    // 4th seat blocked until +1 extra seat purchased
    await page.getByLabel("Member email", { exact: true }).fill("editor3@agency.com");
    await page.getByTestId("add-seat-btn").click();
    const seatErr =
      (await page.getByTestId("workspaces-error-banner").textContent()) ?? "";
    assert.match(seatErr, /All 3 seats on Agency are in use/);

    await page.getByTestId("buy-extra-seat-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="seat-capacity-badge"]');
      return el?.textContent?.includes("3/4 seats") ?? false;
    });

    await page.getByLabel("Member email", { exact: true }).fill("editor3@agency.com");
    await page.getByTestId("add-seat-btn").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="seat-capacity-badge"]');
      return el?.textContent?.includes("4/4 seats") ?? false;
    });

    // Skeuomorphic studio surfaces, tabular capacity readouts, LED indicators, :focus-visible, and desktop + 375px mobile overflow
    const workspacesSkeuoCheck = await page.evaluate(() => {
      const root = document.querySelector(".sv-root");
      const capacityCards = Array.from(
        document.querySelectorAll('[data-testid="workspaces-capacity-panel"] > section')
      );
      const workspaceCards = Array.from(
        document.querySelectorAll('[data-testid="workspaces-list-section"] > article')
      );
      const presetsPanel = document.querySelector('[data-testid="workspace-presets-panel"]');
      const deletionPanel = document.querySelector('[data-testid="account-deletion-section"]');
      const editorForm = document.querySelector('[data-testid="workspace-editor-form"]');
      const allChassisValid =
        capacityCards.length === 2 &&
        capacityCards.every((el) => el.classList.contains("skeuo-chassis")) &&
        workspaceCards.length >= 3 &&
        workspaceCards.every((el) => el.classList.contains("skeuo-chassis")) &&
        Boolean(presetsPanel?.classList.contains("skeuo-chassis")) &&
        Boolean(deletionPanel?.classList.contains("skeuo-chassis")) &&
        Boolean(editorForm?.closest(".skeuo-chassis"));

      const wellCount = document.querySelectorAll(".sv-root .skeuo-well").length;
      const ledCount = document.querySelectorAll(".sv-root .skeuo-led").length;

      const tabularSelectors = [
        '[data-testid="workspace-capacity-badge"]',
        '[data-testid="seat-capacity-badge"]'
      ];
      const nonTabular = tabularSelectors.filter((sel) => {
        const el = document.querySelector(sel);
        return !el || !getComputedStyle(el).fontVariantNumeric.includes("tabular-nums");
      });

      return {
        hasSvRoot: Boolean(root),
        allChassisValid,
        wellCount,
        ledCount,
        nonTabular,
        desktopScrollWidth: document.documentElement.scrollWidth,
        desktopInnerWidth: window.innerWidth
      };
    });
    assert.equal(workspacesSkeuoCheck.hasSvRoot, true);
    assert.equal(
      workspacesSkeuoCheck.allChassisValid,
      true,
      "Expected .skeuo-chassis on capacity, seat, workspace, editor, presets, and deletion panels"
    );
    assert.ok(
      workspacesSkeuoCheck.wellCount >= 6,
      `Expected recessed .skeuo-well surfaces on /dashboard/workspaces, got ${workspacesSkeuoCheck.wellCount}`
    );
    assert.ok(
      workspacesSkeuoCheck.ledCount >= 2,
      `Expected status LED indicators (.skeuo-led) on /dashboard/workspaces, got ${workspacesSkeuoCheck.ledCount}`
    );
    assert.deepEqual(
      workspacesSkeuoCheck.nonTabular,
      [],
      `Expected tabular-nums on workspace/seat capacity badges: ${workspacesSkeuoCheck.nonTabular.join(", ")}`
    );
    assert.ok(
      workspacesSkeuoCheck.desktopScrollWidth <= workspacesSkeuoCheck.desktopInnerWidth,
      `Desktop overflow on /dashboard/workspaces: ${workspacesSkeuoCheck.desktopScrollWidth} > ${workspacesSkeuoCheck.desktopInnerWidth}`
    );

    const seatEmailInput = page.getByLabel("Member email", { exact: true });
    await seatEmailInput.focus();
    const seatEmailFocus = await seatEmailInput.evaluate((el) => ({
      matchesFocusVisible: el.matches(":focus-visible"),
      boxShadow: window.getComputedStyle(el).boxShadow
    }));
    assert.equal(seatEmailFocus.matchesFocusVisible, true);
    assert.notEqual(
      seatEmailFocus.boxShadow,
      "none",
      "Expected explicit :focus-visible box-shadow on Member email input"
    );

    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const addSeatBtn = page.getByTestId("add-seat-btn");
    const addSeatBtnFocus = await addSeatBtn.evaluate((el) => ({
      isActiveElement: document.activeElement === el,
      matchesFocusVisible: el.matches(":focus-visible"),
      boxShadow: window.getComputedStyle(el).boxShadow
    }));
    assert.equal(addSeatBtnFocus.isActiveElement, true);
    assert.equal(addSeatBtnFocus.matchesFocusVisible, true);
    assert.notEqual(
      addSeatBtnFocus.boxShadow,
      "none",
      "Expected explicit :focus-visible box-shadow on add-seat-btn"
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
      `375px mobile overflow on /dashboard/workspaces: ${JSON.stringify(mobileOverflow)}`
    );
  } finally {
    await context.close();
    await server.close();
  }
}
