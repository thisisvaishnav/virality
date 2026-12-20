import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright-core";
import type { SourceIngestResultDto } from "../../src/shared/types.js";
import type { SentEmail, TranscriptionScoringPort } from "../../src/server/adapters/ports.js";
import { StubTranscriptionScoringAdapter } from "../../src/server/adapters/stubs.js";
import {
  getBearerHeaders,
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

function resolveWaitingGameChunkFilename(): string {
  const assetsDir = fileURLToPath(new URL("../../dist/client/assets", import.meta.url));
  const files = readdirSync(assetsDir);
  const waitingChunks = files.filter((file) => /^WaitingGame-[^/]+\.js$/.test(file));
  const indexChunks = files.filter((file) => /^index-[^/]+\.js$/.test(file));

  assert.equal(waitingChunks.length, 1, "Expected a single WaitingGame lazy chunk in dist/client/assets");
  assert.equal(indexChunks.length, 1, "Expected a single main index chunk in dist/client/assets");

  const waitingChunk = waitingChunks[0]!;
  const indexChunk = indexChunks[0]!;
  const waitingBundle = readFileSync(path.join(assetsDir, waitingChunk), "utf8");
  const indexBundle = readFileSync(path.join(assetsDir, indexChunk), "utf8");

  assert.match(waitingBundle, /waiting-game-card/);
  assert.match(waitingBundle, /waiting-game-flap-btn/);
  assert.doesNotMatch(indexBundle, /waiting-game-card/);
  assert.doesNotMatch(indexBundle, /waiting-game-flap-btn/);

  return waitingChunk;
}

function trackAssetJsRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("/assets/") && url.endsWith(".js")) {
      urls.push(url);
    }
  });
  return urls;
}

function countChunkRequests(urls: readonly string[], chunkFilename: string): number {
  const suffix = `/assets/${chunkFilename}`;
  return urls.filter((url) => new URL(url).pathname === suffix).length;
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
      await page.waitForURL("**/dashboard/configure");

      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
      const dropCommittedResponse = async (route: import("playwright-core").Route) => {
        const upstream = await route.fetch();
        assert.equal(upstream.status(), 202);
        await route.abort("connectionreset");
      };
      await page.route("**/api/projects/*/analyze", dropCommittedResponse, { times: 1 });
      await page.getByTestId("generate-clips-btn").click();
      await page.waitForURL("**/dashboard/jobs/**");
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
        `Expected no horizontal overflow on desktop /dashboard/jobs, got ${waitHardware.overflowX}`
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
        `Expected no horizontal overflow on 375px mobile /dashboard/jobs, got ${waitMobileOverflowX}`
      );
      await page.setViewportSize({ width: 1280, height: 720 });

      // Short waits get the same optional game.
      await page.getByTestId("waiting-game-card").waitFor({ state: "visible" });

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
      await page.waitForURL((url) => url.pathname === "/dashboard");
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
      assert.match(completeEmail.projectUrl, /^\/dashboard\/projects\//);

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
      await page.waitForURL("**/dashboard/configure");

      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=long_vid_001");
      await page.getByTestId("generate-clips-btn").click();
      await page.waitForURL("**/dashboard/jobs/**");

      await gate.waitForTranscribe();
      await page.getByTestId("waiting-game-card").waitFor({ state: "visible" });

      await page.getByRole("navigation", { name: "Breadcrumb" }).waitFor({ state: "visible" });
      assert.equal(await page.getByTestId("app-header").getByRole("link", { name: "Home · Dashboard" }).isVisible(), true);
      const stageCard = page.getByTestId("job-stage-card");
      const gameCard = page.getByTestId("waiting-game-card");
      let [stageBounds, gameBounds] = await Promise.all([stageCard.boundingBox(), gameCard.boundingBox()]);
      assert.ok(stageBounds && gameBounds && stageBounds.x + stageBounds.width < gameBounds.x,
        "Desktop processing card and game must sit side by side");
      const desktop = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      [stageBounds, gameBounds] = await Promise.all([stageCard.boundingBox(), gameCard.boundingBox()]);
      assert.ok(stageBounds && gameBounds && stageBounds.y + stageBounds.height < gameBounds.y,
        "Mobile must show processing progress before the game");
      if (desktop) await page.setViewportSize(desktop);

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
      assert.equal(gameHardware.canvasWidth, 360);
      assert.equal(gameHardware.canvasHeight, 640);
      assert.deepEqual(
        gameHardware.bgPixelRgb,
        [16, 24, 47],
        `Expected the night-sky game canvas to paint before the first flap, got ${JSON.stringify(gameHardware.bgPixelRgb)}`
      );

      const checkPortraitGame = async () => {
        const canvas = page.getByTestId("waiting-game-canvas");
        const box = await canvas.boundingBox();
        assert.ok(box && Math.abs(box.width * 16 / 9 - box.height) < 1, "Canvas must render in 9:16");
        const start = await page.getByTestId("waiting-game-start").boundingBox();
        assert.ok(start && start.x >= box.x && start.x + start.width <= box.x + box.width);
      };
      await checkPortraitGame();
      await page.setViewportSize({ width: 375, height: 812 });
      await checkPortraitGame();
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

      // Ready state holds before gravity applies
      await page.getByTestId("waiting-game-ready-overlay").waitFor({ state: "visible" });
      await page.waitForTimeout(350);
      assert.equal(await page.getByTestId("waiting-game-gameover-overlay").count(), 0);

      // Start via Start button, then exercise Space, ArrowUp (no scroll), Flap button, and canvas tap
      await page.getByTestId("waiting-game-start").click();
      await page.waitForFunction(() => {
        return document.querySelector('[data-testid="waiting-game-ready-overlay"]') === null;
      });

      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const scrollBefore = await page.evaluate(() => window.scrollY);
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowUp");
      const scrollAfter = await page.evaluate(() => window.scrollY);
      assert.equal(scrollAfter, scrollBefore);

      await page.getByTestId("waiting-game-flap-btn").click();
      await page.getByTestId("waiting-game-canvas").click();

      // Stop flapping so gravity triggers collision -> Game Over overlay with score, best, Play Again
      await page.getByTestId("waiting-game-gameover-overlay").waitFor({ state: "visible" });
      assert.match(
        (await page.getByTestId("waiting-game-gameover-score").textContent()) ?? "",
        /Score:\s*\d+/
      );
      assert.match(
        (await page.getByTestId("waiting-game-gameover-best").textContent()) ?? "",
        /Best:\s*\d+/
      );

      // Instant Play Again returns cleanly to Ready state while job is still gated, then Space starts again
      await page.getByTestId("waiting-game-play-again").click();
      await page.getByTestId("waiting-game-ready-overlay").waitFor({ state: "visible" });
      assert.equal(await page.getByTestId("waiting-game-gameover-overlay").count(), 0);
      await page.keyboard.press("Space");
      await page.waitForFunction(() => {
        return document.querySelector('[data-testid="waiting-game-ready-overlay"]') === null;
      });

      // Lose one status response mid-job, then finish without reloading.
      let interrupted = false;
      await page.route("**/api/jobs/**", async (route) => {
        if (!interrupted && route.request().method() === "GET") {
          interrupted = true;
          await route.abort("connectionreset");
          return;
        }
        await route.continue();
      });
      await page.getByTestId("job-status-reconnecting").waitFor({ state: "visible" });
      assert.equal(interrupted, true);

      // Complete job while playing: freeze the last frame until View clips is clicked.
      gate.releaseTranscribe();
      await page.getByTestId("waiting-game-ready-interruption").waitFor({ state: "visible" });
      const interruptionText =
        (await page.getByTestId("waiting-game-ready-interruption").textContent()) ?? "";
      assert.match(interruptionText, /Your clips are ready/);
      assert.equal(await page.getByTestId("job-status-reconnecting").count(), 0);
      const canvas = page.getByTestId("waiting-game-canvas");
      const getFrame = () => canvas.evaluate((el) => {
        const frame = el as HTMLCanvasElement;
        return {
          image: frame.toDataURL(),
          alpha: frame.getContext("2d")?.getImageData(2, 2, 1, 1).data[3]
        };
      });
      const frozen = await getFrame();
      assert.equal(frozen.alpha, 255, "Completion must keep the rendered game frame");
      await page.keyboard.press("Space");
      assert.deepEqual(await getFrame(), frozen, "A flap must not alter the completed frame");
      assert.match(await page.title(), /Your clips are ready/);
      await page.waitForTimeout(350);
      assert.match(page.url(), /\/dashboard\/jobs\//);

      const previousViewport = page.viewportSize();
      await page.setViewportSize({ width: 320, height: 740 });
      const readyLink = page.getByTestId("waiting-game-view-clips-btn");
      const readyPanel = page.getByTestId("waiting-game-ready-interruption");
      const [linkBounds, panelBounds] = await Promise.all([
        readyLink.boundingBox(),
        readyPanel.boundingBox()
      ]);
      assert.ok(linkBounds && panelBounds, "Expected a visible clips link and completion panel");
      assert.ok(linkBounds.y + linkBounds.height <= panelBounds.y + panelBounds.height);
      await readyLink.click();
      await page.waitForURL("**/dashboard/projects/**");
      if (previousViewport) await page.setViewportSize(previousViewport);
      await page.getByTestId("moment-ranked-list").waitFor({ state: "visible" });

      // Second >1m run: permanently hide waiting game and verify it stays hidden across reloads
      gate.resetGate();
      await page.goto(`${server.baseUrl}/dashboard/configure`, { waitUntil: "networkidle" });
      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=long_vid_002");
      await page.getByTestId("generate-clips-btn").click();
      await page.waitForURL("**/dashboard/jobs/**");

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

  // Flow 3: Lazy chunk split, Configure preload (enabled vs permanently hidden), no re-fetch on wait, and direct job URL navigation
  {
    const waitingGameChunk = resolveWaitingGameChunkFilename();

    // 3a: Configure-only preload, optimistic game, and same round on job handoff
    {
      const gate = createGatedScoringPort();
      const server = await startE2eServer({
        transcriptionScoring: gate.port,
        queueOptions: { stageDelayMs: 30 }
      });
      const context = await browser.newContext();
      const page = await context.newPage();
      const jsRequests = trackAssetJsRequests(page);

      try {
        await signupAndVerifyOwner(page, server.baseUrl, "wait.preload.enabled@example.com");
        await page.waitForURL("**/dashboard");
        await page.waitForLoadState("networkidle");
        assert.equal(countChunkRequests(jsRequests, waitingGameChunk), 0);
        await upgradeToProViaApi(page, server.baseUrl);
        await page.waitForLoadState("networkidle");
        assert.equal(countChunkRequests(jsRequests, waitingGameChunk), 0);

        const gameReady = page.waitForResponse((response) => response.url().endsWith(waitingGameChunk));
        await page.getByRole("link", { name: "Add video & configure" }).click();
        await page.waitForURL("**/dashboard/configure");
        await gameReady;
        assert.equal(countChunkRequests(jsRequests, waitingGameChunk), 1);

        const source = page.getByLabel("YouTube source URL");
        await source.fill("https://www.youtube.com/watch?v=long_vid_preload");

        const analyzePattern = "**/api/projects/*/analyze";
        await page.route(analyzePattern, (route) => route.fulfill({
          status: 503,
          json: { error: { code: "TEST_QUEUE_UNAVAILABLE", message: "Queue temporarily unavailable." } }
        }), { times: 1 });
        await page.getByTestId("generate-clips-btn").click();
        await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });
        assert.match(page.url(), /\/dashboard\/configure/);
        await page.getByRole("button", { name: "Change source" }).click();
        assert.equal(await source.inputValue(), "https://www.youtube.com/watch?v=long_vid_preload");
        assert.equal(await page.getByTestId("waiting-game-card").count(), 0);

        let releaseEnqueue!: () => void;
        const holdEnqueue = new Promise<void>((resolve) => { releaseEnqueue = resolve; });
        await page.route(analyzePattern, async (route) => {
          await holdEnqueue;
          await route.continue();
        });
        const requestCountBeforeGenerate = jsRequests.length;
        try {
          await page.getByTestId("generate-clips-btn").click();
          await page.getByTestId("clip-analysis-starting").waitFor({ state: "visible" });
          await page.getByTestId("waiting-game-start").click();
          assert.match(page.url(), /\/dashboard\/configure/);
          await page.getByTestId("waiting-game-canvas").evaluate((canvas) => {
            canvas.dataset.handoffMarker = "same-round";
          });
        } finally {
          releaseEnqueue();
        }
        await page.waitForURL("**/dashboard/jobs/**");
        assert.equal(
          await page.getByTestId("waiting-game-canvas").getAttribute("data-handoff-marker"),
          "same-round"
        );

        await gate.waitForTranscribe();
        await page.getByTestId("waiting-game-card").waitFor({ state: "visible" });
        assert.equal(
          countChunkRequests(jsRequests.slice(requestCountBeforeGenerate), waitingGameChunk),
          0
        );

        gate.releaseTranscribe();
        await server.instance.services.queue.waitForIdle();
      } finally {
        await context.close();
        await server.close();
      }
    }

    // Home inspects a YouTube link without starting analysis. Get Clips on
    // Configure starts the game, and the same round survives the queue handoff.
    {
      const gate = createGatedScoringPort();
      const server = await startE2eServer({
        transcriptionScoring: gate.port,
        queueOptions: { stageDelayMs: 30 }
      });
      const context = await browser.newContext({ viewport: { width: 390, height: 700 }, hasTouch: true });
      const page = await context.newPage();
      let releaseEnqueue!: () => void;
      const holdEnqueue = new Promise<void>((resolve) => { releaseEnqueue = resolve; });
      let enqueueCount = 0;

      try {
        await signupAndVerifyOwner(page, server.baseUrl, "wait.quick-start@example.com");
        await upgradeToProViaApi(page, server.baseUrl);
        const home = page.getByTestId("dashboard-intake-panel");
        await home.waitFor({ state: "visible" });
        await page.setViewportSize({ width: 1280, height: 800 });
        const rail = page.getByTestId("app-header");
        const expandedRail = await rail.boundingBox();
        await page.getByRole("button", { name: "Minimize sidebar" }).click();
        const compactRail = await rail.boundingBox();
        assert.ok(expandedRail && compactRail && compactRail.width < expandedRail.width / 2);
        await page.reload({ waitUntil: "networkidle" });
        await page.getByRole("button", { name: "Expand sidebar" }).click();
        const restoredRail = await rail.boundingBox();
        assert.ok(restoredRail && restoredRail.width === expandedRail.width);
        const workspaceResponse = await page.request.post(`${server.baseUrl}/api/workspaces`, {
          headers: await getBearerHeaders(page), data: { name: "Second Studio", activate: false }
        });
        assert.ok(workspaceResponse.ok());
        await page.reload({ waitUntil: "networkidle" });
        await page.getByRole("button", { name: /Change workspace/ }).click();
        const picker = page.getByRole("group", { name: "Choose a workspace" });
        await picker.getByRole("button", { name: "Second Studio" }).click();
        await page.getByRole("button", { name: /Current: Second Studio/ }).waitFor({ state: "visible" });
        await page.setViewportSize({ width: 390, height: 700 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
        assert.equal(await page.locator("#dashboard-samples video").count(), 0, "closed sample clips should not mount player media");
        const example = page.locator("#dashboard-samples summary").first();
        await example.click();
        assert.equal(await example.locator("..").getAttribute("open"), "");
        const poster = example.locator("img");
        await poster.scrollIntoViewIfNeeded();
        await page.waitForFunction(() => {
          const img = document.querySelector<HTMLImageElement>("#dashboard-samples img");
          return Boolean(img?.complete && img.naturalWidth > 0);
        });
        const sampleVideo = example.locator("..").locator("video");
        await sampleVideo.waitFor({ state: "visible" });
        assert.equal(await sampleVideo.evaluate((video) => video instanceof HTMLVideoElement && video.paused && !video.autoplay), true);
        await page.route("**/api/projects/*/analyze", async (route) => {
          enqueueCount += 1;
          assert.equal(route.request().postDataJSON().async, true);
          await holdEnqueue;
          await route.continue();
        });
        await home.getByRole("textbox", { name: "Paste a YouTube link to analyze" }).fill(
          "https://www.youtube.com/watch?v=long_vid001"
        );
        await home.getByRole("button", { name: "Continue" }).tap();
        await page.waitForURL("**/dashboard/configure");
        await page.getByTestId("configure-pending-source").waitFor({ state: "visible" });
        assert.equal(enqueueCount, 0);
        assert.equal(await page.getByRole("button", { name: /find (clips|moments)/i }).count(), 0);
        const importResponse = page.waitForResponse((res) =>
          res.url().endsWith("/api/sources/youtube") && res.request().method() === "POST");
        await page.getByTestId("generate-clips-btn").tap();
        const imported = await (await importResponse).json() as SourceIngestResultDto;
        assert.equal(imported.config.aspectRatio, "9:16");
        assert.equal(imported.config.timeframeEndSec, imported.source.durationSec);
        await page.getByTestId("clip-analysis-starting").waitFor({ state: "visible" });
        const launchThumbnail = page.getByTestId("processing-launch-preview").getByTestId("processing-source-thumbnail");
        assert.equal(await launchThumbnail.getAttribute("src"), "https://i.ytimg.com/vi/long_vid001/hqdefault.jpg");
        await page.getByRole("list", { name: "Upcoming processing stages" }).waitFor({ state: "visible" });
        assert.equal(await page.getByTestId("job-progress-bar").count(), 0, "No progress is fabricated before acceptance");
        const left = await page.getByTestId("processing-launch-preview").boundingBox();
        const mobileGame = await page.getByTestId("waiting-game-card").boundingBox();
        assert.ok(left && mobileGame && mobileGame.y > left.y, "On mobile the preview is above the game");
        await page.setViewportSize({ width: 1440, height: 960 });
        const desktopPreview = await page.getByTestId("processing-launch-preview").boundingBox();
        const desktopGame = await page.getByTestId("waiting-game-card").boundingBox();
        assert.ok(desktopPreview && desktopGame && desktopGame.x > desktopPreview.x && Math.abs(desktopGame.y - desktopPreview.y) < 5,
          "The game is beside the thumbnail on desktop");
        await page.getByTestId("waiting-game-start").tap();
        assert.equal(new URL(page.url()).pathname, "/dashboard/configure");
        await page.getByTestId("waiting-game-canvas").evaluate((canvas) => { canvas.dataset.quickRound = "original"; });
        releaseEnqueue();
        await page.waitForURL("**/dashboard/jobs/**");
        assert.equal(await page.getByTestId("waiting-game-canvas").getAttribute("data-quick-round"), "original");
        await gate.waitForTranscribe();
        await page.getByTestId("job-wait-page").waitFor({ state: "visible" });
        assert.equal(await page.getByTestId("processing-source-thumbnail").getAttribute("src"), "https://i.ytimg.com/vi/long_vid001/hqdefault.jpg");
        gate.releaseTranscribe();
        await server.instance.services.queue.waitForIdle();
        await page.getByTestId("waiting-game-view-clips-btn").waitFor({ state: "visible" });
        assert.equal(enqueueCount, 1);
        assert.match(page.url(), /\/dashboard\/jobs\//);
        await page.getByTestId("waiting-game-view-clips-btn").click();
        await page.waitForURL("**/dashboard/projects/**");
      } finally {
        releaseEnqueue();
        gate.releaseTranscribe();
        await context.close();
        await server.close();
      }
    }

    // 3b: Permanently hidden Actor skips preloading WaitingGame chunk on Configure
    {
      const gate = createGatedScoringPort();
      const server = await startE2eServer({
        transcriptionScoring: gate.port,
        queueOptions: { stageDelayMs: 30 }
      });
      const context = await browser.newContext();
      const page = await context.newPage();
      const jsRequests = trackAssetJsRequests(page);

      try {
        await signupAndVerifyOwner(page, server.baseUrl, "wait.preload.hidden@example.com");
        await upgradeToProViaApi(page, server.baseUrl);

        const headers = await getBearerHeaders(page);
        const prefRes = await page.request.patch(`${server.baseUrl}/api/auth/preferences`, {
          headers,
          data: { hideWaitingGame: true }
        });
        assert.equal(prefRes.status(), 200);

        jsRequests.length = 0;
        await page.reload({ waitUntil: "networkidle" });
        await page.getByRole("link", { name: "Add video & configure" }).click();
        await page.waitForURL("**/dashboard/configure");
        await page.waitForFunction(() => {
          const el = document.querySelector('[data-testid="cost-remaining-balance"]');
          return Boolean(el?.textContent && !el.textContent.includes("Loading"));
        });
        await page.waitForLoadState("networkidle");

        assert.equal(countChunkRequests(jsRequests, waitingGameChunk), 0);

        await page
          .getByLabel("YouTube source URL")
          .fill("https://www.youtube.com/watch?v=long_vid_hidden");
        await page.getByTestId("generate-clips-btn").click();
        await page.waitForURL("**/dashboard/jobs/**");

        await gate.waitForTranscribe();
        await page.getByTestId("job-stage-card").waitFor({ state: "visible" });
        assert.equal(await page.getByTestId("waiting-game-card").count(), 0);
        assert.equal(countChunkRequests(jsRequests, waitingGameChunk), 0);

        gate.releaseTranscribe();
        await server.instance.services.queue.waitForIdle();
        await page.getByTestId("view-clips-btn").waitFor({ state: "visible" });
        assert.match(page.url(), /\/dashboard\/jobs\//);
        await page.getByTestId("view-clips-btn").click();
        await page.waitForURL("**/dashboard/projects/**");
      } finally {
        await context.close();
        await server.close();
      }
    }

    // 3c: Direct navigation to a long-wait job URL loads WaitingGame smoothly via Suspense without visiting Configure
    {
      const gate = createGatedScoringPort();
      const server = await startE2eServer({
        transcriptionScoring: gate.port,
        queueOptions: { stageDelayMs: 30 }
      });
      const context = await browser.newContext();
      const page = await context.newPage();
      const jsRequests = trackAssetJsRequests(page);

      try {
        await signupAndVerifyOwner(page, server.baseUrl, "wait.direct.job@example.com");
        await upgradeToProViaApi(page, server.baseUrl);
        jsRequests.length = 0;

        const headers = await getBearerHeaders(page);
        const ingestRes = await page.request.post(`${server.baseUrl}/api/sources/youtube`, {
          headers,
          data: { url: "https://www.youtube.com/watch?v=long_vid_direct" }
        });
        assert.equal(ingestRes.status(), 201);
        const ingestJson = (await ingestRes.json()) as { project: { id: string } };

        const analyzeRes = await page.request.post(
          `${server.baseUrl}/api/projects/${encodeURIComponent(ingestJson.project.id)}/analyze`,
          {
            headers,
            data: { async: true }
          }
        );
        assert.equal(analyzeRes.status(), 202);
        const analyzeJson = (await analyzeRes.json()) as { job: { id: string } };

        await page.goto(`${server.baseUrl}/dashboard/jobs/${encodeURIComponent(analyzeJson.job.id)}`, {
          waitUntil: "domcontentloaded"
        });
        await gate.waitForTranscribe();
        await page.getByTestId("waiting-game-card").waitFor({ state: "visible" });
        assert.equal(countChunkRequests(jsRequests, waitingGameChunk), 1);

        gate.releaseTranscribe();
        await server.instance.services.queue.waitForIdle();
      } finally {
        await context.close();
        await server.close();
      }
    }
  }

  // Flow 4: Web Audio single-context lifecycle, visibility pause/resume dt clamp, and teardown on completion, permanent hide, and unmount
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

    await page.addInitScript(`(() => {
      const telemetry = {
        audioContextCreated: 0,
        audioContextClosed: 0,
        oscillatorsCreated: 0,
        buffersCreated: 0,
        pendingRafIds: new Set(),
        keydownListeners: 0,
        visibilityListeners: 0,
        reducedMotionListeners: 0
      };
      window.__flappyTelemetry = telemetry;

      const NativeAudioContext = window.AudioContext;
      if (typeof NativeAudioContext === "function") {
        function WrappedAudioContext(contextOptions) {
          telemetry.audioContextCreated += 1;
          const realCtx = new NativeAudioContext(contextOptions);
          const origCreateOsc = realCtx.createOscillator.bind(realCtx);
          realCtx.createOscillator = () => {
            telemetry.oscillatorsCreated += 1;
            return origCreateOsc();
          };
          const origCreateBuffer = realCtx.createBuffer.bind(realCtx);
          realCtx.createBuffer = (...args) => {
            telemetry.buffersCreated += 1;
            return origCreateBuffer(...args);
          };
          const origCreateBufferSource = realCtx.createBufferSource.bind(realCtx);
          realCtx.createBufferSource = () => {
            telemetry.buffersCreated += 1;
            return origCreateBufferSource();
          };
          const origClose = realCtx.close.bind(realCtx);
          realCtx.close = async () => {
            telemetry.audioContextClosed += 1;
            return origClose();
          };
          return realCtx;
        }
        WrappedAudioContext.prototype = NativeAudioContext.prototype;
        window.AudioContext = WrappedAudioContext;
      }

      const origRaf = window.requestAnimationFrame.bind(window);
      const origCaf = window.cancelAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => {
        const id = origRaf((ts) => {
          telemetry.pendingRafIds.delete(id);
          cb(ts);
        });
        telemetry.pendingRafIds.add(id);
        return id;
      };
      window.cancelAnimationFrame = (id) => {
        telemetry.pendingRafIds.delete(id);
        origCaf(id);
      };

      const origWinAdd = window.addEventListener.bind(window);
      const origWinRemove = window.removeEventListener.bind(window);
      window.addEventListener = (type, listener, options) => {
        if (type === "keydown") {
          telemetry.keydownListeners += 1;
        }
        return origWinAdd(type, listener, options);
      };
      window.removeEventListener = (type, listener, options) => {
        if (type === "keydown") {
          telemetry.keydownListeners = Math.max(0, telemetry.keydownListeners - 1);
        }
        return origWinRemove(type, listener, options);
      };

      const origDocAdd = document.addEventListener.bind(document);
      const origDocRemove = document.removeEventListener.bind(document);
      document.addEventListener = (type, listener, options) => {
        if (type === "visibilitychange") {
          telemetry.visibilityListeners += 1;
        }
        return origDocAdd(type, listener, options);
      };
      document.removeEventListener = (type, listener, options) => {
        if (type === "visibilitychange") {
          telemetry.visibilityListeners = Math.max(0, telemetry.visibilityListeners - 1);
        }
        return origDocRemove(type, listener, options);
      };

      const origMatchMedia = window.matchMedia.bind(window);
      window.matchMedia = (query) => {
        const mql = origMatchMedia(query);
        if (query === "(prefers-reduced-motion: reduce)") {
          const origMqlAdd = mql.addEventListener.bind(mql);
          const origMqlRemove = mql.removeEventListener.bind(mql);
          mql.addEventListener = (type, listener, options) => {
            if (type === "change") {
              telemetry.reducedMotionListeners += 1;
            }
            return origMqlAdd(type, listener, options);
          };
          mql.removeEventListener = (type, listener, options) => {
            if (type === "change") {
              telemetry.reducedMotionListeners = Math.max(
                0,
                telemetry.reducedMotionListeners - 1
              );
            }
            return origMqlRemove(type, listener, options);
          };
        }
        return mql;
      };
    })();`);

    const readTelemetry = () =>
      page.evaluate(() => {
        const t = (
          window as unknown as {
            __flappyTelemetry: {
              audioContextCreated: number;
              audioContextClosed: number;
              oscillatorsCreated: number;
              buffersCreated: number;
              pendingRafIds: Set<number>;
              keydownListeners: number;
              visibilityListeners: number;
              reducedMotionListeners: number;
            };
          }
        ).__flappyTelemetry;
        return {
          audioContextCreated: t.audioContextCreated,
          audioContextClosed: t.audioContextClosed,
          oscillatorsCreated: t.oscillatorsCreated,
          buffersCreated: t.buffersCreated,
          pendingRafCount: t.pendingRafIds.size,
          keydownListeners: t.keydownListeners,
          visibilityListeners: t.visibilityListeners,
          reducedMotionListeners: t.reducedMotionListeners
        };
      });

    const assertTeardownStatsClean = async (expectedAudioContexts: number): Promise<void> => {
      const stats = await readTelemetry();
      assert.equal(stats.audioContextCreated, expectedAudioContexts);
      assert.equal(stats.audioContextClosed, expectedAudioContexts);
      assert.equal(stats.pendingRafCount, 0);
      assert.equal(stats.keydownListeners, 0);
      assert.equal(stats.visibilityListeners, 0);
      assert.equal(stats.reducedMotionListeners, 0);
    };

    try {
      await signupAndVerifyOwner(page, server.baseUrl, "wait.audio.lifecycle@example.com");
      await upgradeToProViaApi(page, server.baseUrl);
      await page.getByRole("link", { name: "Add video & configure" }).click();
      await page.waitForURL("**/dashboard/configure");

      // Run 4a: Muted zero-AudioContext, single-context cues, visibility pause/resume, and completion teardown
      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=long_vid_audio_01");
      await page.getByTestId("generate-clips-btn").click();
      await page.waitForURL("**/dashboard/jobs/**");
      await gate.waitForTranscribe();
      await page.getByTestId("waiting-game-card").waitFor({ state: "visible" });

      // Muted by default -> play a full crash cycle and assert 0 AudioContext instances created
      await page.getByTestId("waiting-game-start").click();
      await page.keyboard.press("Space");
      await page.getByTestId("waiting-game-gameover-overlay").waitFor({ state: "visible" });
      await page.getByTestId("waiting-game-play-again").click();
      await page.getByTestId("waiting-game-ready-overlay").waitFor({ state: "visible" });

      let stats = await readTelemetry();
      assert.equal(stats.audioContextCreated, 0);
      assert.equal(stats.oscillatorsCreated, 0);
      assert.equal(stats.buffersCreated, 0);

      // Toggle sound ON -> still 0 AudioContexts until a gameplay cue plays
      const soundBtn = page.getByTestId("waiting-game-sound-toggle");
      await soundBtn.click();
      assert.equal(await soundBtn.getAttribute("aria-pressed"), "true");
      stats = await readTelemetry();
      assert.equal(stats.audioContextCreated, 0);
      assert.equal(stats.oscillatorsCreated, 0);

      // Gameplay cues lazily initialize 1 AudioContext and synthesize cues without buffers
      await page.getByTestId("waiting-game-start").click();
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowUp");
      await page.getByTestId("waiting-game-gameover-overlay").waitFor({ state: "visible" });

      // Toggle Off and On again -> still at most 1 AudioContext ever created
      await soundBtn.click();
      await soundBtn.click();
      stats = await readTelemetry();
      assert.equal(stats.audioContextCreated, 1);
      assert.ok(stats.oscillatorsCreated >= 3);
      assert.equal(stats.buffersCreated, 0);

      // Visibility pause + resume without collision teleport
      await page.getByTestId("waiting-game-play-again").click();
      await page.getByTestId("waiting-game-ready-overlay").waitFor({ state: "visible" });
      await page.keyboard.press("Space");
      await page.waitForFunction(() => {
        return document.querySelector('[data-testid="waiting-game-ready-overlay"]') === null;
      });

      await page.evaluate(`(() => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          get: () => true
        });
        document.dispatchEvent(new Event("visibilitychange"));
      })()`);
      await page.waitForTimeout(750);
      stats = await readTelemetry();
      assert.equal(stats.pendingRafCount, 0);
      assert.equal(await page.getByTestId("waiting-game-gameover-overlay").count(), 0);

      // Resume visibility -> bird stays alive immediately after resume, then falls normally to game-over
      await page.evaluate(`(() => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          get: () => false
        });
        document.dispatchEvent(new Event("visibilitychange"));
      })()`);
      assert.equal(await page.getByTestId("waiting-game-gameover-overlay").count(), 0);
      await page.getByTestId("waiting-game-gameover-overlay").waitFor({ state: "visible" });

      // Start another run with sound ON, then release job -> complete teardown on completion
      await page.getByTestId("waiting-game-play-again").click();
      await page.keyboard.press("Space");
      gate.releaseTranscribe();
      await page.getByTestId("waiting-game-ready-interruption").waitFor({ state: "visible" });

      await assertTeardownStatsClean(1);
      assert.equal(await soundBtn.getAttribute("aria-pressed"), "false");
      assert.equal(await soundBtn.isDisabled(), true);

      const completedCanvas = page.getByTestId("waiting-game-canvas");
      assert.equal(await completedCanvas.getAttribute("tabindex"), "-1");
      assert.equal(await completedCanvas.evaluate((el) => {
        const canvas = el as HTMLCanvasElement;
        return canvas.getContext("2d")?.getImageData(2, 2, 1, 1).data[3];
      }), 255, "Tearing down listeners and audio must retain the paused frame");

      // Run 4b: Teardown on navigation unmount (leave wait page safely)
      await server.instance.services.queue.waitForIdle();
      gate.resetGate();
      await page.getByRole("navigation", { name: "Workspace navigation" }).getByRole("link", { name: /Configure/ }).click();
      await page.waitForURL("**/dashboard/configure");
      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=long_vid_audio_02");
      await page.getByTestId("generate-clips-btn").click();
      await page.waitForURL("**/dashboard/jobs/**");
      await gate.waitForTranscribe();
      await page.getByTestId("waiting-game-card").waitFor({ state: "visible" });

      await page.getByTestId("waiting-game-sound-toggle").click();
      await page.getByTestId("waiting-game-start").click();
      await page.getByTestId("leave-wait-page-link").click();
      await page.waitForURL((url) => url.pathname === "/dashboard");

      await assertTeardownStatsClean(2);

      gate.releaseTranscribe();
      await server.instance.services.queue.waitForIdle();

      // Run 4c: Teardown on permanent hide click
      gate.resetGate();
      await page.getByRole("navigation", { name: "Workspace navigation" }).getByRole("link", { name: /Configure/ }).click();
      await page.waitForURL("**/dashboard/configure");
      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=long_vid_audio_03");
      await page.getByTestId("generate-clips-btn").click();
      await page.waitForURL("**/dashboard/jobs/**");
      await gate.waitForTranscribe();
      await page.getByTestId("waiting-game-card").waitFor({ state: "visible" });

      await page.getByTestId("waiting-game-sound-toggle").click();
      await page.getByTestId("waiting-game-start").click();

      // Failed permanent hide API request leaves game functional, visible, and recoverable
      let failHideOnce = true;
      await page.route("**/api/jobs/waiting-game/hide", async (route) => {
        if (failHideOnce) {
          failHideOnce = false;
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "Temporary failure" })
          });
          return;
        }
        await route.continue();
      });

      await page.getByTestId("hide-waiting-game-btn").click();
      await page.waitForFunction(() => {
        const btn = document.querySelector('[data-testid="hide-waiting-game-btn"]');
        return btn instanceof HTMLButtonElement && !btn.disabled;
      });
      assert.equal(await page.getByTestId("waiting-game-card").count(), 1);
      const canvasStillIntact = await page.evaluate(() => {
        const canvas = document.querySelector(
          '[data-testid="waiting-game-canvas"]'
        ) as HTMLCanvasElement | null;
        return canvas !== null && canvas.width > 0 && canvas.height > 0;
      });
      assert.equal(canvasStillIntact, true);
      stats = await readTelemetry();
      assert.equal(stats.keydownListeners, 1);
      assert.equal(stats.audioContextClosed, 2);
      await page.keyboard.press("Space");

      await page.unroute("**/api/jobs/waiting-game/hide");
      await page.getByTestId("hide-waiting-game-btn").click();
      await page.waitForFunction(() => {
        return document.querySelector('[data-testid="waiting-game-card"]') === null;
      });

      await assertTeardownStatsClean(3);

      gate.releaseTranscribe();
      await server.instance.services.queue.waitForIdle();
    } finally {
      gate.releaseTranscribe();
      await context.close();
      await server.close();
    }
  }
}
