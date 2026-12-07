import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright-core";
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
      await page.waitForURL("**/app/configure");

      await page
        .getByLabel("YouTube source URL")
        .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
      await page.getByTestId("generate-clips-btn").click();
      await page.waitForURL("**/app/jobs/**");

      await gate.waitForTranscribe();
      await page.getByTestId("job-stage-card").waitFor({ state: "visible" });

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

      // Complete job while playing -> clear "Your clips are ready" interruption + paused redirect + title update
      gate.releaseTranscribe();
      await page.getByTestId("waiting-game-ready-interruption").waitFor({ state: "visible" });
      const interruptionText =
        (await page.getByTestId("waiting-game-ready-interruption").textContent()) ?? "";
      assert.match(interruptionText, /Your clips are ready/);
      assert.match(await page.title(), /Your clips are ready/);
      await page.waitForTimeout(350);
      assert.match(page.url(), /\/app\/jobs\//);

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
      await context.close();
      await server.close();
    }
  }

  // Flow 3: Lazy chunk split, Configure preload (enabled vs permanently hidden), no re-fetch on wait, and direct job URL navigation
  {
    const waitingGameChunk = resolveWaitingGameChunkFilename();
    const chunkSuffix = `/assets/${waitingGameChunk}`;

    // 3a: Enabled Actor preloads WaitingGame chunk on Configure and does not re-fetch on JobWaitPage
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
        await upgradeToProViaApi(page, server.baseUrl);
        assert.equal(countChunkRequests(jsRequests, waitingGameChunk), 0);

        const preloadResponsePromise = page.waitForResponse(
          (res) => new URL(res.url()).pathname === chunkSuffix && res.status() === 200
        );
        await page.getByRole("link", { name: "Add video & configure" }).click();
        await page.waitForURL("**/app/configure");
        await preloadResponsePromise;

        assert.equal(countChunkRequests(jsRequests, waitingGameChunk), 1);

        const requestCountBeforeGenerate = jsRequests.length;
        await page
          .getByLabel("YouTube source URL")
          .fill("https://www.youtube.com/watch?v=long_vid_preload");
        await page.getByTestId("generate-clips-btn").click();
        await page.waitForURL("**/app/jobs/**");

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

        await page.reload({ waitUntil: "networkidle" });
        await page.getByRole("link", { name: "Add video & configure" }).click();
        await page.waitForURL("**/app/configure");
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
        await page.waitForURL("**/app/jobs/**");

        await gate.waitForTranscribe();
        await page.getByTestId("job-stage-card").waitFor({ state: "visible" });
        assert.equal(await page.getByTestId("waiting-game-card").count(), 0);
        assert.equal(countChunkRequests(jsRequests, waitingGameChunk), 0);

        gate.releaseTranscribe();
        await server.instance.services.queue.waitForIdle();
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
        assert.equal(countChunkRequests(jsRequests, waitingGameChunk), 0);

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

        await page.goto(`${server.baseUrl}/app/jobs/${encodeURIComponent(analyzeJson.job.id)}`, {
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
}
