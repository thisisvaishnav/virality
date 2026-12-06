import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import {
  StubRenderAdapter,
  StubTranscriptionScoringAdapter
} from "../../src/server/adapters/stubs.js";
import { startE2eServer } from "./harness.js";

export async function runLandingDemoE2e(browser: Browser): Promise<void> {
  // 1. Sample switching, moment & 5-factor score inspection, clip preview, zero backend compute, and signup gating
  {
    let analyzeCalls = 0;
    let renderCalls = 0;
    const baseTranscription = new StubTranscriptionScoringAdapter();
    const baseRender = new StubRenderAdapter();

    const server = await startE2eServer({
      transcriptionScoring: {
        analyze: async (input) => {
          analyzeCalls += 1;
          return baseTranscription.analyze(input);
        }
      },
      render: {
        renderClip: async (input) => {
          renderCalls += 1;
          return baseRender.renderClip(input);
        }
      }
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();

    const apiRequestsAfterLoad: string[] = [];
    let trackingNetwork = false;
    page.on("request", (req) => {
      if (!trackingNetwork) {
        return;
      }
      const url = new URL(req.url());
      if (url.pathname.startsWith("/api/")) {
        apiRequestsAfterLoad.push(`${req.method()} ${url.pathname}`);
      }
    });

    try {
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });
      trackingNetwork = true;

      const demo = page.getByTestId("interactive-demo-slot");
      await demo.waitFor({ state: "visible" });

      const initialText = (await demo.textContent()) ?? "";
      assert.match(initialText, /This is what .ready-to-approve. looks like/);
      assert.match(initialText, /Sample video/);
      assert.match(initialText, /Builder Roundtable Ep\. 18/);
      assert.equal(
        await demo.getByTestId("demo-score-breakdown").count(),
        0,
        "Score breakdown should stay collapsed until visitor clicks a moment or breakdown toggle"
      );

      // On-demand score breakdown toggle on moment #1
      await demo.getByRole("button", { name: /Inspect 5-factor score breakdown/i }).click();
      await demo.getByTestId("demo-score-breakdown").waitFor({ state: "visible" });
      assert.match(
        (await demo.getByTestId("demo-score-breakdown").textContent()) ?? "",
        /Starts mid-claim with zero intro throat-clearing/
      );

      // Switch to Interview sample
      await demo.getByRole("tab", { name: /Interview/i }).click();
      assert.match((await demo.textContent()) ?? "", /Founder Desk Interview/);
      assert.match((await demo.textContent()) ?? "", /Sample video · Interview/);

      // Switch to Stream sample
      await demo.getByRole("tab", { name: /Stream/i }).click();
      assert.match((await demo.textContent()) ?? "", /Live Design & Build Stream/);
      assert.match((await demo.textContent()) ?? "", /Sample video · Stream/);

      // Click second ranked moment card to inspect score breakdown + preview
      await demo
        .getByRole("button", { name: /^#2\s*·\s*47:00/i })
        .click();

      const breakdown = demo.getByTestId("demo-score-breakdown");
      await breakdown.waitFor({ state: "visible" });
      const breakdownText = (await breakdown.textContent()) ?? "";
      assert.match(breakdownText, /Why this clip works/);
      assert.match(breakdownText, /Hook/);
      assert.match(breakdownText, /Retention/);
      assert.match(breakdownText, /Emotion/);
      assert.match(breakdownText, /Clarity/);
      assert.match(breakdownText, /Trend signals/);
      assert.match(
        breakdownText,
        /Prioritized using hook, retention, emotion, clarity, and trend signals/i
      );

      // Clip preview updates to moment #2 and plays/scrubs locally without backend requests
      const preview = demo.getByTestId("demo-clip-preview");
      assert.match((await preview.textContent()) ?? "", /Stop scrubbing 90-minute VODs/);
      assert.match((await preview.textContent()) ?? "", /0:00 \/ 0:35/);

      await demo.getByRole("button", { name: /Play preview/i }).click();
      await demo.getByRole("button", { name: /Pause preview/i }).waitFor({ state: "visible" });
      await demo.getByRole("button", { name: /Pause preview/i }).click();

      // Jump to Cue 2 in self-contained clip preview and verify caption updates
      await demo.getByRole("button", { name: /Cue 2/i }).click();
      assert.match(
        (await preview.textContent()) ?? "",
        /I never scrub at 2x speed anymore/
      );

      // Switch back via timeline marker to moment #2 on Podcast
      await demo.getByRole("tab", { name: /Podcast/i }).click();
      await demo.getByRole("button", { name: /Timeline marker #2/i }).click();
      assert.match(
        (await demo.getByTestId("demo-clip-preview").textContent()) ?? "",
        /Never mix client styles again/
      );

      // Verify zero backend compute or API requests during all demo interactions
      assert.equal(analyzeCalls, 0, "Demo interactions must trigger zero transcription/scoring calls");
      assert.equal(renderCalls, 0, "Demo interactions must trigger zero render calls");
      assert.deepEqual(
        apiRequestsAfterLoad,
        [],
        `Expected zero /api requests during demo interaction, saw: ${apiRequestsAfterLoad.join(", ")}`
      );

      // Verify gated actions (Render, Edit, Publish) route to /signup without executing backend jobs
      const gatedActions = demo.getByTestId("demo-gated-actions");
      const renderLink = gatedActions.getByRole("link", { name: /Render/i });
      const editLink = gatedActions.getByRole("link", { name: /Edit/i });
      const publishLink = gatedActions.getByRole("link", { name: /Publish/i });
      await renderLink.waitFor({ state: "visible" });
      await editLink.waitFor({ state: "visible" });
      await publishLink.waitFor({ state: "visible" });
      assert.match((await editLink.getAttribute("href")) ?? "", /^\/signup/);
      assert.match((await publishLink.getAttribute("href")) ?? "", /^\/signup/);

      await renderLink.click();
      await page.waitForURL("**/signup**");
      assert.equal(analyzeCalls, 0);
      assert.equal(renderCalls, 0);
    } finally {
      await context.close();
      await server.close();
    }
  }

  // 2. Mobile layout (375px), keyboard focus, and reduced-motion behavior on interactive demo
  {
    const server = await startE2eServer();
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    const page = await context.newPage();

    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(server.baseUrl, { waitUntil: "networkidle" });

      const demo = page.getByTestId("interactive-demo-slot");
      await demo.waitFor({ state: "visible" });

      // Keyboard navigation on sample tab
      const interviewTab = demo.getByRole("tab", { name: /Interview/i });
      await interviewTab.focus();
      await page.keyboard.press("Enter");
      assert.equal(await interviewTab.getAttribute("aria-selected"), "true");
      assert.match((await demo.textContent()) ?? "", /Founder Desk Interview/);

      // No horizontal overflow at 375px
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      }));
      assert.ok(
        overflow.scrollWidth <= overflow.innerWidth,
        `Mobile horizontal overflow detected: ${JSON.stringify(overflow)}`
      );
    } finally {
      await context.close();
      await server.close();
    }
  }
}
