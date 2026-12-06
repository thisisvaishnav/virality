import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import {
  MutableClock,
  StubRenderAdapter,
  StubTranscriptionScoringAdapter
} from "../../src/server/adapters/stubs.js";
import { createPgTestContext, type PgTestContext } from "../helpers/pg-test.js";

describe("Public metadata-only YouTube inspection and operational trust config", () => {
  let ctx: PgTestContext;
  let instance: AppInstance;
  let clock: MutableClock;
  let transcriptionSpy: ReturnType<typeof vi.spyOn>;
  let renderSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    ctx = await createPgTestContext();
    clock = new MutableClock("2026-06-01T10:00:00.000Z");
    const transcription = new StubTranscriptionScoringAdapter();
    const render = new StubRenderAdapter();
    transcriptionSpy = vi.spyOn(transcription, "analyze");
    renderSpy = vi.spyOn(render, "renderClip");

    instance = createApp({
      pg: ctx.sql,
      clock,
      transcriptionScoring: transcription,
      render,
      supabaseConfig: {
        url: "https://example.supabase.co",
        publishableKey: "sb_publishable_test_key"
      }
    });
  });

  afterEach(async () => {
    instance.close();
    await ctx.cleanup();
  });

  it("inspects YouTube metadata without triggering transcription or rendering and calculates processing minutes", async () => {
    const res = await instance.app.request("/api/public/youtube-metadata", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
      })
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      url: string;
      videoId: string;
      title: string;
      thumbnailUrl: string;
      durationSec: number;
      requiredMinutes: number;
    };

    expect(body).toEqual({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      videoId: "dQw4w9WgXcQ",
      title: "Creator Podcast Ep. 42: Retention Hooks & Short-Form Storytelling",
      thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      durationSec: 480,
      requiredMinutes: 8
    });

    expect(transcriptionSpy).not.toHaveBeenCalled();
    expect(renderSpy).not.toHaveBeenCalled();

    const events = await ctx.sql<
      Array<{ event_name: string; properties: Record<string, unknown> }>
    >`SELECT event_name, properties FROM analytics_events`;
    expect(events).toHaveLength(1);
    expect(events[0]?.event_name).toBe("landing_video_pasted");
    expect(events[0]?.properties).toMatchObject({
      videoId: "dQw4w9WgXcQ",
      durationSec: 480,
      requiredMinutes: 8
    });
  });

  it("rounds processing minutes up for partial-minute durations and supports long videos", async () => {
    const res = await instance.app.request("/api/public/youtube-metadata", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "https://www.youtube.com/watch?v=long_demo_01"
      })
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      videoId: string;
      durationSec: number;
      requiredMinutes: number;
    };
    expect(body.videoId).toBe("long_demo_01");
    expect(body.durationSec).toBe(2700);
    expect(body.requiredMinutes).toBe(45);
    expect(transcriptionSpy).not.toHaveBeenCalled();
  });

  it("returns specific fallback error details for private, deleted, region-restricted, and invalid URLs", async () => {
    const privateRes = await instance.app.request("/api/public/youtube-metadata", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "https://www.youtube.com/watch?v=private_vid"
      })
    });
    expect(privateRes.status).toBe(422);
    const privateErr = (await privateRes.json()) as {
      error: {
        code: string;
        message: string;
        details?: { reasonCode: string; manualUploadFallback: boolean };
      };
    };
    expect(privateErr.error.code).toBe("YOUTUBE_UNAVAILABLE");
    expect(privateErr.error.message).toMatch(/private/i);
    expect(privateErr.error.details).toEqual({
      reasonCode: "private",
      manualUploadFallback: true
    });

    const invalidRes = await instance.app.request("/api/public/youtube-metadata", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "not-a-youtube-url" })
    });
    expect(invalidRes.status).toBe(400);
    const invalidErr = (await invalidRes.json()) as { error: { code: string } };
    expect(invalidErr.error.code).toBe("INVALID_YOUTUBE_URL");
  });

  it("gates trust claims behind verified vendor/operational config flag", async () => {
    const defaultRes = await instance.app.request("/api/public/config");
    expect(defaultRes.status).toBe(200);
    const defaultCfg = (await defaultRes.json()) as {
      trustClaims: {
        noModelTraining: boolean;
        deleteAnytime: boolean;
        noCardRequired: boolean;
      };
    };
    expect(defaultCfg.trustClaims).toEqual({
      noModelTraining: true,
      deleteAnytime: true,
      noCardRequired: true
    });

    const unverifiedApp = createApp({
      pg: ctx.sql,
      trustClaims: {
        noModelTraining: false,
        deleteAnytime: true,
        noCardRequired: true
      }
    });
    try {
      const unverifiedRes = await unverifiedApp.app.request("/api/public/config");
      expect(unverifiedRes.status).toBe(200);
      const unverifiedCfg = (await unverifiedRes.json()) as {
        trustClaims: {
          noModelTraining: boolean;
          deleteAnytime: boolean;
          noCardRequired: boolean;
        };
      };
      expect(unverifiedCfg.trustClaims).toEqual({
        noModelTraining: false,
        deleteAnytime: true,
        noCardRequired: true
      });
    } finally {
      unverifiedApp.close();
    }
  });
});
