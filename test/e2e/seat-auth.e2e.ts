import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import { startE2eServer } from "./harness.js";

async function signupAndVerifyOwner(
  page: Page,
  baseUrl: string,
  emailAddress: string
): Promise<void> {
  await page.goto(`${baseUrl}/signup`, { waitUntil: "networkidle" });
  await page.getByLabel("Work email").fill(emailAddress);
  await page.getByLabel("Password").fill("owner-secure-password");
  await page
    .getByRole("button", { name: "Create account & send verification" })
    .click();

  await page.getByTestId("verification-pending").waitFor({ state: "visible" });

  const outboxRes = await page.request.get(
    `${baseUrl}/api/dev/outbox?to=${encodeURIComponent(emailAddress)}`
  );
  const outboxJson = (await outboxRes.json()) as { emails: SentEmail[] };
  const email = outboxJson.emails.find((m) => m.kind === "verification");
  assert.equal(email?.kind, "verification");
  if (email?.kind !== "verification") {
    throw new Error("Expected verification email");
  }

  await page.goto(`${baseUrl}${email.verifyUrl}`, { waitUntil: "networkidle" });
  await page.waitForURL((url) => url.pathname === "/app");
}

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
    await signupAndVerifyOwner(ownerPage, server.baseUrl, ownerEmail);

    // Owner topbar shows Owner actor badge & Billing nav link
    assert.equal(
      (await ownerPage.getByTestId("actor-badge").textContent())?.trim(),
      "Owner"
    );
    await ownerPage
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Billing" })
      .click();
    await ownerPage.waitForURL("**/app/billing");
    await ownerPage.getByTestId("checkout-agency-btn").click();
    await ownerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-current-plan-badge"]');
      return el?.textContent?.includes("Agency") ?? false;
    });

    // 2. Owner goes to /app/workspaces, invites teammate, tests resend & neutral 409 error
    await ownerPage.getByRole("link", { name: "Workspaces", exact: true }).click();
    await ownerPage.waitForURL("**/app/workspaces");

    // Inviting owner's own email yields neutral conflict error
    await ownerPage.getByLabel("Team member email").fill(ownerEmail);
    await ownerPage.getByTestId("add-seat-btn").click();
    const conflictErr =
      (await ownerPage.getByTestId("workspaces-error-banner").textContent()) ?? "";
    assert.match(conflictErr, /Unable to send an invite to this email address/);

    // Invite teammate
    await ownerPage.getByLabel("Team member email").fill(memberEmail);
    await ownerPage.getByLabel("Team member name").fill("Taylor Editor");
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

    // 3. Teammate opens invalid token -> sees error; then opens latest invite URL
    await memberPage.goto(`${server.baseUrl}/accept-invite?token=bad-token`, {
      waitUntil: "networkidle"
    });
    await memberPage.getByRole("alert").waitFor({ state: "visible" });

    await memberPage.goto(`${server.baseUrl}${latestInvite.inviteUrl}`, {
      waitUntil: "networkidle"
    });
    await memberPage.getByTestId("accept-invite-form").waitFor({ state: "visible" });

    // Email mismatch rejected cleanly
    await memberPage.getByLabel("Invited email").fill("wrong.person@example.com");
    await memberPage.getByLabel("Create password").fill("member-password-123");
    await memberPage.getByTestId("accept-invite-submit").click();
    await memberPage.getByRole("alert").waitFor({ state: "visible" });

    // Correct invited email + password >= 8 chars -> lands in /app with Member badge & no Billing nav link
    await memberPage.getByLabel("Invited email").fill(memberEmail);
    await memberPage.getByLabel("Create password").fill("member-password-123");
    await memberPage.getByTestId("accept-invite-submit").click();
    await memberPage.waitForURL((url) => url.pathname === "/app");

    const memberActorBadge =
      (await memberPage.getByTestId("actor-badge").textContent()) ?? "";
    assert.match(memberActorBadge, /Member/);
    assert.match(memberActorBadge, /Taylor Editor|teammate\.e2e@example\.com/);

    const billingNavCount = await memberPage
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Billing" })
      .count();
    assert.equal(billingNavCount, 0, "Billing nav link should be hidden for Members");

    // Owner reloads Workspaces and sees Active status badge for teammate
    await ownerPage.reload({ waitUntil: "networkidle" });
    const updatedSeatPanel =
      (await ownerPage.getByTestId("workspaces-seat-panel").textContent()) ?? "";
    assert.match(updatedSeatPanel, /Active/);

    // 4. Owner creates Client Beta workspace; Member switches workspace independently
    const ownerDefaultWsId = await ownerPage.getByLabel("Active workspace").inputValue();
    await ownerPage.getByTestId("new-workspace-btn").click();
    await ownerPage.getByLabel("Workspace name").fill("Client Beta");
    await ownerPage.getByLabel("Creator name").fill("Beta Creator");
    await ownerPage.getByTestId("create-workspace-btn").click();
    await ownerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="workspace-capacity-badge"]');
      return el?.textContent?.includes("2/10 workspaces") ?? false;
    });
    const betaWsId = await ownerPage.getByLabel("Active workspace").inputValue();
    assert.notEqual(betaWsId, ownerDefaultWsId);

    // Owner switches back to default workspace
    await ownerPage.getByLabel("Active workspace").selectOption(ownerDefaultWsId);
    await ownerPage.waitForFunction((expectedId: string) => {
      const select = document.querySelector("#active-workspace-select") as HTMLSelectElement | null;
      return select?.value === expectedId;
    }, ownerDefaultWsId);

    // Member switches to Client Beta independently without changing Owner's active workspace
    await memberPage.reload({ waitUntil: "networkidle" });
    await memberPage.getByLabel("Active workspace").selectOption(betaWsId);
    await memberPage.waitForFunction((expectedId: string) => {
      const select = document.querySelector("#active-workspace-select") as HTMLSelectElement | null;
      return select?.value === expectedId;
    }, betaWsId);

    await ownerPage.reload({ waitUntil: "networkidle" });
    assert.equal(
      await ownerPage.getByLabel("Active workspace").inputValue(),
      ownerDefaultWsId,
      "Member switching workspace must not mutate Owner's active workspace"
    );

    // Member visits /app/workspaces: Owner-only controls & teammate roster hidden + clear note displayed
    await memberPage.getByRole("link", { name: "Workspaces", exact: true }).click();
    await memberPage.waitForURL("**/app/workspaces");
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

    // Member is blocked from Owner-only APIs (403) and sees friendly guard on /app/billing
    const forbiddenDeleteRes = await memberPage.request.delete(
      `${server.baseUrl}/api/workspaces/${encodeURIComponent(betaWsId)}`
    );
    assert.equal(forbiddenDeleteRes.status(), 403);

    const forbiddenSeatRes = await memberPage.request.post(
      `${server.baseUrl}/api/workspaces/seats`,
      { data: { email: "another@example.com" } }
    );
    assert.equal(forbiddenSeatRes.status(), 403);

    await memberPage.goto(`${server.baseUrl}/app/billing`, { waitUntil: "networkidle" });
    await memberPage.getByTestId("billing-owner-only-guard").waitFor({ state: "visible" });

    // 5. Owner downgrades Agency -> Pro -> sees confirmation modal -> cancels, then confirms
    await ownerPage
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Billing" })
      .click();
    await ownerPage.waitForURL("**/app/billing");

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

    // Teammate's active session is immediately revoked on next request / navigation
    const meAfterDowngrade = await memberPage.request.get(`${server.baseUrl}/api/auth/me`);
    assert.equal(meAfterDowngrade.status(), 401);
    await memberPage.goto(`${server.baseUrl}/app/workspaces`, { waitUntil: "networkidle" });
    await memberPage.waitForURL((url) => url.pathname === "/login");

    // Owner sees Suspended seat on Workspaces
    await ownerPage.getByRole("link", { name: "Workspaces", exact: true }).click();
    await ownerPage.waitForURL("**/app/workspaces");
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
    await ownerPage.waitForURL("**/app/billing");
    await ownerPage.getByTestId("checkout-agency-btn").click();
    await ownerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="billing-current-plan-badge"]');
      return el?.textContent?.includes("Agency") ?? false;
    });

    await ownerPage.getByRole("link", { name: "Workspaces", exact: true }).click();
    await ownerPage.waitForURL("**/app/workspaces");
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
    await memberPage.waitForURL((url) => url.pathname === "/app");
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
