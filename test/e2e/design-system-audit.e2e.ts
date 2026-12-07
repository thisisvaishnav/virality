import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import { signupAndVerifyOwner, startE2eServer } from "./harness.js";

const VIEWPORTS = [
  { label: "desktop", width: 1280, height: 800 },
  { label: "mobile", width: 375, height: 812 }
] as const;

const PUBLIC_AND_AUTH_ROUTES = [
  "/",
  "/pricing",
  "/faq",
  "/privacy",
  "/unknown-404",
  "/signup",
  "/login",
  "/verify-email",
  "/auth/callback",
  "/accept-invite",
  "/reset-password"
] as const;

const WORKSPACE_ROUTES = [
  "/app",
  "/app/configure",
  "/app/workspaces",
  "/app/billing",
  "/app/board"
] as const;

async function auditRouteAtViewport(
  page: Page,
  baseUrl: string,
  route: string,
  viewport: (typeof VIEWPORTS)[number]
): Promise<void> {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.goto(`${baseUrl}${route}`, { waitUntil: "networkidle" });

  await page.locator(".sv-root").first().waitFor({ state: "visible" });
  await page.evaluate(() => document.fonts.ready);

  const metrics = await page.evaluate(() => {
    const svRoot = document.querySelector(".sv-root");
    const rootStyle = svRoot ? window.getComputedStyle(svRoot) : null;
    const bodyStyle = window.getComputedStyle(document.body);
    const htmlStyle = window.getComputedStyle(document.documentElement);
    const loadedFonts = Array.from(document.fonts)
      .filter((face) => face.status === "loaded")
      .map((face) => face.family.replace(/["']/g, ""));

    return {
      svRootCount: document.querySelectorAll(".sv-root").length,
      bodyBg: bodyStyle.backgroundColor,
      rootBg: rootStyle?.backgroundColor ?? null,
      tokenSurface: htmlStyle.getPropertyValue("--sv-dark-surface").trim(),
      tokenLime: htmlStyle.getPropertyValue("--sv-acid-lime").trim(),
      loadedFonts: [...new Set(loadedFonts)],
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth
    };
  });

  assert.equal(
    metrics.svRootCount,
    1,
    `[${viewport.label} ${route}] expected single .sv-root container`
  );
  assert.notEqual(
    metrics.bodyBg,
    "rgb(11, 13, 10)",
    `[${viewport.label} ${route}] body must not fall back to legacy #0b0d0a background`
  );
  assert.equal(
    metrics.bodyBg,
    "rgb(7, 7, 7)",
    `[${viewport.label} ${route}] expected dark skeuomorphic body background rgb(7, 7, 7), got ${metrics.bodyBg}`
  );
  assert.equal(
    metrics.rootBg,
    "rgb(7, 7, 7)",
    `[${viewport.label} ${route}] expected .sv-root background rgb(7, 7, 7), got ${metrics.rootBg}`
  );
  assert.equal(metrics.tokenSurface, "#070707", `[${viewport.label} ${route}] missing --sv-dark-surface`);
  assert.equal(metrics.tokenLime, "#b8f842", `[${viewport.label} ${route}] missing --sv-acid-lime`);

  for (const expectedFont of ["Geist", "Space Grotesk", "Space Mono"]) {
    assert.ok(
      metrics.loadedFonts.includes(expectedFont),
      `[${viewport.label} ${route}] expected font "${expectedFont}" to be loaded; loaded=${JSON.stringify(metrics.loadedFonts)}`
    );
  }

  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth,
    `[${viewport.label} ${route}] horizontal overflow detected: scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth}`
  );

  // Verify keyboard :focus-visible ring activates on Tab navigation
  let focusInfo: {
    tag: string;
    matchesFocusVisible: boolean;
    boxShadow: string;
    outlineStyle: string;
    outlineWidth: string;
  } | null = null;

  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press("Tab");
    focusInfo = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) {
        return null;
      }
      const style = window.getComputedStyle(el);
      return {
        tag: el.tagName,
        matchesFocusVisible: el.matches(":focus-visible"),
        boxShadow: style.boxShadow,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth
      };
    });
    if (focusInfo) {
      break;
    }
  }

  assert.ok(focusInfo, `[${viewport.label} ${route}] expected Tab to focus an interactive element`);
  assert.equal(
    focusInfo.matchesFocusVisible,
    true,
    `[${viewport.label} ${route}] expected focused ${focusInfo.tag} to match :focus-visible`
  );
  const hasVisibleRing =
    focusInfo.boxShadow !== "none" ||
    (focusInfo.outlineStyle !== "none" && parseFloat(focusInfo.outlineWidth) > 0);
  assert.equal(
    hasVisibleRing,
    true,
    `[${viewport.label} ${route}] expected visible :focus-visible indicator on ${focusInfo.tag}, got ${JSON.stringify(focusInfo)}`
  );
}

export async function runDesignSystemAuditE2e(browser: Browser): Promise<void> {
  const server = await startE2eServer();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  try {
    for (const route of PUBLIC_AND_AUTH_ROUTES) {
      for (const viewport of VIEWPORTS) {
        await auditRouteAtViewport(page, server.baseUrl, route, viewport);
      }
    }

    await page.setViewportSize({ width: 1280, height: 800 });
    await signupAndVerifyOwner(page, server.baseUrl, "audit.owner@example.com");

    for (const route of WORKSPACE_ROUTES) {
      for (const viewport of VIEWPORTS) {
        await auditRouteAtViewport(page, server.baseUrl, route, viewport);
      }
    }
  } finally {
    await context.close();
    await server.close();
  }
}
