import { execSync } from "node:child_process";
import { runStudioControlsE2e } from "./studio-controls.e2e.js";
import { runRouteMatrixE2e } from "./route-matrix.e2e.js";
import { runMalformedRouteE2e } from "./malformed-route.e2e.js";
import { runFormErrorsE2e } from "./form-errors.e2e.js";
import { runLinkAuditE2e } from "./link-audit.e2e.js";
import { runQualityGuardsE2e } from "./quality-guards.e2e.js";
import { launchBrowser } from "./harness.js";
import { runAuthOnboardingE2e } from "./auth-onboarding.e2e.js";
import { runBillingMinutesE2e } from "./billing-minutes.e2e.js";
import { runFreeTrialE2e } from "./free-trial.e2e.js";
import { runLandingPageE2e } from "./landing-page.e2e.js";
import { runMomentReviewE2e } from "./moment-review.e2e.js";
import { runPublishingBoardE2e } from "./publishing-board.e2e.js";
import { runRenderEditorE2e } from "./render-editor.e2e.js";
import { runRetentionDeletionE2e } from "./retention-deletion.e2e.js";
import { runSourceConfigureE2e } from "./source-configure.e2e.js";
import { runWaitingSurfaceE2e } from "./waiting-surface.e2e.js";
import { runWorkspacesE2e } from "./workspaces.e2e.js";
import { runSeatAuthE2e } from "./seat-auth.e2e.js";
import { runAnalyticsBenchmarkE2e } from "./analytics-benchmark.e2e.js";
import { runDesignSystemAuditE2e } from "./design-system-audit.e2e.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (!args.includes("--skip-build")) {
    execSync("pnpm vite build", { stdio: "inherit" });
  }

  const browser = await launchBrowser();
  try {
    const suites: Array<{ name: string; run: () => Promise<void> }> = [
      { name: "studio-controls", run: () => runStudioControlsE2e(browser) },
      { name: "route-matrix", run: () => runRouteMatrixE2e(browser) },
      { name: "malformed-route", run: () => runMalformedRouteE2e(browser) },
      { name: "form-errors", run: () => runFormErrorsE2e(browser) },
      { name: "link-audit", run: () => runLinkAuditE2e(browser) },
      { name: "quality-guards", run: () => runQualityGuardsE2e(browser) },
      {
        name: "auth-onboarding",
        run: () => runAuthOnboardingE2e(browser)
      },
      {
        name: "landing-page",
        run: () => runLandingPageE2e(browser)
      },
      {
        name: "source-configure",
        run: () => runSourceConfigureE2e(browser)
      },
      {
        name: "moment-review",
        run: () => runMomentReviewE2e(browser)
      },
      {
        name: "waiting-surface",
        run: () => runWaitingSurfaceE2e(browser)
      },
      {
        name: "render-editor",
        run: () => runRenderEditorE2e(browser)
      },
      {
        name: "billing-minutes",
        run: () => runBillingMinutesE2e(browser)
      },
      {
        name: "free-trial",
        run: () => runFreeTrialE2e(browser)
      },
      {
        name: "workspaces",
        run: () => runWorkspacesE2e(browser)
      },
      {
        name: "seat-auth",
        run: () => runSeatAuthE2e(browser)
      },
      {
        name: "publishing-board",
        run: () => runPublishingBoardE2e(browser)
      },
      {
        name: "retention-deletion",
        run: () => runRetentionDeletionE2e(browser)
      },
      {
        name: "analytics-benchmark",
        run: () => runAnalyticsBenchmarkE2e(browser)
      },
      {
        name: "design-system-audit",
        run: () => runDesignSystemAuditE2e(browser)
      }
    ];

    const filters = args.filter((arg) => arg !== "--skip-build")
      .map((arg) => arg.trim().toLowerCase()).filter(Boolean);
    const selectedSuites =
      filters.length > 0
        ? suites.filter((s) => filters.some((f) => s.name.includes(f)))
        : suites;

    for (const suite of selectedSuites) {
      const startedAt = Date.now();
      await suite.run();
      const elapsedMs = Date.now() - startedAt;
      process.stdout.write(`PASS e2e/${suite.name} (${elapsedMs}ms)\n`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `E2E failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`
  );
  process.exitCode = 1;
});
