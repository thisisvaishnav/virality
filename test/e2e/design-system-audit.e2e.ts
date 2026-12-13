import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type { TranscriptionScoringPort } from "../../src/server/adapters/ports.js";
import { StubTranscriptionScoringAdapter } from "../../src/server/adapters/stubs.js";
import { getBearerHeaders, signupAndVerifyOwner, startE2eServer } from "./harness.js";

const VIEWPORTS = [
  { label: "desktop", width: 1280, height: 800 },
  { label: "tablet", width: 768, height: 1024 },
  { label: "mobile", width: 375, height: 812 }
] as const;

const NARROW_AUTH_VIEWPORT = { label: "narrow-auth", width: 320, height: 640 } as const;

const PUBLIC_ROUTES = [
  "/",
  "/pricing",
  "/faq",
  "/privacy",
  "/unknown-404"
] as const;

const AUTH_ROUTES = [
  "/signup",
  "/login",
  "/verify-email",
  "/auth/callback",
  "/accept-invite",
  "/reset-password"
] as const;

const WORKSPACE_ROUTES = [
  "/dashboard",
  "/dashboard/configure",
  "/dashboard/workspaces",
  "/dashboard/billing",
  "/dashboard/board",
  "/dashboard/calendar",
  "/dashboard/library",
  "/dashboard/library/favorites",
  "/dashboard/settings",
  "/dashboard/report-issue"
] as const;

function createGatedScoringPort(): {
  port: TranscriptionScoringPort;
  waitForTranscribe: () => Promise<void>;
  releaseTranscribe: () => void;
} {
  const stub = new StubTranscriptionScoringAdapter();
  let shouldGate = true;
  let enteredResolve: () => void = () => {};
  let releaseResolve: () => void = () => {};
  const enteredPromise = new Promise<void>((resolve) => {
    enteredResolve = resolve;
  });
  const releasePromise = new Promise<void>((resolve) => {
    releaseResolve = resolve;
  });

  const port: TranscriptionScoringPort = {
    async analyze(input) {
      if (shouldGate) {
        shouldGate = false;
        enteredResolve();
        await releasePromise;
      }
      return stub.analyze(input);
    }
  };

  return {
    port,
    waitForTranscribe: () => enteredPromise,
    releaseTranscribe: () => releaseResolve()
  };
}

async function auditRouteAtViewport(
  page: Page,
  baseUrl: string,
  route: string,
  viewport: (typeof VIEWPORTS)[number] | typeof NARROW_AUTH_VIEWPORT,
  options: {
    expectPrimaryNav: boolean;
    readyTestId?: string;
  }
): Promise<void> {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.goto(`${baseUrl}${route}`, {
    waitUntil: options.readyTestId ? "domcontentloaded" : "networkidle"
  });

  await page.locator(".sv-root").first().waitFor({ state: "visible" });
  if (options.readyTestId) {
    await page.getByTestId(options.readyTestId).waitFor({ state: "visible" });
  }
  await page.evaluate(() => document.fonts.ready);

  const metrics = await page.evaluate((expectPrimaryNav) => {
    const svRoot = document.querySelector(".sv-root");
    const rootStyle = svRoot ? window.getComputedStyle(svRoot) : null;
    const bodyStyle = window.getComputedStyle(document.body);
    const htmlStyle = window.getComputedStyle(document.documentElement);
    const loadedFonts = Array.from(document.fonts)
      .filter((face) => face.status === "loaded")
      .map((face) => face.family.replace(/["']/g, ""));

    const navEl = document.querySelector("header nav.sv-nav");
    const navStyle = navEl ? window.getComputedStyle(navEl) : null;
    const navRect = navEl ? navEl.getBoundingClientRect() : null;
    const navLinkBounds = navEl
      ? Array.from(navEl.querySelectorAll("a")).map((link) => {
          const r = link.getBoundingClientRect();
          return {
            text: link.textContent?.trim() ?? "",
            left: r.left,
            right: r.right,
            width: r.width,
            height: r.height
          };
        })
      : [];

    const navToggleEl = document.querySelector("header .sv-nav-toggle");
    const navToggleStyle = navToggleEl ? window.getComputedStyle(navToggleEl) : null;
    const navToggleRect = navToggleEl ? navToggleEl.getBoundingClientRect() : null;

    return {
      svRootCount: document.querySelectorAll(".sv-root").length,
      bodyBg: bodyStyle.backgroundColor,
      rootBg: rootStyle?.backgroundColor ?? null,
      tokenSurface: htmlStyle.getPropertyValue("--sv-dark-surface").trim(),
      tokenLime: htmlStyle.getPropertyValue("--sv-acid-lime").trim(),
      loadedFonts: [...new Set(loadedFonts)],
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      innerWidth: window.innerWidth,
      nav: expectPrimaryNav
        ? {
            present: Boolean(navEl),
            display: navStyle?.display ?? null,
            visibility: navStyle?.visibility ?? null,
            width: navRect?.width ?? 0,
            height: navRect?.height ?? 0,
            left: navRect?.left ?? 0,
            right: navRect?.right ?? 0,
            linkBounds: navLinkBounds,
            toggleDisplay: navToggleStyle?.display ?? null,
            toggleWidth: navToggleRect?.width ?? 0
          }
        : null
    };
  }, options.expectPrimaryNav);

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
  const isStudioSettings = route === "/dashboard/workspaces" || route === "/dashboard/billing";
  const usesStudioSidebar = route === "/dashboard" || route === "/dashboard/configure" || route.startsWith("/dashboard/jobs/") ||
    route === "/dashboard/board" || route.startsWith("/dashboard/library") || route === "/dashboard/settings" || route === "/dashboard/calendar" || route === "/dashboard/report-issue" || isStudioSettings;
  if (WORKSPACE_ROUTES.some((candidate) => candidate === route)) {
    assert.ok(await page.locator('main [data-slot="card"]').count(), "[" + viewport.label + " " + route + "] expected a shared studio Card");
    if (route === "/dashboard/configure") {
      assert.equal(await page.getByLabel("YouTube source URL").getAttribute("data-slot"), "input");
    }
    if (route === "/dashboard/report-issue") {
      assert.equal(await page.getByLabel("Issue details").getAttribute("data-slot"), "textarea");
      assert.equal(await page.getByRole("button", { name: "Copy report" }).getAttribute("data-slot"), "button");
    }
  } else if (route === "/") {
    assert.equal(await page.locator('[data-slot="card"]').count(), 0, "Studio primitives must not affect the public landing page");
  }
  if (isStudioSettings) {
    const desktop = viewport.width >= 1024;
    if (!desktop) await page.getByRole("button", { name: "Open workspace menu" }).click();
    const nav = page.getByRole("navigation", { name: desktop ? "Workspace navigation" : "Mobile workspace navigation", exact: true });
    const expected = route === "/dashboard/workspaces" ? "Workspaces" : "Billing and Minute Usage";
    const active = nav.getByRole("link", { name: expected, exact: true });
    assert.equal(await active.getAttribute("aria-current"), "page");
    assert.equal(await nav.locator('[aria-current="page"]').count(), 1);
    assert.equal(await nav.getByRole("link", { name: "Home · Dashboard" }).count(), 1);
    if (desktop) {
      await page.getByRole("button", { name: "Minimize sidebar" }).click();
      await page.getByRole("button", { name: "Expand sidebar" }).click();
    } else {
      const header = page.getByTestId("app-header");
      assert.equal(await header.getByRole("button", { name: /^Change workspace/ }).count(), 1);
      assert.equal(await header.getByRole("button", { name: "Sign out" }).count(), 1);
      await page.keyboard.press("Escape");
    }
  }
  const expectedRootBg = usesStudioSidebar ? "rgb(16, 17, 18)" : "rgb(7, 7, 7)";
  assert.equal(
    metrics.rootBg,
    expectedRootBg,
    `[${viewport.label} ${route}] expected .sv-root background ${expectedRootBg}, got ${metrics.rootBg}`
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
    metrics.scrollWidth <= metrics.innerWidth &&
      metrics.scrollWidth <= metrics.clientWidth,
    `[${viewport.label} ${route}] horizontal overflow detected: scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth}, clientWidth=${metrics.clientWidth}`
  );

  if (metrics.nav) {
    assert.equal(
      metrics.nav.present,
      true,
      `[${viewport.label} ${route}] expected header nav.sv-nav to exist`
    );
    if (viewport.width >= (usesStudioSidebar ? 1024 : 768)) {
      assert.notEqual(
        metrics.nav.display,
        "none",
        `[${viewport.label} ${route}] expected nav.sv-nav to be visible at ${viewport.width}px`
      );
      assert.equal(
        metrics.nav.visibility,
        "visible",
        `[${viewport.label} ${route}] expected nav.sv-nav visibility=visible`
      );
      assert.ok(
        metrics.nav.width > 0 && metrics.nav.height > 0,
        `[${viewport.label} ${route}] expected non-zero nav.sv-nav bounds, got ${JSON.stringify(metrics.nav)}`
      );
      assert.ok(
        metrics.nav.left >= 0 && metrics.nav.right <= metrics.innerWidth,
        `[${viewport.label} ${route}] nav.sv-nav clipped viewport: left=${metrics.nav.left}, right=${metrics.nav.right}, innerWidth=${metrics.innerWidth}`
      );
      assert.ok(
        metrics.nav.linkBounds.length >= 3,
        `[${viewport.label} ${route}] expected navigation links inside nav.sv-nav`
      );
      for (const link of metrics.nav.linkBounds) {
        assert.ok(
          link.width > 0 &&
            link.height > 0 &&
            link.left >= 0 &&
            link.right <= metrics.innerWidth,
          `[${viewport.label} ${route}] nav link "${link.text}" outside viewport bounds: ${JSON.stringify(link)}`
        );
      }
      assert.equal(
        metrics.nav.toggleDisplay,
        "none",
        `[${viewport.label} ${route}] expected mobile nav toggle to be hidden at ${viewport.width}px`
      );
    } else {
      assert.equal(
        metrics.nav.display,
        "none",
        `[${viewport.label} ${route}] expected desktop nav.sv-nav hidden on mobile`
      );
      assert.notEqual(
        metrics.nav.toggleDisplay,
        "none",
        `[${viewport.label} ${route}] expected mobile nav toggle visible on mobile`
      );
      assert.ok(
        metrics.nav.toggleWidth > 0,
        `[${viewport.label} ${route}] expected mobile nav toggle non-zero width`
      );
    }
  }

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
  const gate = createGatedScoringPort();
  const server = await startE2eServer({
    transcriptionScoring: gate.port,
    queueOptions: { stageDelayMs: 30 }
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  try {
    for (const route of PUBLIC_ROUTES) {
      for (const viewport of VIEWPORTS) {
        await auditRouteAtViewport(page, server.baseUrl, route, viewport, {
          expectPrimaryNav: true
        });
      }
    }

    for (const route of AUTH_ROUTES) {
      for (const viewport of [...VIEWPORTS, NARROW_AUTH_VIEWPORT]) {
        await auditRouteAtViewport(page, server.baseUrl, route, viewport, {
          expectPrimaryNav: false
        });
        if (route === "/auth/callback" || route === "/verify-email") {
          assert.equal(await page.getByRole("heading", { level: 1, name: "Verification error" }).count(), 1);
        }
      }
    }

    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`${server.baseUrl}/pricing`);
    const comparison = page.getByRole("region", { name: "Full plan capability comparison" });
    await comparison.press("ArrowRight");
    await page.waitForFunction(() => {
      const region = document.activeElement;
      return region?.getAttribute("aria-label") === "Full plan capability comparison" &&
        region.scrollLeft > 0;
    });
    assert.equal(await comparison.evaluate((element) => element.matches(":focus-visible")), true);
    await page.keyboard.press("Tab");
    assert.equal(await comparison.evaluate((element) => document.activeElement === element), false);

    await page.setViewportSize({ width: 1280, height: 800 });
    await signupAndVerifyOwner(page, server.baseUrl, "audit.owner@example.com");

    for (const route of WORKSPACE_ROUTES) {
      for (const viewport of VIEWPORTS) {
        await auditRouteAtViewport(page, server.baseUrl, route, viewport, {
          expectPrimaryNav: true
        });
      }
    }

    // Create a real Configure -> Job (/dashboard/jobs/:id) -> Project (/dashboard/projects/:id) flow
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${server.baseUrl}/dashboard/configure`, { waitUntil: "networkidle" });
    await page
      .getByLabel("YouTube source URL")
      .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await page.getByTestId("generate-clips-btn").click();
    await page.waitForURL("**/dashboard/jobs/**");
    await gate.waitForTranscribe();
    await page.getByTestId("job-stage-card").waitFor({ state: "visible" });

    const jobRoute = new URL(page.url()).pathname;
    const jobId = jobRoute.split("/").pop()!;
    for (const viewport of VIEWPORTS) {
      await auditRouteAtViewport(page, server.baseUrl, jobRoute, viewport, {
        expectPrimaryNav: true,
        readyTestId: "job-stage-card"
      });
    }

    const headers = await getBearerHeaders(page);
    gate.releaseTranscribe();
    await server.instance.services.queue.waitForIdle();

    const jobStatusRes = await page.request.get(`${server.baseUrl}/api/jobs/${jobId}`, {
      headers
    });
    assert.equal(jobStatusRes.status(), 200);
    const jobStatusJson = (await jobStatusRes.json()) as {
      job: { projectId: string; status: string };
    };
    assert.equal(jobStatusJson.job.status, "completed");

    const projectRoute = `/dashboard/projects/${jobStatusJson.job.projectId}`;
    for (const viewport of VIEWPORTS) {
      await auditRouteAtViewport(page, server.baseUrl, projectRoute, viewport, {
        expectPrimaryNav: true,
        readyTestId: "moment-ranked-list"
      });
    }
  } finally {
    gate.releaseTranscribe();
    await context.close();
    await server.close();
  }
}
