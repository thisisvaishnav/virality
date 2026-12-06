import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { StubRenderAdapter, StubSocialPublishAdapter } from "../../src/server/adapters/stubs.js";
import {
  DEFAULT_BENCHMARK_FIXTURES,
  runBenchmarkSuite
} from "../../src/server/benchmark/runner.js";
import {
  ANALYTICS_EVENT_NAMES,
  type AnalyticsEventsResponseDto
} from "../../src/shared/types.js";
import {
  bootstrapPgOwner,
  createPgAppHarness,
  type PgAppHarness
} from "../helpers/pg-app.js";

describe("Product analytics events and GET /api/analytics/events", () => {
  let harness: PgAppHarness;

  beforeEach(async () => {
    harness = await createPgAppHarness({
      initialIso: "2026-06-15T10:00:00.000Z",
      render: new StubRenderAdapter(),
      enableDevOutbox: true,
      queueOptions: {
        autoStart: true,
        stageDelayMs: 0
      }
    });
  });

  afterEach(async () => {
    harness.instance.close();
    await harness.ctx.cleanup();
  });

  it("enforces auth, user isolation, query filters, and summary counts on GET /api/analytics/events", async () => {
    const unauth = await harness.instance.app.request("/api/analytics/events");
    expect(unauth.status).toBe(401);

    const userA = await bootstrapPgOwner(harness, "alice.analytics@example.com");
    const userB = await bootstrapPgOwner(harness, "bob.analytics@example.com");

    const invalidFilter = await harness.instance.app.request(
      "/api/analytics/events?eventName=not_a_real_event",
      { headers: userA.headers }
    );
    expect(invalidFilter.status).toBe(400);

    const resA = await harness.instance.app.request("/api/analytics/events", {
      headers: userA.headers
    });
    expect(resA.status).toBe(200);
    const bodyA = (await resA.json()) as AnalyticsEventsResponseDto;

    expect(bodyA.events.length).toBeGreaterThanOrEqual(1);
    expect(bodyA.events.every((e) => e.userId === userA.userId)).toBe(true);
    expect(bodyA.summary.totalCount).toBe(bodyA.events.length);
    expect(bodyA.summary.countsByEvent.email_verified).toBe(1);
    expect(bodyA.summary.firstStrongMomentSeen).toBe(false);
    expect(bodyA.summary.trialClipDownloaded).toBe(false);

    const filteredRes = await harness.instance.app.request(
      "/api/analytics/events?eventName=email_verified",
      { headers: userB.headers }
    );
    expect(filteredRes.status).toBe(200);
    const filteredBody = (await filteredRes.json()) as AnalyticsEventsResponseDto;
    expect(filteredBody.events).toHaveLength(1);
    expect(filteredBody.events[0]?.userId).toBe(userB.userId);
    expect(filteredBody.events[0]?.eventName).toBe("email_verified");

    // Non-UUID projectId filter safely returns empty without Postgres 22P02
    const nonUuidFilter = await harness.instance.app.request(
      "/api/analytics/events?projectId=not-a-uuid",
      { headers: userA.headers }
    );
    expect(nonUuidFilter.status).toBe(200);
    const nonUuidBody = (await nonUuidFilter.json()) as AnalyticsEventsResponseDto;
    expect(nonUuidBody.events).toHaveLength(0);

    // Route validation returns 400 VALIDATION_ERROR (never 500) on invalid board status or platform
    const badBoard = await harness.instance.app.request("/api/board?status=invalid_status", {
      headers: userA.headers
    });
    expect(badBoard.status).toBe(400);

    const badConnDel = await harness.instance.app.request(
      `/api/workspaces/${userA.workspaceId}/connections/tiktok`,
      { method: "DELETE", headers: userA.headers }
    );
    expect(badConnDel.status).toBe(400);
  });

  it("attributes landing_video_pasted on bootstrap, tracks configure_viewed & POST /api/analytics/events, and preserves created_at/seq ordering when clock timestamps collide", async () => {
    // 1. Anonymous landing_video_pasted
    const ytUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const metaRes = await harness.instance.app.request("/api/public/youtube-metadata", {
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

    // 2. Bootstrap attributes landing paste and records email_verified & workspace_created
    const user = await bootstrapPgOwner(harness, "funnel.pg@example.com", {
      pendingSource: { url: ytUrl, meta: preview }
    });

    // 3. configure_viewed & workspace_created
    const cfgRes = await harness.instance.app.request("/api/projects/configure-context?track=1", {
      headers: user.headers
    });
    expect(cfgRes.status).toBe(200);

    const projectId = randomUUID();
    await harness.instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({ name: "Analytics Workspace" })
    });

    // 4. Rapidly record multiple same-timestamp events and verify deterministic created_at ASC, seq ASC ordering
    for (const eventName of ["upgrade_clicked", "publish_clicked", "first_strong_moment_seen"] as const) {
      const postRes = await harness.instance.app.request("/api/analytics/events", {
        method: "POST",
        headers: { "content-type": "application/json", ...user.headers },
        body: JSON.stringify({ eventName, properties: { step: eventName } })
      });
      expect(postRes.status).toBe(201);
    }

    const listRes = await harness.instance.app.request("/api/analytics/events", {
      headers: user.headers
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as AnalyticsEventsResponseDto;
    expect(listBody.events.slice(-3).map((e) => e.eventName)).toEqual([
      "upgrade_clicked",
      "publish_clicked",
      "first_strong_moment_seen"
    ]);
    expect(listBody.summary.countsByEvent.landing_video_pasted).toBe(1);
    expect(listBody.summary.countsByEvent.configure_viewed).toBe(1);
    expect(listBody.summary.countsByEvent.workspace_created).toBe(1);
    expect(listBody.summary.firstStrongMomentSeen).toBe(true);
    expect(projectId).toBeTruthy();
  });

  it("defers first_strong_moment_seen on async jobs and records all 13 lifecycle analytics events across pipeline", async () => {
    const render = new StubRenderAdapter();
    const socialPublish = new StubSocialPublishAdapter(harness.clock);
    const pipelineHarness = await createPgAppHarness({
      clock: harness.clock,
      email: harness.email,
      render,
      socialPublish,
      enableDevOutbox: true,
      queueOptions: {
        autoStart: false,
        stageDelayMs: 0
      }
    });

    try {
      const ytUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
      const metaRes = await pipelineHarness.instance.app.request("/api/public/youtube-metadata", {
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

      const owner = await bootstrapPgOwner(pipelineHarness, "all13.events@example.com", {
        pendingSource: { url: ytUrl, meta: preview }
      });

      const cfgRes = await pipelineHarness.instance.app.request(
        "/api/projects/configure-context?track=1",
        { headers: owner.headers }
      );
      expect(cfgRes.status).toBe(200);

      const ingRes = await pipelineHarness.instance.app.request("/api/sources/youtube", {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ url: ytUrl })
      });
      expect(ingRes.status).toBe(201);
      const ingBody = (await ingRes.json()) as { project: { id: string } };

      // Async analysis emits generation_started immediately and defers first_strong_moment_seen until job completes
      const asyncAnalyze = await pipelineHarness.instance.app.request(
        `/api/projects/${ingBody.project.id}/analyze`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...owner.headers },
          body: JSON.stringify({ async: true })
        }
      );
      expect(asyncAnalyze.status).toBe(202);

      await pipelineHarness.instance.services.queue.drain();

      const postDrainBeforeViewRes = await pipelineHarness.instance.app.request(
        "/api/analytics/events",
        { headers: owner.headers }
      );
      const postDrainBeforeView =
        (await postDrainBeforeViewRes.json()) as AnalyticsEventsResponseDto;
      expect(postDrainBeforeView.summary.firstStrongMomentSeen).toBe(false);

      // Viewing moments after async completion records first_strong_moment_seen once
      const momentsRes = await pipelineHarness.instance.app.request(
        `/api/projects/${ingBody.project.id}/moments`,
        { headers: owner.headers }
      );
      expect(momentsRes.status).toBe(200);

      const postViewRes = await pipelineHarness.instance.app.request("/api/analytics/events", {
        headers: owner.headers
      });
      const postView = (await postViewRes.json()) as AnalyticsEventsResponseDto;
      expect(postView.summary.firstStrongMomentSeen).toBe(true);
      expect(postView.summary.countsByEvent.first_strong_moment_seen).toBe(1);

      // Render top 1 trial clip & download -> first_clip_rendered + trial_clip_downloaded
      const renderRes = await pipelineHarness.instance.app.request(
        `/api/projects/${ingBody.project.id}/render`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...owner.headers },
          body: JSON.stringify({ topN: 1 })
        }
      );
      expect(renderRes.status).toBe(202);

      let clipId = "";
      for (let i = 0; i < 40; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        const clipsRes = await pipelineHarness.instance.app.request(
          `/api/projects/${ingBody.project.id}/clips`,
          { headers: owner.headers }
        );
        const clipsBody = (await clipsRes.json()) as {
          clips: Array<{ id: string; renderStatus: string }>;
        };
        if (clipsBody.clips[0]?.renderStatus === "ready") {
          clipId = clipsBody.clips[0].id;
          break;
        }
      }
      expect(clipId).not.toBe("");

      const dlRes = await pipelineHarness.instance.app.request(`/api/clips/${clipId}/download`, {
        headers: owner.headers
      });
      expect(dlRes.status).toBe(200);

      // Upgrade, connect YouTube, and publish -> upgrade_clicked, upgrade_completed, publish_clicked, publish_completed
      await pipelineHarness.instance.app.request("/api/billing/upgrade-intent", {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ targetPlan: "pro", source: "billing_page" })
      });
      const checkoutRes = await pipelineHarness.instance.app.request("/api/billing/checkout", {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ plan: "pro", interval: "monthly" })
      });
      expect(checkoutRes.status).toBe(200);
      const createWsRes = await pipelineHarness.instance.app.request("/api/workspaces", {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ name: "Pipeline Pro Workspace" })
      });
      expect(createWsRes.status).toBe(201);
      const clientWsId = ((await createWsRes.json()) as { workspace: { id: string } }).workspace.id;
      await pipelineHarness.instance.app.request(
        `/api/workspaces/${owner.workspaceId}/connections`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...owner.headers },
          body: JSON.stringify({
            platform: "youtube",
            accountLabel: "Creator YT",
            handle: "@creatoryt"
          })
        }
      );
      const pubRes = await pipelineHarness.instance.app.request(`/api/clips/${clipId}/publish`, {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({
          workspaceId: owner.workspaceId,
          targets: [
            {
              platform: "youtube",
              title: "Lifecycle Short",
              description: "End-to-end event test",
              hashtags: ["#shorts"]
            }
          ]
        })
      });
      expect(pubRes.status).toBe(201);

      // Persistent render failure records processing_failed
      const ingest2Res = await pipelineHarness.instance.app.request("/api/sources/youtube", {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({
          url: "https://www.youtube.com/watch?v=failcase001",
          workspaceId: clientWsId
        })
      });
      expect(ingest2Res.status).toBe(201);
      const project2Id = ((await ingest2Res.json()) as { project: { id: string } }).project.id;

      const analyze2Res = await pipelineHarness.instance.app.request(
        `/api/projects/${project2Id}/analyze`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...owner.headers },
          body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
        }
      );
      expect(analyze2Res.status).toBe(201);
      const m2Id = ((await analyze2Res.json()) as { moments: Array<{ id: string }> }).moments[0]!.id;

      render.failAlwaysForClip(m2Id);
      const failRenderRes = await pipelineHarness.instance.app.request(
        `/api/projects/${project2Id}/render`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...owner.headers },
          body: JSON.stringify({ momentIds: [m2Id] })
        }
      );
      expect(failRenderRes.status).toBe(202);

      let failedStatus = "";
      for (let i = 0; i < 40; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        const clips2Res = await pipelineHarness.instance.app.request(
          `/api/projects/${project2Id}/clips`,
          { headers: owner.headers }
        );
        const clips2Body = (await clips2Res.json()) as {
          clips: Array<{ renderStatus: string }>;
        };
        if (clips2Body.clips[0]?.renderStatus === "failed") {
          failedStatus = clips2Body.clips[0].renderStatus;
          break;
        }
      }
      expect(failedStatus).toBe("failed");

      const finalRes = await pipelineHarness.instance.app.request("/api/analytics/events", {
        headers: owner.headers
      });
      const finalBody = (await finalRes.json()) as AnalyticsEventsResponseDto;
      for (const name of ANALYTICS_EVENT_NAMES) {
        expect(
          finalBody.summary.countsByEvent[name],
          `Expected analytics event "${name}" to be recorded`
        ).toBeGreaterThanOrEqual(1);
      }
      expect(finalBody.summary.trialClipDownloaded).toBe(true);
    } finally {
      pipelineHarness.instance.close();
      await pipelineHarness.ctx.cleanup();
    }
  });
});

describe("Repeatable benchmark verification harness", () => {
  it("runs controlled fixtures across source types, durations, compute and queue conditions and produces repeatable structured metrics", async () => {
    const run1 = await runBenchmarkSuite();
    const run2 = await runBenchmarkSuite();

    expect(run1.fixtureCount).toBe(DEFAULT_BENCHMARK_FIXTURES.length);
    expect(run2.fixtureCount).toBe(run1.fixtureCount);
    expect(run1.summary.allPassed).toBe(true);
    expect(run2.summary.allPassed).toBe(true);
    expect(run1.summary.maxStrongClipCount).toBeLessThanOrEqual(20);
    expect(run1.records).toHaveLength(DEFAULT_BENCHMARK_FIXTURES.length);

    const sourceTypes = new Set(run1.records.map((r) => r.sourceType));
    const computeConditions = new Set(run1.records.map((r) => r.computeConditions));
    const queueConditions = new Set(run1.records.map((r) => r.queueConditions));
    expect(sourceTypes).toEqual(new Set(["youtube", "upload"]));
    expect(computeConditions).toEqual(new Set(["nominal", "constrained"]));
    expect(queueConditions).toEqual(new Set(["clear", "congested"]));

    for (let i = 0; i < run1.records.length; i += 1) {
      const r1 = run1.records[i]!;
      const r2 = run2.records[i]!;
      expect(r1.timeToFirstMomentMs).toBeGreaterThanOrEqual(0);
      expect(r1.timeToFirstClipMs).toBeGreaterThanOrEqual(r1.timeToFirstMomentMs);
      expect(r1.totalCompletionMs).toBeGreaterThanOrEqual(r1.timeToFirstClipMs);
      expect(r1.strongClipCount).toBeGreaterThan(0);
      expect(r1.strongClipCount).toBeLessThanOrEqual(20);
      expect(r1.firstStrongMomentSeen).toBe(true);
      expect({
        fixtureId: r2.fixtureId,
        plan: r2.plan,
        strongClipCount: r2.strongClipCount,
        qualifyingMomentCount: r2.qualifyingMomentCount,
        renderedClipCount: r2.renderedClipCount,
        firstStrongMomentSeen: r2.firstStrongMomentSeen
      }).toEqual({
        fixtureId: r1.fixtureId,
        plan: r1.plan,
        strongClipCount: r1.strongClipCount,
        qualifyingMomentCount: r1.qualifyingMomentCount,
        renderedClipCount: r1.renderedClipCount,
        firstStrongMomentSeen: r1.firstStrongMomentSeen
      });
    }
  }, 20000);
});
