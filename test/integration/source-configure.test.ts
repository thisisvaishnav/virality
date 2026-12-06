import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import { MutableClock, StubEmailAdapter } from "../../src/server/adapters/stubs.js";

async function createVerifiedSession(
  instance: AppInstance,
  emailAdapter: StubEmailAdapter,
  email: string,
  options?: {
    pendingSourceUrl?: string;
    pendingSourceMeta?: {
      videoId?: string;
      title?: string;
      thumbnailUrl?: string;
      durationSec?: number;
      requiredMinutes?: number;
    };
  }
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
      password: "secure-password-123",
      ...(options?.pendingSourceUrl
        ? {
            pendingSourceUrl: options.pendingSourceUrl,
            pendingSourceMeta: options.pendingSourceMeta
          }
        : {})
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
  return {
    cookie,
    userId: body.user.id,
    workspaceId: body.activeWorkspace.id
  };
}

describe("Source ingestion and prefilled Configure", () => {
  let instance: AppInstance;
  let clock: MutableClock;
  let email: StubEmailAdapter;

  beforeEach(() => {
    clock = new MutableClock("2026-06-01T10:00:00.000Z");
    email = new StubEmailAdapter(clock);
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      enableDevOutbox: true
    });
  });

  afterEach(() => {
    instance.close();
  });

  it("returns prefilled Configure context with balance, reset date, and timeframe minute cost from minute_ledger", async () => {
    const { cookie, userId } = await createVerifiedSession(
      instance,
      email,
      "cost.preview@example.com"
    );

    const res = await instance.app.request(
      "/api/projects/configure-context?timeframeStartSec=0&timeframeEndSec=480&track=1",
      {
        headers: { cookie }
      }
    );
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      workspace: {
        defaultClipType: string;
        aspectRatio: string;
        durationMode: string;
        durationMinSec: number;
        durationMaxSec: number;
        autoHook: boolean;
        smartReframing: boolean;
        aiMusic: boolean;
        splitScreenEnabled: boolean;
      };
      balance: {
        plan: string;
        remainingMinutes: number;
        monthlyLimitMinutes: number;
        resetDate: string;
      };
      costPreview: {
        timeframeStartSec: number;
        timeframeEndSec: number;
        selectedDurationSec: number;
        estimatedMinutes: number;
        reusedMinutes: number;
        billedMinutes: number;
        remainingAfterRunMinutes: number;
        exceedsBalance: boolean;
        exceedsTrialCap: boolean;
      };
    };

    expect(body.workspace.defaultClipType).toBe("viral_clips");
    expect(body.workspace.aspectRatio).toBe("9:16");
    expect(body.workspace.durationMode).toBe("auto");
    expect(body.workspace.durationMinSec).toBe(20);
    expect(body.workspace.durationMaxSec).toBe(60);
    expect(body.balance.plan).toBe("free_trial");
    expect(body.balance.monthlyLimitMinutes).toBe(10);
    expect(body.balance.remainingMinutes).toBe(10);
    expect(body.balance.resetDate).toBe("2026-07-01T10:00:00.000Z");
    expect(body.costPreview.selectedDurationSec).toBe(480);
    expect(body.costPreview.estimatedMinutes).toBe(8);
    expect(body.costPreview.billedMinutes).toBe(8);
    expect(body.costPreview.remainingAfterRunMinutes).toBe(2);
    expect(body.costPreview.exceedsBalance).toBe(false);
    expect(body.costPreview.exceedsTrialCap).toBe(false);

    // Verify configure_viewed analytics event was recorded
    const events = instance.services.db
      .prepare(`SELECT event_name FROM analytics_events WHERE user_id = ?`)
      .all(userId) as Array<{ event_name: string }>;
    expect(events.map((e) => e.event_name)).toContain("configure_viewed");
  });

  it("ingests a valid YouTube link into a configuring project and persists specific error codes for private, deleted, and region-restricted links", async () => {
    const unauth = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    expect(unauth.status).toBe(401);

    const { cookie } = await createVerifiedSession(
      instance,
      email,
      "yt.ingest@example.com"
    );

    const okRes = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    expect(okRes.status).toBe(201);
    const okBody = (await okRes.json()) as {
      source: { id: string; kind: string; youtubeVideoId: string; durationSec: number; status: string };
      project: { id: string; status: string; sourceId: string; isTrial: boolean };
      config: { clipType: string; aspectRatio: string; resolvedDurationMinSec: number; resolvedDurationMaxSec: number; timeframeEndSec: number };
      costPreview: { estimatedMinutes: number; remainingAfterRunMinutes: number };
    };
    expect(okBody.source.kind).toBe("youtube");
    expect(okBody.source.youtubeVideoId).toBe("dQw4w9WgXcQ");
    expect(okBody.source.durationSec).toBe(480);
    expect(okBody.source.status).toBe("ready");
    expect(okBody.project.status).toBe("configuring");
    expect(okBody.project.sourceId).toBe(okBody.source.id);
    expect(okBody.project.isTrial).toBe(true);
    expect(okBody.config.clipType).toBe("viral_clips");
    expect(okBody.config.aspectRatio).toBe("9:16");
    expect(okBody.config.resolvedDurationMinSec).toBe(20);
    expect(okBody.config.resolvedDurationMaxSec).toBe(60);
    expect(okBody.config.timeframeEndSec).toBe(480);
    expect(okBody.costPreview.estimatedMinutes).toBe(8);
    expect(okBody.costPreview.remainingAfterRunMinutes).toBe(2);

    const restrictedCases = [
      {
        url: "https://www.youtube.com/watch?v=private_vid",
        expectedCode: "PRIVATE_VIDEO",
        expectedPattern: /private/i
      },
      {
        url: "https://www.youtube.com/watch?v=deleted_vid",
        expectedCode: "DELETED_VIDEO",
        expectedPattern: /deleted/i
      },
      {
        url: "https://www.youtube.com/watch?v=region_vid1",
        expectedCode: "REGION_RESTRICTED",
        expectedPattern: /region-restricted/i
      }
    ];

    for (const item of restrictedCases) {
      const failRes = await instance.app.request("/api/sources/youtube", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ url: item.url })
      });
      expect(failRes.status).toBe(422);
      const errBody = (await failRes.json()) as {
        error: {
          code: string;
          message: string;
          details?: { sourceId?: string; fallbackAction?: string };
        };
      };
      expect(errBody.error.code).toBe(item.expectedCode);
      expect(errBody.error.message).toMatch(item.expectedPattern);
      expect(errBody.error.details?.fallbackAction).toBe("manual_upload");
      expect(errBody.error.details?.sourceId).toBeTruthy();

      const persistedRes = await instance.app.request(
        `/api/sources/${errBody.error.details!.sourceId}`,
        { headers: { cookie } }
      );
      expect(persistedRes.status).toBe(200);
      const persisted = (await persistedRes.json()) as {
        source: { status: string; failureCode: string; failureReason: string };
      };
      expect(persisted.source.status).toBe("error");
      expect(persisted.source.failureCode).toBe(item.expectedCode);
      expect(persisted.source.failureReason).toMatch(item.expectedPattern);
    }
  });

  it("accepts manual video upload via multipart form-data, rejects invalid files, and clears pending source when resumed", async () => {
    const pendingUrl = "https://www.youtube.com/watch?v=private_vid";
    const { cookie } = await createVerifiedSession(
      instance,
      email,
      "upload.fallback@example.com",
      {
        pendingSourceUrl: pendingUrl,
        pendingSourceMeta: { videoId: "private_vid" }
      }
    );

    const meBefore = await instance.app.request("/api/auth/me", {
      headers: { cookie }
    });
    const meBeforeJson = (await meBefore.json()) as {
      pendingSource: { url: string } | null;
    };
    expect(meBeforeJson.pendingSource?.url).toBe(pendingUrl);

    // Unsupported format rejected cleanly
    const badForm = new FormData();
    badForm.append(
      "file",
      new File(["not-a-video"], "notes.txt", { type: "text/plain" })
    );
    const badRes = await instance.app.request("/api/sources/upload", {
      method: "POST",
      headers: { cookie },
      body: badForm
    });
    expect(badRes.status).toBe(422);
    const badJson = (await badRes.json()) as { error: { code: string } };
    expect(badJson.error.code).toBe("UNSUPPORTED_FORMAT");

    // Valid MP4 upload resumes and clears pending source
    const goodForm = new FormData();
    goodForm.append(
      "file",
      new File(["FAKE_MP4_BYTES"], "client-podcast-ep12.mp4", { type: "video/mp4" })
    );
    goodForm.append("durationHintSec", "540");
    goodForm.append("resumePending", "true");

    const okRes = await instance.app.request("/api/sources/upload", {
      method: "POST",
      headers: { cookie },
      body: goodForm
    });
    expect(okRes.status).toBe(201);
    const okJson = (await okRes.json()) as {
      source: { id: string; kind: string; title: string; durationSec: number; filePath: string | null };
      project: { id: string; status: string };
      costPreview: { estimatedMinutes: number; exceedsBalance: boolean; exceedsTrialCap: boolean };
    };
    expect(okJson.source.kind).toBe("upload");
    expect(okJson.source.title).toBe("client-podcast-ep12");
    expect(okJson.source.durationSec).toBe(540);
    expect(okJson.source.filePath).toBeTruthy();
    expect(okJson.project.status).toBe("configuring");
    expect(okJson.costPreview.estimatedMinutes).toBe(9);
    expect(okJson.costPreview.exceedsBalance).toBe(false);
    expect(okJson.costPreview.exceedsTrialCap).toBe(false);

    const meAfter = await instance.app.request("/api/auth/me", {
      headers: { cookie }
    });
    const meAfterJson = (await meAfter.json()) as { pendingSource: unknown };
    expect(meAfterJson.pendingSource).toBeNull();
  });

  it("saves Configure overrides, resolves Auto duration to active workspace range, enforces timeframe bounds, and updates split-screen preset", async () => {
    const { cookie, userId } = await createVerifiedSession(
      instance,
      email,
      "configure.save@example.com"
    );

    // Seed a custom workspace with non-default duration range and switch to it
    const customWsId = "ws_custom_creator";
    instance.services.db
      .prepare(
        `INSERT INTO workspaces (
          id, owner_user_id, name, creator_name, is_default,
          default_clip_type, aspect_ratio, duration_mode, duration_min_sec, duration_max_sec,
          language, auto_hook, smart_reframing, ai_music, split_screen_enabled, created_at
        ) VALUES (?, ?, 'Creator B', 'Maya', 0, 'topic_clips', '16:9', 'auto', 35, 75, 'es', 0, 1, 1, 0, ?)`
      )
      .run(customWsId, userId, clock.now().toISOString());

    await instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ workspaceId: customWsId })
    });

    const ingestRes = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=long_vid_001" })
    });
    expect(ingestRes.status).toBe(201);
    const ingested = (await ingestRes.json()) as {
      project: { id: string };
      config: {
        clipType: string;
        aspectRatio: string;
        language: string;
        durationMode: string;
        resolvedDurationMinSec: number;
        resolvedDurationMaxSec: number;
        autoHook: boolean;
        aiMusic: boolean;
        splitScreenEnabled: boolean;
        timeframeEndSec: number;
      };
      costPreview: {
        estimatedMinutes: number;
        exceedsBalance: boolean;
        exceedsTrialCap: boolean;
      };
    };

    expect(ingested.config.clipType).toBe("topic_clips");
    expect(ingested.config.aspectRatio).toBe("16:9");
    expect(ingested.config.language).toBe("es");
    expect(ingested.config.durationMode).toBe("auto");
    expect(ingested.config.resolvedDurationMinSec).toBe(35);
    expect(ingested.config.resolvedDurationMaxSec).toBe(75);
    expect(ingested.config.autoHook).toBe(false);
    expect(ingested.config.aiMusic).toBe(true);
    expect(ingested.config.splitScreenEnabled).toBe(false);
    expect(ingested.config.timeframeEndSec).toBe(2700);
    expect(ingested.costPreview.estimatedMinutes).toBe(45);
    expect(ingested.costPreview.exceedsBalance).toBe(true);
    expect(ingested.costPreview.exceedsTrialCap).toBe(true);

    // Reject timeframe exceeding source duration
    const invalidTimeframeRes = await instance.app.request(
      `/api/projects/${ingested.project.id}/config`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          clipType: "memorable_phrases",
          durationMode: "auto",
          aspectRatio: "9:16",
          language: "en",
          timeframeStartSec: 0,
          timeframeEndSec: 5000,
          autoHook: true,
          smartReframing: true,
          aiMusic: false,
          captionStyle: "bold_lime",
          splitScreenEnabled: false,
          splitScreenPreset: null,
          splitRatio: "50:50"
        })
      }
    );
    expect(invalidTimeframeRes.status).toBe(400);

    // Trim timeframe to 300s (5 min) and opt into split-screen preset while keeping Auto duration
    const saveRes = await instance.app.request(
      `/api/projects/${ingested.project.id}/config`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          clipType: "memorable_phrases",
          durationMode: "auto",
          durationMinSec: 15,
          durationMaxSec: 30,
          aspectRatio: "9:16",
          language: "en",
          timeframeStartSec: 60,
          timeframeEndSec: 360,
          autoHook: true,
          smartReframing: true,
          aiMusic: false,
          captionStyle: "high_contrast",
          splitScreenEnabled: true,
          splitScreenPreset: "kinetic_abstract",
          splitRatio: "60:40"
        })
      }
    );
    expect(saveRes.status).toBe(200);
    const saved = (await saveRes.json()) as {
      config: {
        clipType: string;
        durationMode: string;
        resolvedDurationMinSec: number;
        resolvedDurationMaxSec: number;
        timeframeStartSec: number;
        timeframeEndSec: number;
        captionStyle: string;
        splitScreenEnabled: boolean;
        splitScreenPreset: string | null;
        splitRatio: string;
      };
      costPreview: {
        selectedDurationSec: number;
        estimatedMinutes: number;
        remainingAfterRunMinutes: number;
        exceedsBalance: boolean;
      };
    };

    expect(saved.config.clipType).toBe("memorable_phrases");
    expect(saved.config.durationMode).toBe("auto");
    // Auto resolves to workspace's saved 35-75s range despite passed custom values
    expect(saved.config.resolvedDurationMinSec).toBe(35);
    expect(saved.config.resolvedDurationMaxSec).toBe(75);
    expect(saved.config.timeframeStartSec).toBe(60);
    expect(saved.config.timeframeEndSec).toBe(360);
    expect(saved.config.captionStyle).toBe("high_contrast");
    expect(saved.config.splitScreenEnabled).toBe(true);
    expect(saved.config.splitScreenPreset).toBe("kinetic_abstract");
    expect(saved.config.splitRatio).toBe("60:40");
    expect(saved.costPreview.selectedDurationSec).toBe(300);
    expect(saved.costPreview.estimatedMinutes).toBe(5);
    expect(saved.costPreview.remainingAfterRunMinutes).toBe(5);
    expect(saved.costPreview.exceedsBalance).toBe(false);
  });
});
