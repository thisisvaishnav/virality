import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import type { SentEmail, TranscriptionScoringPort } from "../../src/server/adapters/ports.js";
import { StubTranscriptionScoringAdapter } from "../../src/server/adapters/stubs.js";
import {
  signupAndVerifyOwner,
  startE2eServer,
  upgradeToProViaApi
} from "./harness.js";

function createGatedScoringPort(): {
  port: TranscriptionScoringPort;
  waitForTranscribe: () => Promise<void>;
  releaseTranscribe: () => void;
  resetGate: () => void;
} {
  const stub = new StubTranscriptionScoringAdapter();
  let shouldGate = true;
  let enteredResolve: () => void = () => {};
  let releaseResolve: () => void = () => {};
  let enteredPromise = new Promise<void>((resolve) => {
    enteredResolve = resolve;
  });
  let releasePromise = new Promise<void>((resolve) => {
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
    releaseTranscribe: () => releaseResolve(),
    resetGate: () => {
      shouldGate = true;
      enteredPromise = new Promise<void>((resolve) => {
        enteredResolve = resolve;
      });
      releasePromise = new Promise<void>((resolve) => {
        releaseResolve = resolve;
      });
    }
  };
}

export async function runWaitingSurfaceE2e(browser: Browser): Promise<void> {
  // Flow 1: Real stage transitions, expandable tech details, congestion notice, safe-to-leave + background email link
  {
    const gate = createGatedScoringPort();
    const server = await startE2eServer({
      transcriptionScoring: gate.port,
      queueOptions: {
        stageDelayMs: 30,
        forceCongested: true
      }
    });
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await signupAndVerifyOwner(page, server.baseUrl, "wait.short@example.com");
      await page.getByRole("link", { name: "Add video & configure" }).click();
      await page.waitForURL("**/app/configure");

      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
      await page.getByTestId("generate-clips-btn").click();
      await page.waitForURL("**/app/jobs/**");
      await gate.waitForTranscribe();
      await page.getByTestId("job-stage-card").waitFor({ state: "visible" });

      // Verify skeuomorphic hardware chassis surfaces, :focus-visible ring, and zero desktop/mobile overflow
      const waitHardware = await page.evaluate(() => {
        const root = document.querySelector(".sv-root");
        const stageCard = document.querySelector('[data-testid="job-stage-card"]');
        const leaveNotice = document.querySelector('[data-testid="safe-to-leave-notice"]');
        const tipsCard = document.querySelector('[data-testid="waiting-tips-card"]');
        return {
          hasSvRoot: Boolean(root),
          stageIsChassis: Boolean(stageCard?.classList.contains("skeuo-chassis")),
          leaveIsChassis: Boolean(leaveNotice?.classList.contains("skeuo-chassis")),
          tipsIsChassis: Boolean(tipsCard?.classList.contains("skeuo-chassis")),
          screwCount: stageCard?.querySelectorAll(".skeuo-screw").length ?? 0,
          overflowX: document.documentElement.scrollWidth - window.innerWidth
        };
      });
      assert.equal(waitHardware.hasSvRoot, true);
      assert.equal(waitHardware.stageIsChassis, true, "Expected skeuo-chassis on job-stage-card");
      assert.equal(waitHardware.leaveIsChassis, true, "Expected skeuo-chassis on safe-to-leave-notice");
      assert.equal(waitHardware.tipsIsChassis, true, "Expected skeuo-chassis on waiting-tips-card");
      assert.equal(waitHardware.screwCount, 4, "Expected 4 corner screws on job-stage-card");
      assert.ok(
        waitHardware.overflowX <= 0,
        `Expected no horizontal overflow on desktop /app/jobs, got ${waitHardware.overflowX}`
      );

      await page.keyboard.press("Tab");
      await page.getByTestId("job-technical-details-toggle").focus();
      const toggleFocus = await page.getByTestId("job-technical-details-toggle").evaluate((el) => ({
        matchesFocusVisible: el.matches(":focus-visible"),
        boxShadow: window.getComputedStyle(el).boxShadow
      }));
      assert.equal(toggleFocus.matchesFocusVisible, true);
      assert.notEqual(toggleFocus.boxShadow, "none", "Expected :focus-visible box-shadow on details toggle");

      await page.setViewportSize({ width: 375, height: 812 });
      const waitMobileOverflowX = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      assert.ok(
        waitMobileOverflowX <= 0,
        `Expected no horizontal overflow on 375px mobile /app/jobs, got ${waitMobileOverflowX}`
      );
      await page.setViewportSize({ width: 1280, height: 720 });

      // Short wait (<1m): waiting game must NOT appear
      assert.equal(await page.getByTestId("waiting-game-card").count(), 0);

      // Friendly stage, progress bar, ETA, and congestion notice
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="job-friendly-stage"]');
        return el?.textContent?.includes("Listening to the audio") ?? false;
      });
      assert.equal(
        await page.getByTestId("job-progress-pct").textContent(),
        "60%"
      );
      await page.getByTestId("job-eta").waitFor({ state: "visible" });
      const congestionText =
        (await page.getByTestId("job-congestion-notice").textContent()) ?? "";
      assert.match(congestionText, /high demand/i);

      // Expandable technical details
      assert.equal(await page.getByTestId("job-technical-details").count(), 0);
      await page.getByTestId("job-technical-details-toggle").click();
      const techText =
        (await page.getByTestId("job-technical-details").textContent()) ?? "";
      assert.match(techText, /Stage=transcribing/);

      // Rotating tips + safe-to-leave notice
      const firstTip =
        (await page.getByTestId("waiting-tip-title").textContent()) ?? "";
      await page.getByTestId("next-waiting-tip-btn").click();
      const secondTip =
        (await page.getByTestId("waiting-tip-title").textContent()) ?? "";
      assert.notEqual(firstTip, secondTip);
      await page.getByTestId("safe-to-leave-notice").waitFor({ state: "visible" });

      // Leave waiting page safely -> go to Dashboard and verify job continues in background
      await page.getByTestId("leave-wait-page-link").click();
      await page.waitForURL((url) => url.pathname === "/app");
      await page.getByTestId("dashboard-processing-queue").waitFor({ state: "visible" });

      // Release background job and verify completion email with direct link
      gate.releaseTranscribe();
      await server.instance.services.queue.waitForIdle();

      const outboxRes = await page.request.get(
        `${server.baseUrl}/api/dev/outbox?to=${encodeURIComponent("wait.short@example.com")}`
      );
      const outboxJson = (await outboxRes.json()) as { emails: SentEmail[] };
      const completeEmail = outboxJson.emails.find((m) => m.kind === "job_complete");
      assert.ok(completeEmail && completeEmail.kind === "job_complete");
      assert.match(completeEmail.projectUrl, /^\/app\/projects\//);

      // Opening email direct link navigates straight to results
      await page.goto(`${server.baseUrl}${completeEmail.projectUrl}`, {
        waitUntil: "networkidle"
      });
      await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });
    } finally {
      gate.releaseTranscribe();
      await context.close();
      await server.close();
    }
  }

  // Flow 2: Meaningful >1m wait game (muted by default, "Your clips are ready" interruption, title update, permanent hide)
  {
    const gate = createGatedScoringPort();
    const server = await startE2eServer({
      transcriptionScoring: gate.port,
      queueOptions: {
        stageDelayMs: 30
      }
    });
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await signupAndVerifyOwner(page, server.baseUrl, "wait.game@example.com");
      // Long 45m multi-run waiting-game test exercises paid Pro capacity
      await upgradeToProViaApi(page, server.baseUrl);
      await page.getByRole("link", { name: "Add video & configure" }).click();
      await page.waitForURL("**/app/configure");

      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=long_vid_001");
      await page.getByTestId("generate-clips-btn").click();
      await page.waitForURL("**/app/jobs/**");

      await gate.waitForTranscribe();
      await page.getByTestId("waiting-game-card").waitFor({ state: "visible" });

      // Verify WaitingGame skeuomorphic chassis, palette, focus ring, and 375px mobile zero overflow
      const gameHardware = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="waiting-game-card"]');
        const canvas = document.querySelector('[data-testid="waiting-game-canvas"]') as HTMLCanvasElement | null;
        const ctx = canvas?.getContext("2d");
        const pixel = ctx ? Array.from(ctx.getImageData(2, 2, 1, 1).data) : null;
        return {
          isChassis: Boolean(card?.classList.contains("skeuo-chassis")),
          screwCount: card?.querySelectorAll(".skeuo-screw").length ?? 0,
          canvasWidth: canvas?.width ?? 0,
          canvasHeight: canvas?.height ?? 0,
          bgPixelRgb: pixel ? pixel.slice(0, 3) : null
        };
      });
      assert.equal(gameHardware.isChassis, true, "Expected skeuo-chassis on waiting-game-card");
      assert.equal(gameHardware.screwCount, 4, "Expected 4 corner screws on waiting-game-card");
      assert.equal(gameHardware.canvasWidth, 420);
      assert.equal(gameHardware.canvasHeight, 180);
      assert.deepEqual(
        gameHardware.bgPixelRgb,
        [7, 7, 7],
        `Expected skeuo canvas background #070707 (7,7,7), got ${JSON.stringify(gameHardware.bgPixelRgb)}`
      );

      await page.setViewportSize({ width: 375, height: 812 });
      const gameMobileOverflowX = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      assert.ok(
        gameMobileOverflowX <= 0,
        `Expected no horizontal overflow on 375px mobile WaitingGame, got ${gameMobileOverflowX}`
      );
      await page.setViewportSize({ width: 1280, height: 720 });

      await page.keyboard.press("Tab");
      await page.getByTestId("waiting-game-start").focus();
      const gameStartFocus = await page.getByTestId("waiting-game-start").evaluate((el) => ({
        matchesFocusVisible: el.matches(":focus-visible"),
        boxShadow: window.getComputedStyle(el).boxShadow
      }));
      assert.equal(gameStartFocus.matchesFocusVisible, true);
      assert.notEqual(gameStartFocus.boxShadow, "none", "Expected :focus-visible box-shadow on waiting-game-start");

      // Sound is OFF by default and toggleable
      const soundBtn = page.getByTestId("waiting-game-sound-toggle");
      assert.equal(await soundBtn.getAttribute("aria-pressed"), "false");
      assert.match((await soundBtn.textContent()) ?? "", /Sound: Off/);
      await soundBtn.click();
      assert.equal(await soundBtn.getAttribute("aria-pressed"), "true");
      await soundBtn.click();
      assert.equal(await soundBtn.getAttribute("aria-pressed"), "false");

      // Start and play the original client-side game
      await page.getByTestId("waiting-game-start").click();
      await page.getByTestId("game-lane-0").click();
      await page.getByTestId("game-lane-2").click();

      // Complete job while playing -> clear "Your clips are ready" interruption + title update
      gate.releaseTranscribe();
      await page.getByTestId("waiting-game-ready-interruption").waitFor({ state: "visible" });
      const interruptionText =
        (await page.getByTestId("waiting-game-ready-interruption").textContent()) ?? "";
      assert.match(interruptionText, /Your clips are ready/);
      assert.match(await page.title(), /Your clips are ready/);

      await page.getByTestId("waiting-game-view-clips-btn").click();
      await page.waitForURL("**/app/projects/**");
      await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });

      // Second >1m run: permanently hide waiting game and verify it stays hidden across reloads
      gate.resetGate();
      await page.goto(`${server.baseUrl}/app/configure`, { waitUntil: "networkidle" });
      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=long_vid_002");
      await page.getByTestId("generate-clips-btn").click();
      await page.waitForURL("**/app/jobs/**");

      await gate.waitForTranscribe();
      await page.getByTestId("waiting-game-card").waitFor({ state: "visible" });
      await page.getByTestId("hide-waiting-game-btn").click();

      await page.waitForFunction(() => {
        return document.querySelector('[data-testid="waiting-game-card"]') === null;
      });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("job-stage-card").waitFor({ state: "visible" });
      assert.equal(await page.getByTestId("waiting-game-card").count(), 0);

      gate.releaseTranscribe();
      await server.instance.services.queue.waitForIdle();
    } finally {
      gate.releaseTranscribe();
      await context.close();
      await server.close();
    }
  }
}
