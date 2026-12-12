import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import {
  getBearerHeaders,
  signupAndVerifyOwner,
  startE2eServer
} from "./harness.js";

export async function runSeatAuthE2e(browser: Browser): Promise<void> {
  const server = await startE2eServer();
  const ownerContext = await browser.newContext();
  const memberContext = await browser.newContext();
  const ownerPage = await ownerContext.newPage();
  const memberPage = await memberContext.newPage();

  try {
    const ownerEmail = "agency.owner.e2e@example.com";
    const memberEmail = "teammate.e2e@example.com";

    // 1. Owner signs up, verifies, and upgrades to Agency
    await signupAndVerifyOwner(ownerPage, server.baseUrl, ownerEmail, {
      password: "owner-secure-password"
    });

    // Owner topbar shows Owner actor badge & Billing nav link
    assert.equal(
      (await ownerPage.getByTestId("actor-badge").textContent())?.trim(),
      "Owner"
    );
    await ownerPage
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Billing" })
      .click();
    await ownerPage.waitForURL("**/dashboard/billing");
    await ownerPage.getByTestId("checkout-agency-btn").click();
    await ownerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-current-plan-badge"]');
      return el?.textContent?.includes("Agency") ?? false;
    });

    // 2. Owner goes to /dashboard/workspaces, invites teammate, tests resend & neutral 409 error
    await ownerPage.getByRole("link", { name: "Workspaces", exact: true }).click();
    await ownerPage.waitForURL("**/dashboard/workspaces");

    // Inviting owner's own email yields neutral conflict error
    await ownerPage.getByLabel("Member email", { exact: true }).fill(ownerEmail);
    await ownerPage.getByTestId("add-seat-btn").click();
    const conflictErr =
      (await ownerPage.getByTestId("workspaces-error-banner").textContent()) ?? "";
    assert.match(conflictErr, /Unable to send an invite to this email address/);

    // Invite Member
    await ownerPage.getByLabel("Member email", { exact: true }).fill(memberEmail);
    await ownerPage.getByLabel("Member name", { exact: true }).fill("Taylor Editor");
    await ownerPage.getByTestId("add-seat-btn").click();
    await ownerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="seat-capacity-badge"]');
      return el?.textContent?.includes("2/3 seats") ?? false;
    });

    const seatPanelText =
      (await ownerPage.getByTestId("workspaces-seat-panel").textContent()) ?? "";
    assert.match(seatPanelText, /Invited \(pending\)/);

    // Resend invite produces a fresh team_invite email in outbox
    await ownerPage.getByRole("button", { name: "Resend invite" }).click();
    await ownerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="workspace-created-banner"]');
      return el?.textContent?.includes("Resent invite") ?? false;
    });

    const inviteOutboxRes = await ownerPage.request.get(
      `${server.baseUrl}/api/dev/outbox?to=${encodeURIComponent(memberEmail)}`
    );
    const inviteOutbox = (await inviteOutboxRes.json()) as { emails: SentEmail[] };
    const inviteEmails = inviteOutbox.emails.filter((m) => m.kind === "team_invite");
    assert.equal(inviteEmails.length, 2, "Expected initial + resent team_invite emails");
    const latestInvite = inviteEmails[inviteEmails.length - 1]!;
    assert.equal(latestInvite.kind, "team_invite");
    if (latestInvite.kind !== "team_invite") {
      throw new Error("Expected team_invite");
    }

    // 3. Teammate opens invalid invite token -> sees error; wrong OAuth email rejected; valid invite activates Seat
    const assertSkeuoAndMobileNoOverflow = async (label: string) => {
      await memberPage.locator(".sv-root .skeuo-chassis").first().waitFor({ state: "visible" });
      const originalViewport = memberPage.viewportSize() ?? { width: 1280, height: 720 };
      await memberPage.setViewportSize({ width: 375, height: 812 });
      const overflow = await memberPage.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      }));
      await memberPage.setViewportSize(originalViewport);
      assert.ok(
        overflow.scrollWidth <= overflow.innerWidth,
        `${label} caused 375px mobile horizontal overflow: ${JSON.stringify(overflow)}`
      );
    };

    const invalidVerifyUrl = `${server.baseUrl}/auth/v1/verify?token=bad-token&type=invite&redirect_to=${encodeURIComponent(
      `${server.baseUrl}/accept-invite`
    )}`;
    await memberPage.goto(invalidVerifyUrl, { waitUntil: "networkidle" });
    await memberPage.getByRole("alert").waitFor({ state: "visible" });
    await assertSkeuoAndMobileNoOverflow("/accept-invite (error)");

    // Email mismatch rejected cleanly via Google OAuth
    server.gotrue.setNextOAuthUser({
      email: "wrong.person@example.com",
      name: "Wrong Person"
    });
    await memberPage.goto(`${server.baseUrl}/accept-invite`, { waitUntil: "networkidle" });
    await assertSkeuoAndMobileNoOverflow("/accept-invite (needs_auth)");
    await memberPage.getByTestId("accept-invite-google-btn").click();
    await memberPage.getByRole("alert").waitFor({ state: "visible" });
    await memberPage.getByRole("button", { name: "Try a different account" }).click();
    await memberPage.getByTestId("accept-invite-google-btn").waitFor({ state: "visible" });

    await memberPage.goto(`${server.baseUrl}${latestInvite.inviteUrl}`, {
      waitUntil: "networkidle"
    });
    await memberPage.getByTestId("accept-invite-form").waitFor({ state: "visible" });
    await assertSkeuoAndMobileNoOverflow("/accept-invite (ready)");
    assert.ok(
      (await memberPage.locator(".sv-root .skeuo-well").count()) >= 2,
      "/accept-invite form must render recessed .skeuo-well inputs"
    );

    // Invited email is locked; set password >= 8 chars -> lands in /app with Member badge & no Billing nav link
    assert.equal(await memberPage.getByLabel("Invited email").inputValue(), memberEmail);
    await memberPage.getByLabel("Create password").fill("member-password-123");
    await memberPage.getByTestId("accept-invite-submit").click();
    await memberPage.waitForURL((url) => url.pathname === "/dashboard");

    const memberActorBadge =
      (await memberPage.getByTestId("actor-badge").textContent()) ?? "";
    assert.match(memberActorBadge, /Member/);
    assert.match(memberActorBadge, /Taylor Editor|teammate\.e2e@example\.com/);

    const billingNavCount = await memberPage
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Billing" })
      .count();
    assert.equal(billingNavCount, 0, "Billing nav link should be hidden for Members");

    // Member PlanBanner & mobile drawer also hide Billing and owner upgrade controls
    assert.match(
      (await memberPage.getByTestId("plan-banner").textContent()) ?? "",
      /Owner-managed billing/
    );
    assert.equal(await memberPage.getByTestId("plan-banner-upgrade-btn").count(), 0);
    await memberPage.getByTestId("header-minutes-badge").waitFor({ state: "visible" });
    await memberPage.setViewportSize({ width: 375, height: 812 });
    await memberPage.getByTestId("app-mobile-menu-btn").click();
    const memberDrawer = memberPage.getByTestId("app-mobile-drawer");
    await memberDrawer.waitFor({ state: "visible" });
    assert.equal(await memberDrawer.locator('a[href="/dashboard/billing"]').count(), 0);
    await memberPage.getByTestId("app-mobile-menu-btn").click();
    await memberPage.setViewportSize({ width: 1280, height: 720 });

    // Active Member visiting / and /pricing sees Identity dropdown without Billing
    await memberPage.goto(server.baseUrl, { waitUntil: "networkidle" });
    const activeMemberHeader = memberPage.locator("header");
    assert.equal(
      await activeMemberHeader.getByRole("link", { name: /Go to app/i }).getAttribute("href"),
      "/dashboard"
    );
    assert.equal(await activeMemberHeader.getByRole("link", { name: "Sign in" }).count(), 0);
    assert.equal(await activeMemberHeader.getByRole("link", { name: /Generate video/i }).count(), 0);
    await activeMemberHeader.getByTestId("public-identity-trigger").click();
    const activeMemberMenu = activeMemberHeader.getByRole("menu", { name: "Identity menu" });
    await activeMemberMenu.waitFor({ state: "visible" });
    await activeMemberMenu.locator(`[title="${memberEmail}"]`).waitFor({ state: "visible" });
    assert.equal(
      await activeMemberMenu.getByRole("menuitem", { name: "Dashboard" }).getAttribute("href"),
      "/dashboard"
    );
    assert.equal(
      await activeMemberMenu.getByRole("menuitem", { name: "Workspaces" }).getAttribute("href"),
      "/dashboard/workspaces"
    );
    assert.equal(
      await activeMemberMenu.getByRole("menuitem", { name: "Approval Board" }).getAttribute("href"),
      "/dashboard/board"
    );
    assert.equal(await activeMemberMenu.getByRole("menuitem", { name: "Billing" }).count(), 0);
    await activeMemberMenu.getByRole("menuitem", { name: "Sign out" }).waitFor({ state: "visible" });

    await memberPage.goto(`${server.baseUrl}/pricing`, { waitUntil: "networkidle" });
    await memberPage.locator("header").getByTestId("public-identity-trigger").click();
    const pricingMemberMenu = memberPage
      .locator("header")
      .getByRole("menu", { name: "Identity menu" });
    await pricingMemberMenu.waitFor({ state: "visible" });
    assert.equal(await pricingMemberMenu.getByRole("menuitem", { name: "Billing" }).count(), 0);
    await pricingMemberMenu.getByRole("menuitem", { name: "Dashboard" }).click();
    await memberPage.waitForURL((url) => url.pathname === "/dashboard");

    // Owner reloads Workspaces and sees Active status badge for teammate
    await ownerPage.reload({ waitUntil: "networkidle" });
    const updatedSeatPanel =
      (await ownerPage.getByTestId("workspaces-seat-panel").textContent()) ?? "";
    assert.match(updatedSeatPanel, /Active/);

    // 4. Owner creates Client Beta workspace; Member switches workspace independently
    const ownerSwitcher = ownerPage.getByTestId("workspace-switcher");
    const ownerDefaultWsId = await ownerSwitcher.getAttribute("data-workspace-id");
    assert.ok(ownerDefaultWsId);
    await ownerPage.getByTestId("new-workspace-btn").click();
    await ownerPage.getByLabel("Workspace name").fill("Client Beta");
    await ownerPage.getByLabel("Creator name").fill("Beta Creator");
    await ownerPage.getByTestId("create-workspace-btn").click();
    await ownerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="workspace-capacity-badge"]');
      return el?.textContent?.includes("2/10 workspaces") ?? false;
    });
    const betaWsId = await ownerSwitcher.getAttribute("data-workspace-id");
    assert.ok(betaWsId);
    assert.notEqual(betaWsId, ownerDefaultWsId);

    // Owner switches back to default workspace
    await ownerSwitcher.getByRole("button", { name: /^Change workspace\. Current:/ }).click();
    await ownerPage.getByRole("group", { name: "Choose a workspace" })
      .locator(`button[data-workspace-id="${ownerDefaultWsId}"]`).click();
    await ownerSwitcher.locator('button[aria-label="Change workspace. Current: Default Workspace"]')
      .waitFor({ state: "visible" });

    // Member switches to Client Beta independently without changing Owner's active workspace
    await memberPage.reload({ waitUntil: "networkidle" });
    await memberPage.getByRole("button", { name: /^Change workspace\. Current:/ }).click();
    await memberPage.getByRole("group", { name: "Choose a workspace" })
      .getByRole("button", { name: "Client Beta", exact: true }).click();
    await memberPage.getByRole("button", { name: "Change workspace. Current: Client Beta" })
      .waitFor({ state: "visible" });

    await ownerPage.reload({ waitUntil: "networkidle" });
    assert.equal(
      await ownerSwitcher.getAttribute("data-workspace-id"),
      ownerDefaultWsId,
      "Member switching workspace must not mutate Owner's active workspace"
    );

    // Member visits /dashboard/workspaces: Owner-only controls & teammate roster hidden + clear note displayed
    await memberPage.getByRole("link", { name: "Workspaces", exact: true }).click();
    await memberPage.waitForURL("**/dashboard/workspaces");
    const memberSeatPanel =
      (await memberPage.getByTestId("workspaces-seat-panel").textContent()) ?? "";
    assert.match(
      memberSeatPanel,
      /Account owner controls billing, seats, and workspace deletion\./
    );
    assert.doesNotMatch(memberSeatPanel, new RegExp(ownerEmail));
    assert.doesNotMatch(memberSeatPanel, new RegExp(memberEmail));
    assert.equal(await memberPage.getByTestId("seat-capacity-badge").count(), 0);
    assert.equal(await memberPage.getByTestId("add-seat-btn").count(), 0);
    assert.equal(await memberPage.getByTestId("buy-extra-seat-btn").count(), 0);
    assert.equal(await memberPage.getByRole("button", { name: "Remove" }).count(), 0);
    assert.equal(await memberPage.getByTestId(`delete-ws-${betaWsId}`).count(), 0);

    // Member connects YouTube on Client Beta -> Owner gets social_connection_alert email
    await memberPage.getByTestId(`connect-yt-${betaWsId}`).click();
    await memberPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="workspace-switcher-destinations"]');
      return el?.textContent?.includes("YT: @beta_creator_shorts") ?? false;
    });

    const ownerOutboxRes = await ownerPage.request.get(
      `${server.baseUrl}/api/dev/outbox?to=${encodeURIComponent(ownerEmail)}`
    );
    const ownerOutbox = (await ownerOutboxRes.json()) as { emails: SentEmail[] };
    const socialAlert = ownerOutbox.emails.find(
      (m) =>
        m.kind === "social_connection_alert" &&
        m.workspaceId === betaWsId &&
        m.actorEmail === memberEmail &&
        m.action === "connected"
    );
    assert.ok(socialAlert, "Expected Owner to receive social_connection_alert email");

    // Member is blocked from Owner-only APIs (403) and sees friendly guard on /dashboard/billing
    const memberHeaders = await getBearerHeaders(memberPage);
    const forbiddenDeleteRes = await memberPage.request.delete(
      `${server.baseUrl}/api/workspaces/${encodeURIComponent(betaWsId)}`,
      { headers: memberHeaders }
    );
    assert.equal(forbiddenDeleteRes.status(), 403);

    const forbiddenSeatRes = await memberPage.request.post(
      `${server.baseUrl}/api/workspaces/seats`,
      { headers: memberHeaders, data: { email: "another@example.com" } }
    );
    assert.equal(forbiddenSeatRes.status(), 403);

    await memberPage.goto(`${server.baseUrl}/dashboard/billing`, { waitUntil: "networkidle" });
    await memberPage.getByTestId("billing-owner-only-guard").waitFor({ state: "visible" });

    // 5. Owner downgrades Agency -> Pro -> sees confirmation modal -> cancels, then confirms
    await ownerPage
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Billing" })
      .click();
    await ownerPage.waitForURL("**/dashboard/billing");

    await ownerPage.getByTestId("checkout-pro-btn").click();
    const modal = ownerPage.getByTestId("downgrade-confirm-modal");
    await modal.waitFor({ state: "visible" });
    const modalText = (await modal.textContent()) ?? "";
    assert.match(modalText, /1 teammate will lose access/);
    assert.match(modalText, /suspended/i);
    assert.match(modalText, /restored/i);

    // Cancel keeps Agency
    await ownerPage.getByTestId("cancel-downgrade-btn").click();
    await modal.waitFor({ state: "hidden" });
    assert.match(
      (await ownerPage.getByTestId("billing-current-plan-badge").textContent()) ?? "",
      /Agency/
    );

    // Confirm downgrades to Pro
    await ownerPage.getByTestId("checkout-pro-btn").click();
    await modal.waitFor({ state: "visible" });
    await ownerPage.getByTestId("confirm-downgrade-btn").click();
    await modal.waitFor({ state: "hidden" });
    await ownerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-current-plan-badge"]');
      return el?.textContent?.includes("Pro") ?? false;
    });

    // Teammate's active session immediately receives 403 SEAT_SUSPENDED and renders suspended screen
    const meAfterDowngrade = await memberPage.request.get(`${server.baseUrl}/api/auth/me`, {
      headers: await getBearerHeaders(memberPage)
    });
    assert.equal(meAfterDowngrade.status(), 403);
    const meErrBody = (await meAfterDowngrade.json()) as { error?: { code?: string } };
    assert.equal(meErrBody.error?.code, "SEAT_SUSPENDED");

    await memberPage.goto(`${server.baseUrl}/dashboard/workspaces`, { waitUntil: "networkidle" });
    const suspendedScreen = memberPage.getByTestId("seat-suspended-screen");
    await suspendedScreen.waitFor({ state: "visible" });
    await assertSkeuoAndMobileNoOverflow("seat-suspended-screen");

    // Suspended Member visiting / sees Go to app + Identity dropdown with identityEmail, View seat status, Sign out
    await memberPage.goto(server.baseUrl, { waitUntil: "networkidle" });
    const suspendedHeader = memberPage.locator("header");
    assert.equal(
      await suspendedHeader.getByRole("link", { name: /Go to app/i }).getAttribute("href"),
      "/dashboard"
    );
    assert.equal(await suspendedHeader.getByRole("link", { name: "Sign in" }).count(), 0);
    assert.equal(await suspendedHeader.getByRole("link", { name: /Generate video/i }).count(), 0);

    // Mobile drawer also omits Sign in when suspended
    await memberPage.setViewportSize({ width: 375, height: 812 });
    const suspendedMobileToggle = suspendedHeader.getByRole("button", {
      name: /Open navigation menu/i
    });
    await suspendedMobileToggle.click();
    const suspendedMobileNav = memberPage.getByRole("navigation", { name: "Mobile navigation" });
    await suspendedMobileNav.waitFor({ state: "visible" });
    assert.equal(await suspendedMobileNav.getByRole("link", { name: "Sign in" }).count(), 0);
    await suspendedHeader.getByRole("button", { name: /Close navigation menu/i }).click();
    await memberPage.setViewportSize({ width: 1280, height: 720 });

    const suspendedTrigger = suspendedHeader.getByTestId("public-identity-trigger");
    await suspendedTrigger.waitFor({ state: "visible" });
    await suspendedTrigger.click();
    const suspendedMenu = suspendedHeader.getByRole("menu", { name: "Identity menu" });
    await suspendedMenu.waitFor({ state: "visible" });
    await suspendedMenu.locator(`[title="${memberEmail}"]`).waitFor({ state: "visible" });
    assert.ok((await suspendedMenu.textContent())?.includes(memberEmail));
    assert.equal(
      await suspendedMenu.getByRole("menuitem", { name: "View seat status" }).getAttribute("href"),
      "/dashboard"
    );
    assert.equal(await suspendedMenu.getByRole("separator").count(), 1);
    await suspendedMenu.getByRole("menuitem", { name: "Sign out" }).waitFor({ state: "visible" });
    assert.equal(await suspendedMenu.getByRole("menuitem", { name: "Dashboard" }).count(), 0);
    assert.equal(await suspendedMenu.getByRole("menuitem", { name: "Workspaces" }).count(), 0);
    assert.equal(await suspendedMenu.getByRole("menuitem", { name: "Approval Board" }).count(), 0);
    assert.equal(await suspendedMenu.getByRole("menuitem", { name: "Billing" }).count(), 0);

    // Clicking View seat status navigates to /app and shows suspended screen
    await suspendedMenu.getByRole("menuitem", { name: "View seat status" }).click();
    await memberPage.waitForURL((url) => url.pathname === "/dashboard");
    await memberPage.getByTestId("seat-suspended-screen").waitFor({ state: "visible" });

    // Returning to / and clicking Sign out clears Supabase session, stays on /, and restores signed-out header
    await memberPage.goto(server.baseUrl, { waitUntil: "networkidle" });
    await memberPage.locator("header").getByTestId("public-identity-trigger").click();
    await memberPage
      .locator("header")
      .getByRole("menu", { name: "Identity menu" })
      .getByRole("menuitem", { name: "Sign out" })
      .click();
    await memberPage.locator("header").getByRole("link", { name: "Sign in" }).waitFor({
      state: "visible"
    });
    assert.equal(new URL(memberPage.url()).pathname, "/");
    assert.equal(
      await memberPage.locator("header").getByRole("link", { name: "Sign in" }).getAttribute("href"),
      "/login"
    );
    assert.equal(
      await memberPage
        .locator("header")
        .getByRole("link", { name: /Generate video/i })
        .getAttribute("href"),
      "/signup"
    );
    assert.equal(await memberPage.locator("header").getByTestId("public-identity-trigger").count(), 0);
    const hasAccessTokenAfterSignOut = await memberPage.evaluate(() => {
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith("sb-") && key.endsWith("-auth-token")) {
          return true;
        }
      }
      return false;
    });
    assert.equal(hasAccessTokenAfterSignOut, false);
    await memberPage.goto(`${server.baseUrl}/dashboard/workspaces`, { waitUntil: "networkidle" });
    await memberPage.waitForURL((url) => url.pathname === "/login");

    // Owner sees Suspended seat on Workspaces
    await ownerPage.getByRole("link", { name: "Workspaces", exact: true }).click();
    await ownerPage.waitForURL("**/dashboard/workspaces");
    const suspendedSeatPanel =
      (await ownerPage.getByTestId("workspaces-seat-panel").textContent()) ?? "";
    assert.match(suspendedSeatPanel, /Suspended/);
    assert.match(
      (await ownerPage.getByTestId("seat-capacity-badge").textContent()) ?? "",
      /1\/1 seats/
    );

    // Owner re-upgrades to Agency -> teammate restored Active & can log back in
    await ownerPage
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Billing" })
      .click();
    await ownerPage.waitForURL("**/dashboard/billing");
    await ownerPage.getByTestId("checkout-agency-btn").click();
    await ownerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-current-plan-badge"]');
      return el?.textContent?.includes("Agency") ?? false;
    });

    await ownerPage.getByRole("link", { name: "Workspaces", exact: true }).click();
    await ownerPage.waitForURL("**/dashboard/workspaces");
    const restoredSeatPanel =
      (await ownerPage.getByTestId("workspaces-seat-panel").textContent()) ?? "";
    assert.match(restoredSeatPanel, /Active/);
    assert.doesNotMatch(restoredSeatPanel, /Suspended/);
    assert.match(
      (await ownerPage.getByTestId("seat-capacity-badge").textContent()) ?? "",
      /2\/3 seats/
    );

    await memberPage.goto(`${server.baseUrl}/login`, { waitUntil: "networkidle" });
    await memberPage.getByLabel("Email").fill(memberEmail);
    await memberPage.getByLabel("Password").fill("member-password-123");
    await memberPage.getByRole("button", { name: "Sign in" }).click();
    // Resume the workspace bookmark that led the signed-out member to sign in.
    await memberPage.waitForURL((url) => url.pathname === "/dashboard/workspaces");
    assert.match(
      (await memberPage.getByTestId("actor-badge").textContent()) ?? "",
      /Member/
    );
  } finally {
    await ownerContext.close();
    await memberContext.close();
    await server.close();
  }
}
