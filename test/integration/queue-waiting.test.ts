import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  MutableClock,
  StubEmailAdapter,
  StubTranscriptionScoringAdapter
} from "../../src/server/adapters/stubs.js";
import type { TranscriptionScoringPort } from "../../src/server/adapters/ports.js";
import {
  bootstrapPgOwner,
  createPgAppHarness,
  type BootstrappedOwner,
  type PgAppHarness
} from "../helpers/pg-app.js";

async function createOwnerWithPlan(
  harness: PgAppHarness,
  email: string,
  plan: "free_trial" | "pro" | "agency" = "free_trial"
): Promise<BootstrappedOwner> {
  const owner = await bootstrapPgOwner(harness, email);
  if (plan !== "free_trial") {
    await harness.ctx.sql`UPDATE accounts SET plan = ${plan} WHERE id = ${owner.userId}`;
  }
  return owner;
}

async function ingestVideo(
  harness: PgAppHarness,
  headers: { authorization: string },
  url: string
): Promise<{ projectId: string; sourceId: string }> {
  const res = await harness.instance.app.request("/api/sources/youtube", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ url })
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as {
    project: { id: string };
    source: { id: string };
  };
  return { projectId: body.project.id, sourceId: body.source.id };
}

describe("Queue priority, pipeline stages, ETA recalculation, and notifications", () => {
  let harness: PgAppHarness;

  beforeEach(async () => {
    harness = await createPgAppHarness({
      initialIso: "2026-06-10T10:00:00.000Z",
      enableDevOutbox: true,
      queueOptions: {
        autoStart: false,
        congestionThreshold: 2,
        stageDelayMs: 0
      }
    });
  });

  afterEach(async () => {
    harness.instance.close();
    await harness.ctx.cleanup();
  });

  it("returns the committed job ID while another account's queue row is locked", async () => {
    const first = await createOwnerWithPlan(harness, "earlier.queue@example.com", "pro");
    const next = await createOwnerWithPlan(harness, "next.queue@example.com", "pro");
    const earlier = await ingestVideo(harness, first.headers, "https://youtu.be/earlier0001");
    const current = await ingestVideo(harness, next.headers, "https://youtu.be/current0001");
    const enqueue = (projectId: string, owner: BootstrappedOwner) =>
      harness.instance.app.request(`/api/projects/${projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ async: true })
      });

    const initial = await enqueue(earlier.projectId, first);
    expect(initial.status).toBe(202);
    const { job: { id } } = (await initial.json()) as { job: { id: string } };
    await harness.instance.waitForBackgroundTasks();

    let lockReady!: () => void;
    let releaseLock!: () => void;
    const locked = new Promise<void>((resolve) => { lockReady = resolve; });
    const released = new Promise<void>((resolve) => { releaseLock = resolve; });
    const transaction = harness.ctx.sql.begin(async (tx) => {
      await tx`SELECT id FROM analysis_jobs WHERE id = ${id} FOR UPDATE`;
      lockReady();
      await released;
    });
    await locked;
    const request = enqueue(current.projectId, next);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const accepted = await Promise.race([
        request,
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1500); })
      ]);
      expect(accepted?.status, "the new job should not wait on another account's job").toBe(202);
      const { job } = (await accepted!.json()) as { job: { id: string; projectId: string } };
      expect(job.projectId).toBe(current.projectId);
      expect(job.id).not.toBe(id);
      const rows = await harness.ctx.sql`SELECT status FROM analysis_jobs WHERE id = ${job.id}`;
      expect(rows[0]?.status).toBe("queued");
    } finally {
      clearTimeout(timer);
      releaseLock();
      await transaction;
      await request;
      await harness.instance.waitForBackgroundTasks();
    }
  });

  it("reports failure and refunds the reservation when the source disappears before analysis", async () => {
    const owner = await createOwnerWithPlan(harness, "expired.queue@example.com", "pro");
    const source = await ingestVideo(harness, owner.headers, "https://youtu.be/expired0001");
    const accepted = await harness.instance.app.request(`/api/projects/${source.projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ async: true })
    });
    expect(accepted.status).toBe(202);
    const { job } = (await accepted.json()) as { job: { id: string; billedMinutes: number } };
    expect(job.billedMinutes).toBeGreaterThan(0);
    await harness.instance.waitForBackgroundTasks();
    await harness.ctx.sql`UPDATE sources SET status = 'expired' WHERE id = ${source.sourceId}`;
    await expect(harness.instance.services.queue.runJobById(job.id)).resolves.toBeUndefined();
    const response = await harness.instance.app.request(`/api/jobs/${job.id}`, { headers: owner.headers });
    expect(response.status).toBe(200);
    const result = (await response.json()) as { job: { status: string } };
    expect(result.job.status).toBe("failed");
    const rows = await harness.ctx.sql`
      SELECT status, settled_minutes FROM analysis_jobs WHERE id = ${job.id}
    `;
    expect(rows[0]).toMatchObject({ status: "failed", settled_minutes: 0 });
    const refunds = await harness.ctx.sql`
      SELECT minutes_delta FROM minute_ledger
      WHERE account_id = ${owner.userId} AND entry_type = 'refund'
    `;
    expect(refunds.map((row) => row.minutes_delta)).toEqual([job.billedMinutes]);
    expect(await harness.instance.services.queue.stepNextJob()).toBeNull();
  });

  it("reports progress during transcription and refunds once if local processing shuts down", async () => {
    const local: PgAppHarness = await createPgAppHarness({
      queueOptions: { autoStart: false, stageDelayMs: 0 },
      transcriptionScoring: { async analyze(input) {
        await input.onProgress?.(0.5);
        const [current] = await local.ctx.sql`SELECT status, progress_pct FROM analysis_jobs`;
        expect(current).toEqual({ status: "transcribing", progress_pct: 70 });
        local.instance.close();
        input.signal?.throwIfAborted();
        throw new Error("Expected shutdown cancellation");
      } }
    });
    try {
      const owner = await createOwnerWithPlan(local, "cancel-local@example.com", "pro");
      const source = await ingestVideo(local, owner.headers, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
      const before = await local.instance.services.ledger.getBalanceSummary(owner.userId);
      const response = await local.instance.app.request('/api/projects/' + source.projectId + '/analyze', {
        method: "POST", headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ async: true })
      });
      expect(response.status).toBe(202);
      await local.instance.services.queue.stepNextJob();
      const [job] = await local.ctx.sql`SELECT status, failure_reason, settled_minutes FROM analysis_jobs`;
      expect(job).toMatchObject({ status: "failed", settled_minutes: 0, failure_reason: expect.stringContaining("cancelled") });
      const refunds = await local.ctx.sql`SELECT id FROM minute_ledger WHERE entry_type = 'refund'`;
      expect(refunds).toHaveLength(1);
      expect((await local.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes).toBe(before.remainingMinutes);
    } finally {
      local.instance.close();
      await local.ctx.cleanup();
    }
  });

  it("fails and refunds a source that becomes unavailable while queued without blocking the next job", async () => {
    const first = await createOwnerWithPlan(harness, "stale-source@example.com", "pro");
    const second = await createOwnerWithPlan(harness, "healthy-source@example.com", "pro");
    const stale = await ingestVideo(harness, first.headers, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    const healthy = await ingestVideo(harness, second.headers, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    const enqueue = (projectId: string, headers: { authorization: string }) => harness.instance.app.request(
      '/api/projects/' + projectId + '/analyze', {
        method: "POST", headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ async: true })
      }
    );
    expect((await enqueue(stale.projectId, first.headers)).status).toBe(202);
    expect((await enqueue(healthy.projectId, second.headers)).status).toBe(202);
    await harness.ctx.sql`UPDATE sources SET status = 'error' WHERE id = ${stale.sourceId}`;
    await harness.instance.services.queue.stepNextJob();
    await harness.instance.services.queue.stepNextJob();
    const jobs = await harness.ctx.sql`SELECT project_id, status FROM analysis_jobs ORDER BY seq`;
    expect(jobs).toEqual([
      { project_id: stale.projectId, status: "failed" },
      { project_id: healthy.projectId, status: "completed" }
    ]);
    expect(await harness.ctx.sql`SELECT id FROM minute_ledger WHERE account_id = ${first.userId} AND entry_type = 'refund'`)
      .toHaveLength(1);
  });

  it("does not refund completed work when a post-commit callback fails", async () => {
    const owner = await createOwnerWithPlan(harness, "post-commit@example.com", "pro");
    const { projectId } = await ingestVideo(harness, owner.headers, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    harness.instance.services.queue.setOnAnalysisCompleted(() => { throw new Error("Callback failed"); });
    const response = await harness.instance.app.request('/api/projects/' + projectId + '/analyze', {
      method: "POST", headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ async: true })
    });
    expect(response.status).toBe(202);
    await harness.instance.services.queue.stepNextJob();
    const [job] = await harness.ctx.sql`SELECT status, settled_minutes FROM analysis_jobs`;
    expect(job?.status).toBe("completed");
    expect(job?.settled_minutes).toBeGreaterThan(0);
    expect(await harness.ctx.sql`SELECT id FROM minute_ledger WHERE entry_type = 'refund'`).toHaveLength(0);
  });

  it("replays a retried launch without reserving minutes twice", async () => {
    const owner = await createOwnerWithPlan(harness, "retry.queue@example.com");
    const source = await ingestVideo(harness, owner.headers, "https://youtu.be/tryclip0001");
    const requestId = randomUUID();
    const enqueue = () => harness.instance.app.request(`/api/projects/${source.projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ async: true, requestId })
    });
    const responses = await Promise.all([enqueue(), enqueue()]);
    responses.push(await enqueue());
    for (const response of responses) {
      expect(response.status).toBe(202);
      expect(await response.json()).toMatchObject({ job: { id: requestId, projectId: source.projectId } });
    }
    const reservations = await harness.ctx.sql`
      SELECT minutes_delta FROM minute_ledger
      WHERE account_id = ${owner.userId} AND entry_type = 'reserve'
    `;
    expect(reservations).toHaveLength(1);
    await harness.instance.waitForBackgroundTasks();
  });

  it("orders Agency > Pro > Free under congestion while keeping normal-load speed equal across Pro and Agency", async () => {
    const freeUser = await createOwnerWithPlan(harness, "free.queue@example.com", "free_trial");
    const proUser = await createOwnerWithPlan(harness, "pro.queue@example.com", "pro");
    const agencyUser = await createOwnerWithPlan(harness, "agency.queue@example.com", "agency");

    const freeProj = await ingestVideo(
      harness,
      freeUser.headers,
      "https://www.youtube.com/watch?v=free0000001"
    );
    const proProj = await ingestVideo(
      harness,
      proUser.headers,
      "https://www.youtube.com/watch?v=pro00000001"
    );
    const agencyProj = await ingestVideo(
      harness,
      agencyUser.headers,
      "https://www.youtube.com/watch?v=agency00001"
    );

    // 1. Normal load (single job): Pro and Agency have equal speed and ETA (no artificial throttling)
    const soloProRes = await harness.instance.app.request(
      `/api/projects/${proProj.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...proUser.headers },
        body: JSON.stringify({ async: true })
      }
    );
    expect(soloProRes.status).toBe(202);
    const soloProBody = (await soloProRes.json()) as {
      job: {
        id: string;
        status: string;
        queueTier: string;
        queuePosition: number;
        etaSeconds: number;
        isCongested: boolean;
      };
    };
    expect(soloProBody.job.status).toBe("queued");
    expect(soloProBody.job.queueTier).toBe("pro");
    expect(soloProBody.job.isCongested).toBe(false);
    expect(soloProBody.job.queuePosition).toBe(1);

    await harness.instance.services.queue.drain();

    const soloAgencyRes = await harness.instance.app.request(
      `/api/projects/${agencyProj.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...agencyUser.headers },
        body: JSON.stringify({ async: true })
      }
    );
    expect(soloAgencyRes.status).toBe(202);
    const soloAgencyBody = (await soloAgencyRes.json()) as {
      job: {
        id: string;
        queueTier: string;
        etaSeconds: number;
        isCongested: boolean;
      };
    };
    expect(soloAgencyBody.job.queueTier).toBe("agency");
    expect(soloAgencyBody.job.isCongested).toBe(false);
    // Equal normal-load ETA and stage duration for Pro vs Agency
    expect(soloProBody.job.etaSeconds).toBe(soloAgencyBody.job.etaSeconds);
    expect(harness.instance.services.queue.getStageDelayMsForTier("pro", false)).toBe(
      harness.instance.services.queue.getStageDelayMsForTier("agency", false)
    );

    await harness.instance.services.queue.drain();

    // 2. Under congestion: enqueue Free first, then Pro, then Agency
    const rFree = await harness.instance.app.request(
      `/api/projects/${freeProj.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...freeUser.headers },
        body: JSON.stringify({ async: true })
      }
    );
    const rPro = await harness.instance.app.request(
      `/api/projects/${proProj.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...proUser.headers },
        body: JSON.stringify({ async: true })
      }
    );
    const rAgency = await harness.instance.app.request(
      `/api/projects/${agencyProj.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...agencyUser.headers },
        body: JSON.stringify({ async: true })
      }
    );

    expect(rFree.status).toBe(202);
    expect(rPro.status).toBe(202);
    expect(rAgency.status).toBe(202);

    const jFree = ((await rFree.json()) as { job: { id: string } }).job;
    const jPro = ((await rPro.json()) as { job: { id: string } }).job;
    const jAgency = ((await rAgency.json()) as { job: { id: string } }).job;

    const getJob = async (id: string, headers: { authorization: string }) => {
      const res = await harness.instance.app.request(`/api/jobs/${id}`, {
        headers
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        job: {
          id: string;
          queuePosition: number;
          etaSeconds: number;
          isCongested: boolean;
          status: string;
        };
        congestionNotice: string | null;
      };
    };

    await harness.instance.waitForBackgroundTasks();
    const sAgency = await getJob(jAgency.id, agencyUser.headers);
    const sPro = await getJob(jPro.id, proUser.headers);
    const sFree = await getJob(jFree.id, freeUser.headers);

    expect(sAgency.job.isCongested).toBe(true);
    expect(sPro.job.isCongested).toBe(true);
    expect(sFree.job.isCongested).toBe(true);
    expect(sFree.congestionNotice).toMatch(/high demand|congest/i);

    // Queue positions under congestion: Agency (#1) < Pro (#2) < Free (#3)
    expect(sAgency.job.queuePosition).toBe(1);
    expect(sPro.job.queuePosition).toBe(2);
    expect(sFree.job.queuePosition).toBe(3);

    // Execution order must be Agency -> Pro -> Free
    const processedOrder = await harness.instance.services.queue.drain();
    expect(processedOrder).toEqual([jAgency.id, jPro.id, jFree.id]);
  });

  it("exposes real stage transitions, recalculates ETA on queue changes, sends completion email with direct link, and persists hide-waiting-game preference", async () => {
    const stubScoring = new StubTranscriptionScoringAdapter();
    let releaseTranscribe: () => void = () => {};
    let enteredTranscribe: () => void = () => {};
    const transcribeEnteredPromise = new Promise<void>((resolve) => {
      enteredTranscribe = resolve;
    });
    let pauseFirstCall = true;

    const gatedPort: TranscriptionScoringPort = {
      async analyze(input) {
        if (pauseFirstCall) {
          pauseFirstCall = false;
          enteredTranscribe();
          await new Promise<void>((resolve) => {
            releaseTranscribe = resolve;
          });
        }
        return stubScoring.analyze(input);
      }
    };

    const customClock = new MutableClock("2026-06-11T10:00:00.000Z");
    const customEmail = new StubEmailAdapter(customClock);
    const liveHarness = await createPgAppHarness({
      clock: customClock,
      email: customEmail,
      transcriptionScoring: gatedPort,
      queueOptions: {
        autoStart: true,
        congestionThreshold: 2,
        stageDelayMs: 5
      }
    });

    try {
      const freeUser = await createOwnerWithPlan(
        liveHarness,
        "stages.free@example.com",
        "free_trial"
      );
      const proUser = await createOwnerWithPlan(liveHarness, "stages.pro@example.com", "pro");
      const agencyUser = await createOwnerWithPlan(
        liveHarness,
        "stages.agency@example.com",
        "agency"
      );

      // Give Pro sufficient monthly minutes for the 45m video (long_vid_001)
      await liveHarness.instance.services.ledger.applyPlanChange({
        userId: proUser.userId,
        plan: "pro",
        interval: "monthly"
      });

      const p1 = await ingestVideo(
        liveHarness,
        proUser.headers,
        "https://www.youtube.com/watch?v=long_vid_001"
      );
      const p2 = await ingestVideo(
        liveHarness,
        freeUser.headers,
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
      );
      const p3 = await ingestVideo(
        liveHarness,
        agencyUser.headers,
        "https://www.youtube.com/watch?v=agency00002"
      );

      // Start first job in background and wait until it reaches transcribing stage
      const r1 = await liveHarness.instance.app.request(`/api/projects/${p1.projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", ...proUser.headers },
        body: JSON.stringify({ async: true })
      });
      expect(r1.status).toBe(202);
      const job1 = ((await r1.json()) as { job: { id: string; etaSeconds: number } }).job;
      expect(job1.etaSeconds).toBeGreaterThan(60); // 45m video -> >60s ETA

      await transcribeEnteredPromise;

      const midRes = await liveHarness.instance.app.request(`/api/jobs/${job1.id}`, {
        headers: proUser.headers
      });
      expect(midRes.status).toBe(200);
      const midBody = (await midRes.json()) as {
        job: {
          status: string;
          friendlyStage: string;
          technicalDetail: string | null;
          progressPct: number;
          etaSeconds: number;
        };
      };
      expect(midBody.job.status).toBe("transcribing");
      expect(midBody.job.friendlyStage).toBe("Listening to the audio");
      expect(midBody.job.progressPct).toBe(60);
      expect(midBody.job.technicalDetail).toContain("Stage=transcribing");
      expect(midBody.job.etaSeconds).toBeLessThan(job1.etaSeconds);

      // Enqueue a second free job while #1 is running
      const r2 = await liveHarness.instance.app.request(`/api/projects/${p2.projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", ...freeUser.headers },
        body: JSON.stringify({ async: true })
      });
      const job2Initial = (
        (await r2.json()) as {
          job: { id: string; queuePosition: number; etaSeconds: number };
        }
      ).job;
      expect(job2Initial.queuePosition).toBe(1);

      // Now an Agency job arrives while congested -> jumps ahead of free job2 and recalculates job2's ETA upwards
      const r3 = await liveHarness.instance.app.request(`/api/projects/${p3.projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", ...agencyUser.headers },
        body: JSON.stringify({ async: true })
      });
      expect(r3.status).toBe(202);

      const job2AfterAgency = (
        (await (
          await liveHarness.instance.app.request(`/api/jobs/${job2Initial.id}`, {
            headers: freeUser.headers
          })
        ).json()) as {
          job: { queuePosition: number; etaSeconds: number; isCongested: boolean };
        }
      ).job;

      expect(job2AfterAgency.isCongested).toBe(true);
      expect(job2AfterAgency.queuePosition).toBe(2);
      expect(job2AfterAgency.etaSeconds).toBeGreaterThan(job2Initial.etaSeconds);

      // Release background worker and wait for all jobs to complete without polling UI
      releaseTranscribe();
      await liveHarness.instance.services.queue.waitForIdle();

      const completedRes = await liveHarness.instance.app.request(`/api/jobs/${job1.id}`, {
        headers: proUser.headers
      });
      const completedBody = (await completedRes.json()) as {
        job: { status: string; progressPct: number; etaSeconds: number };
      };
      expect(completedBody.job.status).toBe("completed");
      expect(completedBody.job.progressPct).toBe(100);
      expect(completedBody.job.etaSeconds).toBe(0);

      // Completion email sent with direct link to /app/projects/:id
      const completionEmails = customEmail.outbox.filter(
        (m) => m.kind === "job_complete" && m.projectId === p1.projectId
      );
      expect(completionEmails).toHaveLength(1);
      if (completionEmails[0]?.kind === "job_complete") {
        expect(completionEmails[0].projectUrl).toBe(`/app/projects/${p1.projectId}`);
        expect(completionEmails[0].text).toContain(`/app/projects/${p1.projectId}`);
      }

      // Persist permanent hide-waiting-game preference
      const hideRes = await liveHarness.instance.app.request("/api/jobs/waiting-game/hide", {
        method: "POST",
        headers: { "content-type": "application/json", ...proUser.headers },
        body: JSON.stringify({ hide: true })
      });
      expect(hideRes.status).toBe(200);
      const hideBody = (await hideRes.json()) as { hideWaitingGame: boolean };
      expect(hideBody.hideWaitingGame).toBe(true);

      const jobAfterHide = (
        (await (
          await liveHarness.instance.app.request(`/api/jobs/${job1.id}`, {
            headers: proUser.headers
          })
        ).json()) as { hideWaitingGame: boolean }
      ).hideWaitingGame;
      expect(jobAfterHide).toBe(true);
    } finally {
      liveHarness.instance.close();
      await liveHarness.ctx.cleanup();
    }
  });
});
