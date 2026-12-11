import assert from "node:assert/strict";
import axe, { type AxeResults } from "axe-core";
import type { Browser, Page } from "playwright-core";
import { signupAndVerifyOwner, startE2eServer } from "./harness.js";

const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1280, height: 900 }, isMobile: false },
  { name: "mobile", viewport: { width: 390, height: 844 }, isMobile: true }
] as const;

const PUBLIC_ROUTES = ["/", "/pricing", "/faq", "/privacy", "/signup", "/login"] as const;
const STUDIO_ROUTES = [
  { path: "/app", readyTestId: "dashboard-intake-panel" },
  { path: "/app/configure", readyTestId: "source-ingestion-panel" },
  { path: "/app/library", readyTestId: "clip-library" },
  { path: "/app/library/favorites", readyTestId: "clip-library" },
  { path: "/app/workspaces", readyTestId: "workspaces-list-section" },
  { path: "/app/board", readyTestId: "board-filter-scheduled" },
  { path: "/app/billing", readyTestId: "billing-current-plan-badge" },
  { path: "/app/settings" },
  { path: "/app/shortcuts" },
  { path: "/app/help" },
  { path: "/app/report-issue" }
] as const;

async function auditA11y(page: Page, label: string, findings: string[]): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.addScriptTag({ content: axe.source });
  const result = await page.evaluate(async (): Promise<AxeResults> => {
    const { axe: browserAxe } = window as Window & { axe?: typeof axe };
    if (!browserAxe) {
      throw new Error("axe-core script did not initialize.");
    }
    return browserAxe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      resultTypes: ["violations"]
    });
  });

  for (const violation of result.violations) {
    const targets = violation.nodes.map((node) => [node.target.join(" > "), node.failureSummary, node.html].join(" | ")).sort();
    findings.push(`[${label}] axe ${violation.id} (${violation.impact ?? "unknown"}): ${targets.join(", ")}`);
  }
}

export async function runQualityGuardsE2e(browser: Browser): Promise<void> {
  const { baseUrl, close } = await startE2eServer();
  const findings: string[] = [];

  try {
    for (const { name, viewport, isMobile } of VIEWPORTS) {
      const context = await browser.newContext({ viewport, isMobile, hasTouch: isMobile, serviceWorkers: "block" });
      try {
        await context.route("**/*", async (route) => {
          const url = new URL(route.request().url());
          if (url.origin === baseUrl) {
            await route.continue();
            return;
          }
          // Browser-side third-party content is never requested over the network.
          await route.fulfill({ status: 200, body: "" });
        });

        const page = await context.newPage();
        let label: string = name;
        let settingUpOwner = false;
        page.on("pageerror", (error) => findings.push(`[${label}] page error: ${error.message}`));
        page.on("console", (message) => {
          if (message.type() !== "error") return;
          const location = message.location().url;
          if (
            settingUpOwner &&
            location === `${baseUrl}/api/auth/me` &&
            message.text() === "Failed to load resource: the server responded with a status of 401 (Unauthorized)"
          ) {
            // The unverified fixture owner is deliberately unauthorized before email confirmation.
            return;
          }
          findings.push(`[${label}] console error: ${message.text()} (${location})`);
        });

        async function checkRoute(path: string, readyTestId?: string): Promise<void> {
          label = `${name} ${path}`;
          const response = await page.goto(`${baseUrl}${path}`, { waitUntil: "networkidle" });
          assert.equal(response?.status(), 200, `[${label}] HTTP status`);
          assert.equal(new URL(page.url()).pathname, path, `[${label}] unexpected redirect`);
          await page.locator(".sv-root").waitFor({ state: "visible" });
          if (readyTestId) {
            await page.getByTestId(readyTestId).waitFor({ state: "visible" });
          }
          await auditA11y(page, label, findings);
        }

        for (const route of PUBLIC_ROUTES) {
          await checkRoute(route);
        }

        label = `${name} signup and email verification`;
        settingUpOwner = true;
        await signupAndVerifyOwner(page, baseUrl, `quality-${name}@example.com`);
        settingUpOwner = false;

        for (const route of STUDIO_ROUTES) {
          await checkRoute(route.path, "readyTestId" in route ? route.readyTestId : undefined);
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await close();
  }

  if (findings.length > 0) {
    assert.fail(`Browser quality issues:\n${[...new Set(findings)].join("\n")}`);
  }
}
