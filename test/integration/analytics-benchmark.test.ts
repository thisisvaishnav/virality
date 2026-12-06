import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import {
  MutableClock,
  StubEmailAdapter,
  StubRenderAdapter
} from "../../src/server/adapters/stubs.js";
import {
  ANALYTICS_EVENT_NAMES,
  type AnalyticsEventsResponseDto,
  type BenchmarkReportDto
} from "../../src/shared/types.js";
import { runBenchmarkSuite } from "../../src/server/benchmark/runner.js";

async function signupAndVerify(
  instance: AppInstance,
  emailAdapter: StubEmailAdapter,
  email: string,
  pendingSource?: {
    url: string;
    meta?: {
      videoId?: string;
      title?: string;
      thumbnailUrl?: string;
      durationSec?: number;
      requiredMinutes?: number;
    };
  }
): Promise<{ cookie: string; userId: string; workspaceId: string }> {
  const signupRes = await instance.app.request("/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password: "secure-password-123",
      ...(pendingSource
        ? {
            pendingSourceUrl: pendingSource.url,
            pendingSourceMeta: pendingSource.meta
          }
        : {})
    })
  });
  expect(signupRes.status).toBe(201);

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
  expect(verifyRes.status).toBe(200);

  const cookieHeader = verifyRes.headers.get("set-cookie");
  if (!cookieHeader) {
    throw new Error("Missing session cookie after verification");
  }
  const cookie = cookieHeader.split(";")[0]!;
  const body = (await verifyRes.json()) as {
    user: { id: string };
    activeWorkspace: { id: string };
  };

  return {
    cookie,
    userId: body.user.id,
    workspaceId: body.activeWorkspace.id
  };
}

describe("Product analytics events and GET /api/analytics/events", () => {
  let instance: AppInstance;
  let clock: MutableClock;
  let email: StubEmailAdapter;
  let render: StubRenderAdapter;

  beforeEach(() => {
    clock = new MutableClock("2026-06-15T10:00:00.000Z");
    email = new StubEmailAdapter(clock);
    render = new StubRenderAdapter();
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      render,
      enableDevOutbox: true,
      queueOptions: {
        autoStart: true,
        stageDelayMs: 0
      }
    });
  });

  afterEach(() => {
    instance.close();
  });

  it("enforces auth, user isolation, query filters, and summary counts on GET /api/analytics/events", async () => {
    const unauth = await instance.app.request("/api/analytics/events");
    expect(unauth.status).toBe(401);

    const userA = await signupAndVerify(instance, email, "alice.analytics@example.com");
    const userB = await signupAndVerify(instance, email, "bob.analytics@example.com");

    const invalidFilter = await instance.app.request(
      "/api/analytics/events?eventName=not_a_real_event",
      { headers: { cookie: userA.cookie } }
    );
    expect(invalidFilter.status).toBe(400);

    const resA = await instance.app.request("/api/analytics/events", {
      headers: { cookie: userA.cookie }
    });
    expect(resA.status).toBe(200);
    const bodyA = (await resA.json()) as AnalyticsEventsResponseDto;

    expect(bodyA.events.length).toBeGreaterThanOrEqual(2);
    expect(bodyA.events.every((e) => e.userId === userA.userId)).toBe(true);
    expect(bodyA.summary.totalCount).toBe(bodyA.events.length);
    expect(bodyA.summary.countsByEvent.email_verified).toBe(1);
    expect(bodyA.summary.countsByEvent.workspace_created).toBe(1);
    expect(bodyA.summary.firstStrongMomentSeen).toBe(false);
    expect(bodyA.summary.trialClipDownloaded).toBe(false);

    const filteredRes = await instance.app.request(
      "/api/analytics/events?eventName=email_verified",
      { headers: { cookie: userB.cookie } }
    );
    expect(filteredRes.status).toBe(200);
    const filteredBody = (await filteredRes.json()) as AnalyticsEventsResponseDto;
    expect(filteredBody.events).toHaveLength(1);
    expect(filteredBody.events[0]?.userId).toBe(userB.userId);
    expect(filteredBody.events[0]?.eventName).toBe("email_verified");

    // Route validation returns 400 VALIDATION_ERROR (never 500) on invalid board status or platform
    const badBoard = await instance.app.request("/api/board?status=invalid_status", {
      headers: { cookie: userA.cookie }
    });
    expect(badBoard.status).toBe(400);

    const badConnDel = await instance.app.request(
      `/api/workspaces/${userA.workspaceId}/connections/tiktok`,
      { method: "DELETE", headers: { cookie: userA.cookie } }
    );
    expect(badConnDel.status).toBe(400);
  });

  it("defers first_strong_moment_seen on async jobs until the user views project moments", async () => {
    const user = await signupAndVerify(instance, email, "async.milestone@example.com");
    const ingestRes = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    expect(ingestRes.status).toBe(201);
    const projectId = ((await ingestRes.json()) as { project: { id: string } }).project.id;

    const enqueueRes = await instance.app.request(`/api/projects/${projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ async: true })
    });
    expect(enqueueRes.status).toBe(202);
    const jobId = ((await enqueueRes.json()) as { job: { id: string } }).job.id;

    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const jobRes = await instance.app.request(`/api/jobs/${jobId}`, {
        headers: { cookie: user.cookie }
      });
      const jobBody = (await jobRes.json()) as { job: { status: string } };
      if (jobBody.job.status === "completed") {
        break;
      }
    }

    // Before viewing moments, first_strong_moment_seen must not have fired yet
    const beforeViewRes = await instance.app.request(
      `/api/analytics/events?projectId=${encodeURIComponent(projectId)}`,
      { headers: { cookie: user.cookie } }
    );
    const beforeView = (await beforeViewRes.json()) as AnalyticsEventsResponseDto;
    expect(beforeView.summary.firstStrongMomentSeen).toBe(false);

    // Viewing project moments fires first_strong_moment_seen exactly once
    const momentsRes = await instance.app.request(`/api/projects/${projectId}/moments`, {
      headers: { cookie: user.cookie }
    });
    expect(momentsRes.status).toBe(200);

    const afterViewRes = await instance.app.request(
      `/api/analytics/events?projectId=${encodeURIComponent(projectId)}`,
      { headers: { cookie: user.cookie } }
    );
    const afterView = (await afterViewRes.json()) as AnalyticsEventsResponseDto;
    expect(afterView.summary.firstStrongMomentSeen).toBe(true);
    expect(afterView.summary.countsByEvent.first_strong_moment_seen).toBe(1);
  });

  it("records all 13 lifecycle analytics events at exact user-observable milestones and deduplicates first_strong_moment_seen per project", async () => {
    // 1. landing_video_pasted
    const ytUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const metaRes = await instance.app.request("/api/public/youtube-metadata", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: ytUrl })
    });
    expect(metaRes.status).toBe(200);
    const preview = (await metaRes.json()) as {
      videoId: string;
      title: string;
      thumbnailUrl: string;
      durationSec: number;
      requiredMinutes: number;
    };

    // 2. email_verified + default workspace_created (with landing paste attribution)
    const user = await signupAndVerify(instance, email, "funnel.all13@example.com", {
      url: ytUrl,
      meta: preview
    });

    // 3. configure_viewed
    const cfgRes = await instance.app.request(
      "/api/projects/configure-context?track=1",
      { headers: { cookie: user.cookie } }
    );
    expect(cfgRes.status).toBe(200);

    // Ingest source into trial project
    const ingestRes = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ url: ytUrl, resumePending: true })
    });
    expect(ingestRes.status).toBe(201);
    const projectId = ((await ingestRes.json()) as { project: { id: string } }).project.id;

    // 4. generation_started + 5. first_strong_moment_seen
    const analyzeRes = await instance.app.request(`/api/projects/${projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    expect(analyzeRes.status).toBe(201);

    // Viewing moments repeatedly should not duplicate first_strong_moment_seen
    const momentsRes1 = await instance.app.request(`/api/projects/${projectId}/moments`, {
      headers: { cookie: user.cookie }
    });
    expect(momentsRes1.status).toBe(200);
    const momentsRes2 = await instance.app.request(`/api/projects/${projectId}/moments`, {
      headers: { cookie: user.cookie }
    });
    expect(momentsRes2.status).toBe(200);

    // 6. first_clip_rendered
    const renderRes = await instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ topN: 2 })
    });
    expect(renderRes.status).toBe(202);

    let clipId = "";
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const clipsRes = await instance.app.request(`/api/projects/${projectId}/clips`, {
        headers: { cookie: user.cookie }
      });
      const clipsBody = (await clipsRes.json()) as {
        clips: Array<{ id: string; renderStatus: string }>;
      };
      const readyClip = clipsBody.clips.find((c) => c.renderStatus === "ready");
      if (readyClip) {
        clipId = readyClip.id;
        break;
      }
    }
    expect(clipId).not.toBe("");

    // 7. trial_clip_downloaded (non-inline download)
    const dlRes = await instance.app.request(`/api/clips/${clipId}/download`, {
      headers: { cookie: user.cookie }
    });
    expect(dlRes.status).toBe(200);

    // 8. upgrade_clicked
    const upgradeClickRes = await instance.app.request("/api/analytics/events", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        eventName: "upgrade_clicked",
        projectId,
        properties: { source: "contextual_paywall", feature: "post" }
      })
    });
    expect(upgradeClickRes.status).toBe(201);

    // 9. upgrade_completed
    const checkoutRes = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    expect(checkoutRes.status).toBe(200);

    // 10. workspace_created (client workspace)
    const wsRes = await instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ name: "Client Ops", creatorName: "Creator Alpha" })
    });
    expect(wsRes.status).toBe(201);
    const clientWsId = ((await wsRes.json()) as { workspace: { id: string } }).workspace.id;

    // Connect YouTube destination on original clip workspace and publish
    const connectRes = await instance.app.request(
      `/api/workspaces/${user.workspaceId}/connections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({
          platform: "youtube",
          accountLabel: "Main Shorts",
          handle: "@mainshorts"
        })
      }
    );
    expect(connectRes.status).toBe(201);

    // 11. publish_clicked & 12. publish_completed
    const publishRes = await instance.app.request(`/api/clips/${clipId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        workspaceId: user.workspaceId,
        targets: [
          {
            platform: "youtube",
            title: "Launch clip #Shorts",
            description: "Published from Virality.",
            hashtags: ["#shorts"]
          }
        ]
      })
    });
    expect(publishRes.status).toBe(201);

    // 13. processing_failed (persistent render failure in new client workspace)
    const ingest2 = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        url: "https://www.youtube.com/watch?v=failcase001",
        workspaceId: clientWsId
      })
    });
    expect(ingest2.status).toBe(201);
    const project2Id = ((await ingest2.json()) as { project: { id: string } }).project.id;

    const analyze2 = await instance.app.request(`/api/projects/${project2Id}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    expect(analyze2.status).toBe(201);
    const m2Id = ((await analyze2.json()) as { moments: Array<{ id: string }> }).moments[0]!.id;

    render.failAlwaysForClip(m2Id);
    await instance.app.request(`/api/projects/${project2Id}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ momentIds: [m2Id] })
    });

    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const clips2 = await instance.app.request(`/api/projects/${project2Id}/clips`, {
        headers: { cookie: user.cookie }
      });
      const c2Body = (await clips2.json()) as {
        clips: Array<{ renderStatus: string }>;
      };
      if (c2Body.clips[0]?.renderStatus === "failed") {
        break;
      }
    }

    // Assert all 13 events via GET /api/analytics/events
    const allEventsRes = await instance.app.request("/api/analytics/events", {
      headers: { cookie: user.cookie }
    });
    expect(allEventsRes.status).toBe(200);
    const allEventsBody = (await allEventsRes.json()) as AnalyticsEventsResponseDto;

    for (const eventName of ANALYTICS_EVENT_NAMES) {
      expect(allEventsBody.summary.countsByEvent[eventName]).toBeGreaterThanOrEqual(1);
    }
    expect(allEventsBody.summary.firstStrongMomentSeen).toBe(true);
    expect(allEventsBody.summary.trialClipDownloaded).toBe(true);

    // Check project-scoped filter & deduplication of first_strong_moment_seen on project 1
    const proj1EventsRes = await instance.app.request(
      `/api/analytics/events?projectId=${encodeURIComponent(projectId)}`,
      { headers: { cookie: user.cookie } }
    );
    expect(proj1EventsRes.status).toBe(200);
    const proj1Body = (await proj1EventsRes.json()) as AnalyticsEventsResponseDto;
    expect(proj1Body.summary.countsByEvent.first_strong_moment_seen).toBe(1);
    expect(proj1Body.summary.countsByEvent.first_clip_rendered).toBe(1);
  });
});

describe("Repeatable benchmark verification harness", () => {
  it("runs controlled fixtures across source types, durations, compute and queue conditions and produces repeatable structured metrics", async () => {
    const run1: BenchmarkReportDto = await runBenchmarkSuite();
    const run2: BenchmarkReportDto = await runBenchmarkSuite();

    expect(run1.summary.allPassed).toBe(true);
    expect(run2.summary.allPassed).toBe(true);
    expect(run1.records.length).toBeGreaterThanOrEqual(4);
    expect(run1.fixtureCount).toBe(run1.records.length);
    expect(run2.fixtureCount).toBe(run1.fixtureCount);

    // Covers both source types, varied durations, compute conditions, and queue conditions
    const sourceTypes = new Set(run1.records.map((r) => r.sourceType));
    const computeConditions = new Set(run1.records.map((r) => r.computeConditions));
    const queueConditions = new Set(run1.records.map((r) => r.queueConditions));
    const durations = new Set(run1.records.map((r) => r.sourceDurationSec));

    expect(sourceTypes).toEqual(new Set(["youtube", "upload"]));
    expect(computeConditions).toEqual(new Set(["nominal", "constrained"]));
    expect(queueConditions).toEqual(new Set(["clear", "congested"]));
    expect(durations.size).toBeGreaterThanOrEqual(3);

    for (let i = 0; i < run1.records.length; i++) {
      const r1 = run1.records[i]!;
      const r2 = run2.records[i]!;

      // Required metrics and invariants
      expect(r1.sourceDurationSec).toBeGreaterThan(0);
      expect(r1.timeToFirstMomentMs).toBeGreaterThanOrEqual(0);
      expect(r1.timeToFirstClipMs).toBeGreaterThanOrEqual(r1.timeToFirstMomentMs);
      expect(r1.totalCompletionMs).toBeGreaterThanOrEqual(r1.timeToFirstClipMs);
      expect(r1.strongClipCount).toBeGreaterThan(0);
      expect(r1.strongClipCount).toBeLessThanOrEqual(20);
      if (r1.plan === "free_trial") {
        expect(r1.strongClipCount).toBeLessThanOrEqual(3);
      }
      expect(r1.firstStrongMomentSeen).toBe(true);
      if (r1.queueConditions === "congested") {
        expect(r1.isCongestedObserved).toBe(true);
      }

      // Repeatability: deterministic structural dimensions and counts across runs
      expect({
        fixtureId: r2.fixtureId,
        plan: r2.plan,
        sourceDurationSec: r2.sourceDurationSec,
        sourceType: r2.sourceType,
        computeConditions: r2.computeConditions,
        queueConditions: r2.queueConditions,
        strongClipCount: r2.strongClipCount,
        qualifyingMomentCount: r2.qualifyingMomentCount,
        renderedClipCount: r2.renderedClipCount,
        firstStrongMomentSeen: r2.firstStrongMomentSeen
      }).toEqual({
        fixtureId: r1.fixtureId,
        plan: r1.plan,
        sourceDurationSec: r1.sourceDurationSec,
        sourceType: r1.sourceType,
        computeConditions: r1.computeConditions,
        queueConditions: r1.queueConditions,
        strongClipCount: r1.strongClipCount,
        qualifyingMomentCount: r1.qualifyingMomentCount,
        renderedClipCount: r1.renderedClipCount,
        firstStrongMomentSeen: r1.firstStrongMomentSeen
      });
    }
  });
});

