import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import { signupAndVerifyOwner, startE2eServer } from "./harness.js";

export async function runAuthOnboardingE2e(browser: Browser): Promise<void> {
  // Flow 1: Landing -> paste YouTube URL -> Signup -> Email verify -> /dashboard/configure with pending source & default workspace
  {
    const server = await startE2eServer();
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      const targetUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });

      await page.getByPlaceholder(/Paste a YouTube/i).first().fill(targetUrl);
      await page.getByRole("button", { name: "Continue", exact: true }).first().click();

      await page.waitForURL("**/signup**");
      const pendingCard = page.getByTestId("pending-source-card");
      await pendingCard.waitFor({ state: "visible" });
      assert.match((await pendingCard.textContent()) ?? "", /dQw4w9WgXcQ/);

      await page.getByLabel("Work email").fill("agency.clipper@example.com");
      await page.getByLabel("Password").fill("super-secure-password");
      await page
        .getByRole("button", { name: "Create account & send verification" })
        .click();

      await page.getByTestId("verification-pending").waitFor({ state: "visible" });

      // Confirm no session or workspace access is granted prior to verification
      const preVerifyWsRes = await page.request.get(`${server.baseUrl}/api/workspaces`);
      assert.equal(preVerifyWsRes.status(), 401);

      // Inspect EmailPort outbox via /api/dev/outbox just like opening an inbox email
      const outboxRes = await page.request.get(
        `${server.baseUrl}/api/dev/outbox?to=agency.clipper@example.com`
      );
      assert.equal(outboxRes.status(), 200);
      const outboxJson = (await outboxRes.json()) as { emails: SentEmail[] };
      assert.equal(outboxJson.emails.length, 1);
      const email = outboxJson.emails[0];
      assert.equal(email?.kind, "verification");
      if (email?.kind !== "verification") {
        throw new Error("Expected verification email in outbox");
      }

      await page.goto(`${server.baseUrl}${email.verifyUrl}`, {
        waitUntil: "networkidle"
      });

      await page.waitForURL("**/dashboard/configure");

      const configurePending = page.getByTestId("configure-pending-source");
      await configurePending.waitFor({ state: "visible" });
      assert.match((await configurePending.textContent()) ?? "", /dQw4w9WgXcQ/);

      const sourceInputValue = await page.getByLabel("YouTube source URL").inputValue();
      assert.equal(sourceInputValue, targetUrl);

      const switcher = page.getByTestId("workspace-switcher");
      await switcher.waitFor({ state: "visible" });
      assert.match((await switcher.textContent()) ?? "", /Default Workspace/);

      assert.equal(
        await page.getByLabel("1. Clip type").inputValue(),
        "viral_clips"
      );
      assert.equal(
        await page.getByLabel("2. Aspect ratio").inputValue(),
        "9:16"
      );
      assert.equal(
        await page.getByLabel(/Auto Hook/).isChecked(),
        true
      );
      assert.equal(
        await page.getByLabel(/Smart Reframing/).isChecked(),
        true
      );
      assert.equal(
        await page.getByLabel(/AI Music/).isChecked(),
        false
      );
      assert.equal(
        await page.getByLabel(/Background \/ Split-screen video/).isChecked(),
        false
      );

      // Reload /dashboard/configure to confirm Supabase session and pending source persist
      await page.reload({ waitUntil: "networkidle" });
      await page.getByTestId("configure-pending-source").waitFor({ state: "visible" });
      assert.equal(await page.getByLabel("YouTube source URL").inputValue(), targetUrl);
    } finally {
      await context.close();
      await server.close();
    }
  }

  // Flow 2: Direct signup without pending URL -> Email verify -> /app Dashboard -> Password reset -> Sign in with new password
  {
    const server = await startE2eServer();
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      const emailAddress = "solo.clipper@example.com";
      await signupAndVerifyOwner(page, server.baseUrl, emailAddress);

      const summary = page.getByTestId("default-workspace-summary");
      await summary.waitFor({ state: "visible" });
      const summaryText = (await summary.textContent()) ?? "";
      assert.match(summaryText, /Viral Clips/);
      assert.match(summaryText, /9:16/);
      assert.match(summaryText, /Auto HookOn/);
      assert.match(summaryText, /Smart ReframingOn/);
      assert.match(summaryText, /AI MusicOff/);
      assert.match(summaryText, /Background \/ Split-ScreenOff/);

      // Sign out and exercise forgot-password -> email link -> /reset-password -> re-login
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.waitForURL("**/login");

      await page.getByTestId("forgot-password-toggle").click();
      await page.getByLabel("Account email").fill(emailAddress);
      await page.getByTestId("send-reset-link-button").click();
      await page.getByTestId("reset-email-sent").waitFor({ state: "visible" });

      const resetOutboxRes = await page.request.get(
        `${server.baseUrl}/api/dev/outbox?to=${encodeURIComponent(emailAddress)}`
      );
      const resetOutbox = (await resetOutboxRes.json()) as { emails: SentEmail[] };
      const resetEmail = resetOutbox.emails.find((item) => item.kind === "password_reset");
      assert.equal(resetEmail?.kind, "password_reset");
      if (resetEmail?.kind !== "password_reset") {
        throw new Error("Expected password_reset email in outbox");
      }

      await page.goto(`${server.baseUrl}${resetEmail.resetUrl}`, {
        waitUntil: "networkidle"
      });
      await page.getByTestId("reset-password-form").waitFor({ state: "visible" });

      await page.getByLabel("New password").fill("new-secure-password-2026");
      await page.getByLabel("Confirm password").fill("new-secure-password-2026");
      await page.getByTestId("reset-password-submit").click();
      await page.waitForURL((url) => url.pathname === "/dashboard");

      // Sign out and verify old password fails while new password succeeds
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.waitForURL("**/login");

      await page.getByLabel("Email").fill(emailAddress);
      await page.getByLabel("Password").fill("super-secure-password");
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.getByRole("alert").waitFor({ state: "visible" });

      await page.getByLabel("Password").fill("new-secure-password-2026");
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForURL((url) => url.pathname === "/dashboard");
      await page.getByTestId("default-workspace-summary").waitFor({ state: "visible" });

      const legacyResponse = await page.request.get(
        server.baseUrl + "/app/board?view=schedule", { maxRedirects: 0 }
      );
      assert.equal(legacyResponse.status(), 308);
      assert.equal(legacyResponse.headers().location, "/dashboard/board?view=schedule");

      // Client inside an SPA host can canonicalize an old navigation without a server redirect.
      await page.evaluate(() => {
        history.pushState(null, "", "/app/workspaces?view=templates#brands");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      await page.waitForURL("**/dashboard/workspaces?view=templates#brands");

      // Signed-out bookmarks retain route, query and anchor through password sign-in.
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.waitForURL("**/login");
      await page.goto(server.baseUrl + "/app/board?view=schedule#destinations");
      await page.waitForURL("**/login");
      await page.getByLabel("Email").fill(emailAddress);
      await page.getByLabel("Password").fill("new-secure-password-2026");
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForURL("**/dashboard/board?view=schedule#destinations");
      await page.goto(server.baseUrl + "/dashboard");

      // Dashboard rejects invalid input; optional customization preserves the valid link
      const intakePanel = page.getByTestId("dashboard-intake-panel");
      await intakePanel.waitFor({ state: "visible" });
      assert.equal(await intakePanel.getAttribute("data-slot"), "card");
      assert.equal(await intakePanel.getByPlaceholder("Paste a YouTube stream or VOD link...").getAttribute("data-slot"), "input");
      await page.setViewportSize({ width: 320, height: 820 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      const continueButton = intakePanel.getByRole("button", { name: "Continue" });
      assert.equal(await continueButton.getAttribute("data-slot"), "button");
      await intakePanel.getByPlaceholder("Paste a YouTube stream or VOD link...").focus();
      await page.keyboard.press("Tab");
      assert.ok(await continueButton.evaluate((button) => button === document.activeElement && button.matches(":focus-visible")));
      await intakePanel.getByPlaceholder("Paste a YouTube stream or VOD link...").fill("not-a-valid-url");
      await intakePanel.getByRole("button", { name: "Continue" }).click();
      await intakePanel.getByRole("alert").waitFor({ state: "visible" });

      const dashIntakeUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
      await intakePanel.getByPlaceholder("Paste a YouTube stream or VOD link...").fill(dashIntakeUrl);
      await intakePanel.getByRole("button", { name: "Continue" }).click();
      await page.waitForURL("**/dashboard/configure");
      assert.equal(await page.getByLabel("YouTube source URL").inputValue(), dashIntakeUrl);
    } finally {
      await context.close();
      await server.close();
    }
  }

  // Flow 3: Google OAuth signup & returning login via /auth/v1/authorize -> /auth/callback -> /app
  {
    const server = await startE2eServer();
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      server.gotrue.setNextOAuthUser({
        email: "google.creator@example.com",
        name: "Google Creator"
      });

      await page.goto(`${server.baseUrl}/signup`, { waitUntil: "networkidle" });
      await page.getByTestId("google-oauth-button").click();

      await page.waitForURL((url) => url.pathname === "/dashboard");
      await page.getByTestId("default-workspace-summary").waitFor({ state: "visible" });
      assert.match(
        (await page.getByTestId("actor-badge").getAttribute("title")) ?? "",
        /google\.creator@example\.com/
      );

      // Sign out and sign back in with Google OAuth idempotently
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.waitForURL("**/login");
      await page.getByTestId("google-oauth-button").click();
      await page.waitForURL((url) => url.pathname === "/dashboard");
      await page.getByTestId("default-workspace-summary").waitFor({ state: "visible" });
    } finally {
      await context.close();
      await server.close();
    }
  }

  // Flow 4: Skeuomorphic auth surfaces, focus visibility, and 375px mobile zero-overflow across Signup, Login, and Reset Password
  {
    const server = await startE2eServer();
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    const page = await context.newPage();

    try {
      const assertNoHorizontalOverflow = async (routeLabel: string) => {
        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth
        }));
        assert.ok(
          overflow.scrollWidth <= overflow.innerWidth,
          `${routeLabel} caused mobile horizontal overflow: ${JSON.stringify(overflow)}`
        );
      };

      const assertSkeuoAuthSurface = async (routeLabel: string) => {
        await page.locator(".sv-root").waitFor({ state: "visible" });
        const chassisCount = await page.locator(".sv-root .skeuo-chassis").count();
        assert.ok(chassisCount >= 1, `${routeLabel} must render inside a .skeuo-chassis panel`);
        await assertNoHorizontalOverflow(routeLabel);
      };

      // /signup with pending YouTube source on 375px mobile (including rich thumbnail + metadata card)
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });
      await page
        .getByPlaceholder(/Paste a YouTube/i)
        .first()
        .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
      await page.getByRole("button", { name: "Continue", exact: true }).first().click();
      await page.waitForURL("**/signup**");
      await assertSkeuoAuthSurface("/signup");
      await page.getByTestId("pending-source-card").waitFor({ state: "visible" });
      assert.ok(
        (await page.locator(".sv-root .skeuo-well").count()) >= 2,
        "/signup must render recessed .skeuo-well surfaces for pending source and inputs"
      );

      // Keyboard focus visibility on recessed input and primary lime button
      const signupEmail = page.getByLabel("Work email");
      await signupEmail.focus();
      const inputFocusShadow = await signupEmail.evaluate((el) => ({
        matchesFocusVisible: el.matches(":focus-visible"),
        boxShadow: window.getComputedStyle(el).boxShadow
      }));
      assert.equal(inputFocusShadow.matchesFocusVisible, true);
      assert.notEqual(
        inputFocusShadow.boxShadow,
        "none",
        "Expected explicit :focus-visible box-shadow on recessed auth input"
      );

      // Tab from Work email -> Password -> Submit button so Chromium activates :focus-visible on button
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      const signupSubmit = page.getByRole("button", {
        name: "Create account & send verification"
      });
      const submitFocusShadow = await signupSubmit.evaluate((el) => ({
        isActiveElement: document.activeElement === el,
        matchesFocusVisible: el.matches(":focus-visible"),
        boxShadow: window.getComputedStyle(el).boxShadow
      }));
      assert.equal(submitFocusShadow.isActiveElement, true);
      assert.equal(submitFocusShadow.matchesFocusVisible, true);
      assert.notEqual(
        submitFocusShadow.boxShadow,
        "none",
        "Expected explicit :focus-visible box-shadow on primary lime CTA"
      );

      // /login and forgot-password view on 375px mobile
      await page.goto(`${server.baseUrl}/login`, { waitUntil: "networkidle" });
      await assertSkeuoAuthSurface("/login");
      await page.getByTestId("forgot-password-toggle").click();
      await page.getByTestId("forgot-password-panel").waitFor({ state: "visible" });
      await assertNoHorizontalOverflow("/login (forgot-password)");

      // /reset-password (expired/missing session fallback panel) on 375px mobile
      await page.goto(`${server.baseUrl}/reset-password`, { waitUntil: "networkidle" });
      await assertSkeuoAuthSurface("/reset-password");
      await page.getByRole("alert").waitFor({ state: "visible" });
      await assertNoHorizontalOverflow("/reset-password");

      // /verify-email & /auth/callback error state on 375px mobile and 1280px desktop
      await page.goto(`${server.baseUrl}/verify-email`, { waitUntil: "networkidle" });
      await assertSkeuoAuthSurface("/verify-email");
      await page.getByRole("alert").waitFor({ state: "visible" });
      await assertNoHorizontalOverflow("/verify-email");

      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${server.baseUrl}/auth/callback`, { waitUntil: "networkidle" });
      await assertSkeuoAuthSurface("/auth/callback (desktop)");
      await page.getByRole("alert").waitFor({ state: "visible" });
    } finally {
      await context.close();
      await server.close();
    }
  }
}
