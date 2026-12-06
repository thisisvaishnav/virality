import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import type { SentEmail } from "../../src/server/adapters/ports.js";
import { startE2eServer } from "./harness.js";

export async function runAuthOnboardingE2e(browser: Browser): Promise<void> {
  // Flow 1: Landing -> paste YouTube URL -> Signup -> Email verify -> /app/configure with pending source & default workspace
  {
    const server = await startE2eServer();
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      const targetUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });

      await page.getByPlaceholder("Paste a YouTube link").first().fill(targetUrl);
      await page.getByRole("button", { name: "Find clips in my video" }).first().click();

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

      await page.waitForURL("**/app/configure");

      const configurePending = page.getByTestId("configure-pending-source");
      await configurePending.waitFor({ state: "visible" });
      assert.match((await configurePending.textContent()) ?? "", /dQw4w9WgXcQ/);

      const sourceInputValue = await page.getByLabel("YouTube source URL").inputValue();
      assert.equal(sourceInputValue, targetUrl);

      const switcher = page.getByTestId("workspace-switcher");
      await switcher.waitFor({ state: "visible" });
      assert.match((await switcher.textContent()) ?? "", /Viral Clips/);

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

      // Reload /app/configure to confirm session cookie and pending source persist
      await page.reload({ waitUntil: "networkidle" });
      await page.getByTestId("configure-pending-source").waitFor({ state: "visible" });
      assert.equal(await page.getByLabel("YouTube source URL").inputValue(), targetUrl);
    } finally {
      await context.close();
      await server.close();
    }
  }

  // Flow 2: Direct signup without pending URL -> Email verify -> /app Dashboard with default workspace
  {
    const server = await startE2eServer();
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await page.goto(`${server.baseUrl}/signup`, { waitUntil: "networkidle" });
      await page.getByLabel("Work email").fill("solo.clipper@example.com");
      await page.getByLabel("Password").fill("super-secure-password");
      await page
        .getByRole("button", { name: "Create account & send verification" })
        .click();

      await page.getByTestId("verification-pending").waitFor({ state: "visible" });

      const outboxRes = await page.request.get(
        `${server.baseUrl}/api/dev/outbox?to=solo.clipper@example.com`
      );
      const outboxJson = (await outboxRes.json()) as { emails: SentEmail[] };
      const email = outboxJson.emails[0];
      assert.equal(email?.kind, "verification");
      if (email?.kind !== "verification") {
        throw new Error("Expected verification email");
      }

      await page.goto(`${server.baseUrl}${email.verifyUrl}`, {
        waitUntil: "networkidle"
      });
      await page.waitForURL((url) => url.pathname === "/app");

      const summary = page.getByTestId("default-workspace-summary");
      await summary.waitFor({ state: "visible" });
      const summaryText = (await summary.textContent()) ?? "";
      assert.match(summaryText, /Viral Clips/);
      assert.match(summaryText, /9:16/);
      assert.match(summaryText, /Auto HookOn/);
      assert.match(summaryText, /Smart ReframingOn/);
      assert.match(summaryText, /AI MusicOff/);
      assert.match(summaryText, /Background \/ Split-ScreenOff/);
    } finally {
      await context.close();
      await server.close();
    }
  }
}
