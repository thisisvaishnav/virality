import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import {
  MutableClock,
  StubEmailAdapter,
  StubTranscriptionScoringAdapter
} from "../../src/server/adapters/stubs.js";
import type { TranscriptionScoringPort } from "../../src/server/adapters/ports.js";

async function createVerifiedUserWithPlan(
  instance: AppInstance,
  emailAdapter: StubEmailAdapter,
  email: string,
  plan: "free_trial" | "pro" | "agency" = "free_trial"
): Promise<{
  cookie: string;
  userId: string;
  workspaceId: string;
}> {
  await instance.app.request("/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password: "secure-password-123"
    })
  });

  const sent = [...emailAdapter.outbox]
    .reverse()
    .find((item) => item.kind === "verification" && item.to === email.toLowerCase());
  if (!sent || sent.kind !== "verification") {
    throw new Error(`Expected verification email for ${email}`);
  }

  const verifyRes = await instance.app.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: sent.token })
  });
  const cookieHeader = verifyRes.headers.get("set-cookie");
  if (!cookieHeader) {
    throw new Error("Missing session cookie after verification");
  }
  const cookie = cookieHeader.split(";")[0]!;
  const body = (await verifyRes.json()) as {
    user: { id: string };
    activeWorkspace: { id: string };
  };

  if (plan !== "free_trial") {
    instance.services.db
      .prepare(`UPDATE users SET plan = ? WHERE id = ?`)
      .run(plan, body.user.id);
  }

  return {
    cookie,
    userId: body.user.id,
    workspaceId: body.activeWorkspace.id
  };
}

async function ingestVideo(
  instance: AppInstance,
  cookie: string,
  url: string
): Promise<{ projectId: string; sourceId: string }> {
  const res = await instance.app.request("/api/sources/youtube", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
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
  let instance: AppInstance;
  let clock: MutableClock;
  let email: StubEmailAdapter;

  beforeEach(() => {
    clock = new MutableClock("2026-06-10T10:00:00.000Z");
    email = new StubEmailAdapter(clock);
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      enableDevOutbox: true,
      queueOptions: {
        autoStart: false,
        congestionThreshold: 2,
        stageDelayMs: 0
      }
    });
  });

  afterEach(() => {
    instance.close();
  });

  it("orders Agency > Pro > Free under congestion while keeping normal-load speed equal across Pro and Agency", async () => {
    const freeUser = await createVerifiedUserWithPlan(
      instance,
      email,
      "free.queue@example.com",
      "free_trial"
    );
    const proUser = await createVerifiedUserWithPlan(
      instance,
      email,
      "pro.queue@example.com",
      "pro"
    );
    const agencyUser = await createVerifiedUserWithPlan(
      instance,
      email,
      "agency.queue@example.com",
      "agency"
    );

    const freeProj = await ingestVideo(
      instance,
      freeUser.cookie,
      "https://www.youtube.com/watch?v=free0000001"
    );
    const proProj = await ingestVideo(
      instance,
      proUser.cookie,
      "https://www.youtube.com/watch?v=pro00000001"
    );
    const agencyProj = await ingestVideo(
      instance,
      agencyUser.cookie,
      "https://www.youtube.com/watch?v=agency00001"
    );

    // 1. Normal load (single job): Pro and Agency have equal speed and ETA (no artificial throttling)
    const soloProRes = await instance.app.request(
      `/api/projects/${proProj.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: proUser.cookie },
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

    await instance.services.queue.drain();

    const soloAgencyRes = await instance.app.request(
      `/api/projects/${agencyProj.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: agencyUser.cookie },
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
    expect(
      instance.services.queue.getStageDelayMsForTier("pro", false)
    ).toBe(instance.services.queue.getStageDelayMsForTier("agency", false));

    await instance.services.queue.drain();

    // 2. Under congestion: enqueue Free first, then Pro, then Agency
    const rFree = await instance.app.request(
      `/api/projects/${freeProj.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: freeUser.cookie },
        body: JSON.stringify({ async: true })
      }
    );
    const rPro = await instance.app.request(
      `/api/projects/${proProj.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: proUser.cookie },
        body: JSON.stringify({ async: true })
      }
    );
    const rAgency = await instance.app.request(
      `/api/projects/${agencyProj.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: agencyUser.cookie },
        body: JSON.stringify({ async: true })
      }
    );

    expect(rFree.status).toBe(202);
    expect(rPro.status).toBe(202);
    expect(rAgency.status).toBe(202);

    const jFree = ((await rFree.json()) as { job: { id: string } }).job;
    const jPro = ((await rPro.json()) as { job: { id: string } }).job;
    const jAgency = ((await rAgency.json()) as { job: { id: string } }).job;

    const getJob = async (id: string, cookie: string) => {
      const res = await instance.app.request(`/api/jobs/${id}`, {
        headers: { cookie }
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

    const sAgency = await getJob(jAgency.id, agencyUser.cookie);
    const sPro = await getJob(jPro.id, proUser.cookie);
    const sFree = await getJob(jFree.id, freeUser.cookie);

    expect(sAgency.job.isCongested).toBe(true);
    expect(sPro.job.isCongested).toBe(true);
    expect(sFree.job.isCongested).toBe(true);
    expect(sFree.congestionNotice).toMatch(/high demand|congest/i);

    // Queue positions under congestion: Agency (#1) < Pro (#2) < Free (#3)
    expect(sAgency.job.queuePosition).toBe(1);
    expect(sPro.job.queuePosition).toBe(2);
    expect(sFree.job.queuePosition).toBe(3);

    // Execution order must be Agency -> Pro -> Free
    const processedOrder = await instance.services.queue.drain();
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
    const liveApp = createApp({
      dbPath: ":memory:",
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
      const freeUser = await createVerifiedUserWithPlan(
        liveApp,
        customEmail,
        "stages.free@example.com",
        "free_trial"
      );
      const proUser = await createVerifiedUserWithPlan(
        liveApp,
        customEmail,
        "stages.pro@example.com",
        "pro"
      );
      const agencyUser = await createVerifiedUserWithPlan(
        liveApp,
        customEmail,
        "stages.agency@example.com",
        "agency"
      );

      const p1 = await ingestVideo(
        liveApp,
        proUser.cookie,
        "https://www.youtube.com/watch?v=long_vid_001"
      );
      const p2 = await ingestVideo(
        liveApp,
        freeUser.cookie,
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
      );
      const p3 = await ingestVideo(
        liveApp,
        agencyUser.cookie,
        "https://www.youtube.com/watch?v=agency00002"
      );

      // Start first job in background and wait until it reaches transcribing stage
      const r1 = await liveApp.app.request(`/api/projects/${p1.projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: proUser.cookie },
        body: JSON.stringify({ async: true })
      });
      expect(r1.status).toBe(202);
      const job1 = ((await r1.json()) as { job: { id: string; etaSeconds: number } }).job;
      expect(job1.etaSeconds).toBeGreaterThan(60); // 45m video -> >60s ETA

      await transcribeEnteredPromise;

      const midRes = await liveApp.app.request(`/api/jobs/${job1.id}`, {
        headers: { cookie: proUser.cookie }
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
      const r2 = await liveApp.app.request(`/api/projects/${p2.projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: freeUser.cookie },
        body: JSON.stringify({ async: true })
      });
      const job2Initial = (
        (await r2.json()) as {
          job: { id: string; queuePosition: number; etaSeconds: number };
        }
      ).job;
      expect(job2Initial.queuePosition).toBe(1);

      // Now an Agency job arrives while congested -> jumps ahead of free job2 and recalculates job2's ETA upwards
      const r3 = await liveApp.app.request(`/api/projects/${p3.projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: agencyUser.cookie },
        body: JSON.stringify({ async: true })
      });
      expect(r3.status).toBe(202);

      const job2AfterAgency = (
        (await (
          await liveApp.app.request(`/api/jobs/${job2Initial.id}`, {
            headers: { cookie: freeUser.cookie }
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
      await liveApp.services.queue.waitForIdle();

      const completedRes = await liveApp.app.request(`/api/jobs/${job1.id}`, {
        headers: { cookie: proUser.cookie }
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
      const hideRes = await liveApp.app.request("/api/jobs/waiting-game/hide", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: freeUser.cookie },
        body: JSON.stringify({ hide: true })
      });
      expect(hideRes.status).toBe(200);
      const hideBody = (await hideRes.json()) as { hideWaitingGame: boolean };
      expect(hideBody.hideWaitingGame).toBe(true);

      const jobAfterHide = (
        (await (
          await liveApp.app.request(`/api/jobs/${job2Initial.id}`, {
            headers: { cookie: freeUser.cookie }
          })
        ).json()) as { hideWaitingGame: boolean }
      ).hideWaitingGame;
      expect(jobAfterHide).toBe(true);
    } finally {
      liveApp.close();
    }
  });
});
