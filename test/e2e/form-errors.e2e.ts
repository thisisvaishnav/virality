import assert from "node:assert/strict";
import type { Browser, Locator, Page } from "playwright-core";
import { signupAndVerifyOwner, startE2eServer } from "./harness.js";

function validity(input: Locator) {
  return input.evaluate((element: HTMLInputElement) => ({
    missing: element.validity.valueMissing,
    malformed: element.validity.typeMismatch,
    tooShort: element.validity.tooShort
  }));
}

function observeFormWrites(page: Page) {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") {
      writes.push(new URL(request.url()).pathname);
    }
  });
  return {
    count: (path: string) => writes.filter((entry) => entry === path).length,
    analysisCount: () => writes.filter((entry) => /^\/api\/projects\/[^/]+\/analyze$/.test(entry)).length
  };
}

export async function runFormErrorsE2e(browser: Browser): Promise<void> {
  const server = await startE2eServer();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const writes = observeFormWrites(page);

  try {
    await page.goto(server.baseUrl);
    const hero = page.getByTestId("hero-section");
    const publicInput = hero.getByPlaceholder(/Paste a YouTube link/);
    await publicInput.fill("https://example.com/not-a-youtube-video");
    await hero.getByRole("button", { name: "Create my clips" }).click();
    const heroAlert = hero.getByRole("alert");
    await heroAlert.waitFor({ state: "visible" });
    assert.match(await heroAlert.innerText(), /valid YouTube link/i);
    assert.equal(new URL(page.url()).pathname, "/");
    assert.equal(await hero.getByTestId("metadata-preview-card").count(), 0);
    assert.equal(writes.count("/api/public/youtube-metadata"), 1);
    assert.equal(writes.analysisCount(), 0);

    // A blank public link is a supported path into signup, not an analysis request.
    await publicInput.clear();
    await hero.getByRole("button", { name: "Create my clips" }).click();
    await page.waitForURL("**/signup");
    assert.equal(new URL(page.url()).searchParams.has("source"), false);
    assert.equal(writes.count("/api/public/youtube-metadata"), 1);

    const workEmail = page.getByLabel("Work email");
    const newPassword = page.getByLabel(/^Password\b/);
    const createAccount = page.getByRole("button", { name: "Create account & send verification" });
    await createAccount.click();
    assert.equal((await validity(workEmail)).missing, true);
    assert.equal((await validity(newPassword)).missing, true);

    await workEmail.fill("not-an-email");
    await newPassword.fill("a-valid-test-password");
    await createAccount.click();
    assert.equal((await validity(workEmail)).malformed, true);

    const address = "form-errors-owner@example.com";
    await workEmail.fill(address);
    await newPassword.clear();
    await newPassword.pressSequentially("short");
    await createAccount.click();
    assert.equal((await validity(newPassword)).tooShort, true);
    assert.equal(writes.count("/auth/v1/signup"), 0, "Invalid signup must not hit auth");
    assert.equal(await page.getByTestId("verification-pending").count(), 0);
    const outbox = await page.request.get(`${server.baseUrl}/api/dev/outbox?to=${address}`);
    assert.equal(outbox.status(), 200);
    assert.deepEqual((await outbox.json()).emails, [], "Invalid signup must not send verification mail");

    await page.goto(`${server.baseUrl}/login`);
    const email = page.getByLabel(/^Email\b/);
    const password = page.getByLabel(/^Password\b/);
    const signin = page.getByRole("button", { name: "Sign in", exact: true });
    await signin.click();
    assert.equal((await validity(email)).missing, true);
    assert.equal((await validity(password)).missing, true);
    await email.fill("invalid-email");
    await password.fill("incorrect-test-password");
    await signin.click();
    assert.equal((await validity(email)).malformed, true);
    assert.equal(writes.count("/auth/v1/token"), 0, "Invalid login must not hit auth");

    await email.fill(address);
    await signin.click();
    const authAlert = page.getByRole("alert");
    await authAlert.waitFor({ state: "visible" });
    assert.match(await authAlert.innerText(), /invalid login credentials/i);
    assert.equal(new URL(page.url()).pathname, "/login");
    assert.equal(await email.inputValue(), address);
    assert.equal(await signin.isEnabled(), true);
    assert.equal((await page.request.get(`${server.baseUrl}/api/workspaces`)).status(), 401);
    assert.equal(writes.count("/api/auth/bootstrap"), 0, "Rejected login must not bootstrap a workspace");

    await signupAndVerifyOwner(page, server.baseUrl, address);
    const intake = page.getByTestId("dashboard-intake-panel");
    await intake.waitFor({ state: "visible" });
    const intakeUrl = intake.getByLabel("Paste a YouTube link to analyze");
    const proceed = intake.getByRole("button", { name: "Continue" });
    const inspections = writes.count("/api/public/youtube-metadata");
    for (const value of ["", "https://example.com/not-youtube"]) {
      await intakeUrl.fill(value);
      await proceed.click();
      const error = intake.getByRole("alert");
      await error.waitFor({ state: "visible" });
      assert.match(await error.innerText(), /paste a valid YouTube video link/i);
      assert.equal(new URL(page.url()).pathname, "/app");
      assert.equal(await proceed.isEnabled(), true);
    }
    assert.equal(writes.count("/api/public/youtube-metadata"), inspections,
      "Dashboard rejects invalid links before metadata inspection");

    await page.goto(`${server.baseUrl}/app/configure`);
    const source = page.getByLabel("YouTube source URL");
    const load = page.getByRole("button", { name: "Load YouTube video" });
    await load.click();
    const sourceError = page.getByTestId("youtube-error-banner");
    await sourceError.waitFor({ state: "visible" });
    assert.match(await sourceError.innerText(), /paste a YouTube link or upload a video file/i);
    assert.equal(writes.count("/api/sources/youtube"), 0);

    await source.fill("https://example.com/not-youtube");
    const rejected = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/sources/youtube" &&
      response.request().method() === "POST");
    await load.click();
    assert.equal((await rejected).status(), 400);
    await sourceError.waitFor({ state: "visible" });
    assert.match(await sourceError.innerText(), /unavailable|invalid|valid YouTube/i);
    const manualFallback = sourceError.getByRole("button", { name: "Upload video file instead" });
    await manualFallback.waitFor({ state: "visible" });
    assert.equal(await manualFallback.isEnabled(), true);
    assert.equal(new URL(page.url()).pathname, "/app/configure");
    assert.equal(writes.analysisCount(), 0, "Bad form inputs must not enqueue analysis");
  } finally {
    await context.close();
    await server.close();
  }
}
