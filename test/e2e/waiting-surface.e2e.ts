import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import type { SentEmail, TranscriptionScoringPort } from "../../src/server/adapters/ports.js";
import { StubTranscriptionScoringAdapter } from "../../src/server/adapters/stubs.js";
import { startE2eServer } from "./harness.js";

async function signupAndVerify(
  page: Page,
  baseUrl: string,
  emailAddress: string
): Promise<void> {
  await page.goto(`${baseUrl}/signup`, { waitUntil: "networkidle" });
  await page.getByLabel("Work email").fill(emailAddress);
  await page.getByLabel("Password").fill("super-secure-password");
  await page
    .getByRole("button", { name: "Create account & send verification" })
    .click();

  await page.getByTestId("verification-pending").waitFor({ state: "visible" });

  const outboxRes = await page.request.get(
    `${baseUrl}/api/dev/outbox?to=${encodeURIComponent(emailAddress)}`
  );
  const outboxJson = (await outboxRes.json()) as { emails: SentEmail[] };
  const email = outboxJson.emails[0];
  assert.equal(email?.kind, "verification");
  if (email?.kind !== "verification") {
    throw new Error("Expected verification email");
  }

  await page.goto(`${baseUrl}${email.verifyUrl}`, { waitUntil: "networkidle" });
  await page.waitForURL((url) => url.pathname === "/app");
}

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
      await signupAndVerify(page, server.baseUrl, "wait.short@example.com");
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
      await signupAndVerify(page, server.baseUrl, "wait.game@example.com");
      // Long 45m multi-run waiting-game test exercises paid Pro capacity
      server.instance.services.db
        .prepare(`UPDATE users SET plan = 'pro' WHERE email = ?`)
        .run("wait.game@example.com");
      await page.reload({ waitUntil: "networkidle" });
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
      await context.close();
      await server.close();
    }
  }
}
