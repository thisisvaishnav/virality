import assert from "node:assert/strict";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { signupAndVerifyOwner, startE2eServer } from "./harness.js";

const MISSING_ID = "10000000-0000-4000-8000-000000000001";
const STUDIO_ROUTES = [
  { label: "All Clips", path: "/app/library", heading: "All Clips" },
  { label: "Favorites", path: "/app/library/favorites", heading: "Favorites" },
  { label: "Brand Templates", path: "/app/workspaces?view=templates", heading: "Client Workspaces & Brand Kits" },
  { label: "Social Scheduler", path: "/app/board?view=schedule", heading: "Operations Approval Board" },
  { label: "Billing and Minute Usage", path: "/app/billing", heading: "Billing & Processing Minutes" },
  { label: "Clip Settings · Configure", path: "/app/configure", heading: "Set up your clips" },
  { label: "Workspaces", path: "/app/workspaces", heading: "Client Workspaces & Brand Kits" },
  { label: "Settings", path: "/app/settings", heading: "Settings" },
  { label: "Shortcuts", path: "/app/shortcuts", heading: "Shortcuts" },
  { label: "Get Help", path: "/app/help", heading: "Get Help" },
  { label: "Review · Approval Board", path: "/app/board", heading: "Operations Approval Board" },
  { label: "Report Issue", path: "/app/report-issue", heading: "Report Issue" }
] as const;

async function localRequestsOnly(context: BrowserContext, baseUrl: string): Promise<void> {
  const origin = new URL(baseUrl).origin;
  await context.route(/^https?:\/\//, (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );
}

function waitForPath(page: Page, expected: string): Promise<void> {
  return page.waitForURL((url) => `${url.pathname}${url.search}${url.hash}` === expected);
}

function waitForHeading(page: Page, name: string): Promise<void> {
  return page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
}

async function testRecoveryPage(page: Page, baseUrl: string): Promise<void> {
  // SPA fallback serves the app document; assert the user-facing route error, not an HTTP 404.
  await page.goto(`${baseUrl}/definitely-not-a-route`);
  await waitForHeading(page, "Page not found");
  const fallback = page.getByTestId("not-found-card");
  await fallback.getByRole("link", { name: "View pricing", exact: true }).click();
  await waitForPath(page, "/pricing");
  await waitForHeading(page, "Simple minute-based plans for creators and agencies");
  await page.goto(`${baseUrl}/app/definitely-not-a-route`);
  await fallback.getByRole("link", { name: "Back to home", exact: true }).click();
  await waitForPath(page, "/");
  await page.getByTestId("hero-section").waitFor();
}

async function testMarketingLinks(page: Page, baseUrl: string, mobile: boolean): Promise<void> {
  await page.goto(baseUrl);
  await page.getByTestId("hero-section").waitFor();
  const nav = page.getByRole("navigation", { name: mobile ? "Mobile navigation" : "Primary navigation", exact: true });

  const visit = async (label: string, path: string, heading: string) => {
    if (mobile) await page.getByRole("button", { name: "Open navigation menu", exact: true }).click();
    const link = nav.getByRole("link", { name: label, exact: true });
    assert.equal(await link.getAttribute("href"), path);
    await link.click();
    await waitForPath(page, path);
    await waitForHeading(page, heading);
    if (mobile) await nav.waitFor({ state: "hidden" });
    else assert.equal(await nav.getByRole("link", { name: label, exact: true }).getAttribute("aria-current"), "page");
  };

  await visit("Pricing", "/pricing", "Simple minute-based plans for creators and agencies");
  await visit("FAQ", "/faq", "Operational details: Trial, Minutes, Privacy, Publishing");
  await visit("Privacy", "/privacy", "Client footage handling, retention, and deletion");
  await page.getByRole("link", { name: "Generate video", exact: true }).first().click();
  await waitForPath(page, "/signup");
  await waitForHeading(page, "Create your Account");
}

async function testStudioLinks(page: Page, baseUrl: string, mobile: boolean): Promise<void> {
  await page.goto(`${baseUrl}/app`);
  const nav = page.getByRole("navigation", {
    name: mobile ? "Mobile workspace navigation" : "Workspace navigation",
    exact: true
  });
  const intake = page.getByTestId("dashboard-intake-panel");

  for (const entry of STUDIO_ROUTES) {
    await intake.waitFor();
    if (mobile) await page.getByRole("button", { name: "Open workspace menu", exact: true }).click();
    const link = nav.getByRole("link", { name: entry.label, exact: true });
    assert.equal(await link.getAttribute("href"), entry.path, entry.label);
    await link.click();
    await waitForPath(page, entry.path);
    await waitForHeading(page, entry.heading);
    if (mobile) await nav.waitFor({ state: "hidden" });
    if (entry.path.endsWith("?view=templates")) await page.locator("#workspace-templates").waitFor();
    if (entry.path.endsWith("?view=schedule")) {
      const selected = page.getByTestId("board-filter-scheduled");
      await selected.waitFor();
      assert.equal(await selected.getAttribute("aria-pressed"), "true");
    }
    await page.getByTestId("app-header").getByRole("link", { name: "Virality", exact: true }).click();
    await waitForPath(page, "/app");
  }

  // Link navigation and browser history must render the right SPA page.
  await page.goBack();
  await waitForPath(page, "/app/report-issue");
  await waitForHeading(page, "Report Issue");
  await page.goForward();
  await waitForPath(page, "/app");
  await intake.waitFor();
}

export async function runRouteMatrixE2e(browser: Browser): Promise<void> {
  const server = await startE2eServer();
  const { baseUrl } = server;
  const publicDesktop = await browser.newContext();
  const publicMobile = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const ownerDesktop = await browser.newContext();
  let ownerMobile: BrowserContext | undefined;

  try {
    for (const context of [publicDesktop, publicMobile, ownerDesktop]) await localRequestsOnly(context, baseUrl);
    const guest = await publicDesktop.newPage();
    await testMarketingLinks(guest, baseUrl, false);
    await testMarketingLinks(await publicMobile.newPage(), baseUrl, true);
    await testRecoveryPage(guest, baseUrl);

    // Direct protected entries must bounce an unauthenticated visitor to sign-in.
    for (const path of [
      "/app", ...STUDIO_ROUTES.map((entry) => entry.path),
      `/app/jobs/${MISSING_ID}`, `/app/projects/${MISSING_ID}`
    ]) {
      await guest.goto(`${baseUrl}${path}`);
      await waitForPath(guest, "/login");
      await waitForHeading(guest, "Sign in to Virality");
    }

    // Unauthenticated utility routes render a recovery affordance without submitting anything.
    await guest.goto(`${baseUrl}/reset-password`);
    await waitForHeading(guest, "Set a new password");
    await guest.goto(`${baseUrl}/accept-invite`);
    await waitForHeading(guest, "Join Virality Workspace");
    for (const path of ["/auth/callback", "/verify-email"]) {
      await guest.goto(`${baseUrl}${path}`);
      await guest.getByRole("alert").getByText("Verification error", { exact: true }).waitFor();
      await guest.getByRole("link", { name: "Go to sign in", exact: true }).click();
      await waitForPath(guest, "/login");
    }

    const owner = await ownerDesktop.newPage();
    await signupAndVerifyOwner(owner, baseUrl, "route-matrix.e2e@example.com");
    ownerMobile = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      storageState: await ownerDesktop.storageState()
    });
    await localRequestsOnly(ownerMobile, baseUrl);
    await testStudioLinks(owner, baseUrl, false);
    await testStudioLinks(await ownerMobile.newPage(), baseUrl, true);

    // Missing resources use their own route recovery instead of a generic 404.
    for (const [path, message, label, destination] of [
      [`/app/jobs/${MISSING_ID}`, /processing job not found/i, "Back to Dashboard", "/app"],
      [`/app/projects/${MISSING_ID}`, /project not found/i, "Back to Configure", "/app/configure"]
    ] as const) {
      await owner.goto(`${baseUrl}${path}`);
      await owner.getByRole("alert").filter({ hasText: message }).waitFor();
      assert.equal(await owner.getByTestId("not-found-card").count(), 0);
      await owner.getByRole("link", { name: label, exact: true }).click();
      await waitForPath(owner, destination);
    }
  } finally {
    await Promise.all([publicDesktop.close(), publicMobile.close(), ownerDesktop.close(), ownerMobile?.close()]);
    await server.close();
  }
}
