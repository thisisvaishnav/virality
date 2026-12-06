import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { StubRenderAdapter } from "../../src/server/adapters/stubs.js";
import type { AnalyticsEventsResponseDto } from "../../src/shared/types.js";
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

  // Re-enabled in #30 when AnalysisService, QueueService, RenderService, PublishingService migrate to Postgres
  it.skip("defers first_strong_moment_seen on async jobs and records all 13 lifecycle analytics events across pipeline", async () => {
    // Full pipeline async jobs & 13 lifecycle events will be re-enabled in #30
  });
});

describe("Repeatable benchmark verification harness", () => {
  // Re-enabled in #30 when benchmark/runner.ts and pipeline services migrate to Postgres
  it.skip("runs controlled fixtures across source types, durations, compute and queue conditions and produces repeatable structured metrics", async () => {
    // Full benchmark suite will be re-enabled in #30
  });
});
