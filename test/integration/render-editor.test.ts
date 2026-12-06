import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import {
  MutableClock,
  StubEmailAdapter,
  StubRenderAdapter
} from "../../src/server/adapters/stubs.js";
import type { RenderClipInput, RenderClipOutput, RenderPort } from "../../src/server/adapters/ports.js";

async function createVerifiedSession(
  instance: AppInstance,
  emailAdapter: StubEmailAdapter,
  email: string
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
  return {
    cookie,
    userId: body.user.id,
    workspaceId: body.activeWorkspace.id
  };
}

async function createAnalyzedProject(
  instance: AppInstance,
  cookie: string
): Promise<{
  projectId: string;
  momentIds: string[];
}> {
  const ingestRes = await instance.app.request("/api/sources/youtube", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
  });
  expect(ingestRes.status).toBe(201);
  const ingestBody = (await ingestRes.json()) as { project: { id: string } };
  const projectId = ingestBody.project.id;

  const analyzeRes = await instance.app.request(`/api/projects/${projectId}/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
  });
  expect(analyzeRes.status).toBe(201);
  const analyzeBody = (await analyzeRes.json()) as {
    moments: Array<{ id: string }>;
  };

  return {
    projectId,
    momentIds: analyzeBody.moments.map((m) => m.id)
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Progressive clip rendering, failure recovery, and lightweight editor", () => {
  let instance: AppInstance | null = null;
  let clock: MutableClock;
  let email: StubEmailAdapter;

  beforeEach(() => {
    clock = new MutableClock("2026-06-02T10:00:00.000Z");
    email = new StubEmailAdapter(clock);
  });

  afterEach(() => {
    instance?.close();
    instance = null;
  });

  it("renders selected moments progressively so completed clips appear immediately while slower clips are still rendering", async () => {
    const baseRender = new StubRenderAdapter();
    const slowClipGate = createDeferred<void>();
    let slowMomentId = "";

    const progressiveRender: RenderPort = {
      async renderClip(input: RenderClipInput): Promise<RenderClipOutput> {
        if (input.momentId === slowMomentId) {
          await slowClipGate.promise;
        }
        return baseRender.renderClip(input);
      }
    };

    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      render: progressiveRender,
      enableDevOutbox: true
    });

    const { cookie } = await createVerifiedSession(
      instance,
      email,
      "progressive@example.com"
    );
    const { projectId, momentIds } = await createAnalyzedProject(instance, cookie);
    expect(momentIds.length).toBeGreaterThanOrEqual(2);

    const fastMomentId = momentIds[0]!;
    slowMomentId = momentIds[1]!;

    const startRes = await instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ momentIds: [fastMomentId, slowMomentId] })
    });
    expect(startRes.status).toBe(202);

    // Wait briefly for fast clip to complete while slowClipGate is still unresolved
    interface ClipsSnapshot {
      clips: Array<{
        id: string;
        momentId: string | null;
        renderStatus: string;
        mediaUrl: string | null;
      }>;
      summary: { total: number; ready: number; rendering: number; queued: number; failed: number };
    }
    let snapshot: ClipsSnapshot | null = null;

    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const pollRes = await instance.app.request(`/api/projects/${projectId}/clips`, {
        headers: { cookie }
      });
      expect(pollRes.status).toBe(200);
      snapshot = (await pollRes.json()) as ClipsSnapshot;
      const fastClip = snapshot.clips.find((c) => c.momentId === fastMomentId);
      if (fastClip?.renderStatus === "ready") {
        break;
      }
    }

    const fastClipMid = snapshot?.clips.find((c) => c.momentId === fastMomentId);
    const slowClipMid = snapshot?.clips.find((c) => c.momentId === slowMomentId);
    expect(fastClipMid?.renderStatus).toBe("ready");
    expect(fastClipMid?.mediaUrl).toBe(`/api/clips/${fastClipMid!.id}/download`);
    expect(["queued", "rendering"]).toContain(slowClipMid?.renderStatus);
    expect(snapshot?.summary.ready).toBe(1);

    // Release slow clip and verify batch completes
    slowClipGate.resolve();
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const pollRes = await instance.app.request(`/api/projects/${projectId}/clips`, {
        headers: { cookie }
      });
      snapshot = (await pollRes.json()) as ClipsSnapshot;
      if (snapshot.summary.ready === 2) {
        break;
      }
    }

    expect(snapshot?.summary).toMatchObject({
      total: 2,
      ready: 2,
      rendering: 0,
      queued: 0,
      failed: 0
    });

    // Verify first_clip_rendered analytics event emitted once
    const events = instance.services.db
      .prepare(`SELECT event_name FROM analytics_events WHERE project_id = ? AND event_name = 'first_clip_rendered'`)
      .all(projectId) as Array<{ event_name: string }>;
    expect(events).toHaveLength(1);
  });

  it("isolates single clip failures, automatically retries once, and recovers via manual retry without losing successful clips", async () => {
    const render = new StubRenderAdapter();
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      render,
      enableDevOutbox: true
    });

    const { cookie } = await createVerifiedSession(
      instance,
      email,
      "retry-recovery@example.com"
    );
    const { projectId, momentIds } = await createAnalyzedProject(instance, cookie);
    expect(momentIds.length).toBeGreaterThanOrEqual(3);

    const okMomentId = momentIds[0]!;
    const transientFailMomentId = momentIds[1]!;
    const persistentFailMomentId = momentIds[2]!;

    render.failNextForClip(transientFailMomentId);
    render.failAlwaysForClip(persistentFailMomentId);

    const startRes = await instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        momentIds: [okMomentId, transientFailMomentId, persistentFailMomentId]
      })
    });
    expect(startRes.status).toBe(202);

    interface ClipItem {
      id: string;
      momentId: string | null;
      renderStatus: string;
      autoRetryCount: number;
      renderError: string | null;
      mediaUrl: string | null;
    }
    let clips: ClipItem[] = [];
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const res = await instance.app.request(`/api/projects/${projectId}/clips`, {
        headers: { cookie }
      });
      const body = (await res.json()) as {
        clips: ClipItem[];
        summary: { queued: number; rendering: number };
      };
      clips = body.clips;
      if (body.summary.queued === 0 && body.summary.rendering === 0) {
        break;
      }
    }

    const okClip = clips.find((c) => c.momentId === okMomentId)!;
    const transientClip = clips.find((c) => c.momentId === transientFailMomentId)!;
    const persistentClip = clips.find((c) => c.momentId === persistentFailMomentId)!;

    // Healthy clip stayed intact and ready
    expect(okClip.renderStatus).toBe("ready");
    expect(okClip.autoRetryCount).toBe(0);

    // Transient failure auto-retried once and succeeded
    expect(transientClip.renderStatus).toBe("ready");
    expect(transientClip.autoRetryCount).toBe(1);
    expect(transientClip.renderError).toBeNull();

    // Persistent failure auto-retried once, then landed in failed state with error
    expect(persistentClip.renderStatus).toBe("failed");
    expect(persistentClip.autoRetryCount).toBe(1);
    expect(persistentClip.renderError).toMatch(/persistent render failure/i);

    // Download on failed clip returns 409
    const failedDl = await instance.app.request(`/api/clips/${persistentClip.id}/download`, {
      headers: { cookie }
    });
    expect(failedDl.status).toBe(409);

    // Clear persistent failure and manually retry
    render.clearFailuresForClip(persistentFailMomentId);
    const retryRes = await instance.app.request(`/api/clips/${persistentClip.id}/retry`, {
      method: "POST",
      headers: { cookie }
    });
    expect(retryRes.status).toBe(202);

    let recovered: ClipItem | null = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const res = await instance.app.request(`/api/clips/${persistentClip.id}`, {
        headers: { cookie }
      });
      const body = (await res.json()) as { clip: ClipItem };
      if (body.clip.renderStatus === "ready") {
        recovered = body.clip;
        break;
      }
    }
    expect(recovered?.renderStatus).toBe("ready");
    expect(recovered?.renderError).toBeNull();
    expect(recovered?.mediaUrl).toBe(`/api/clips/${persistentClip.id}/download`);
  });

  it("enforces 720p watermarked output for free trial and 1080p clean output for paid workspaces with valid MP4 downloads", async () => {
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      enableDevOutbox: true
    });

    // 1. Free trial user -> 720p watermarked
    const trialSession = await createVerifiedSession(
      instance,
      email,
      "trial-export@example.com"
    );
    const trialProject = await createAnalyzedProject(instance, trialSession.cookie);
    const trialRenderRes = await instance.app.request(
      `/api/projects/${trialProject.projectId}/render`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: trialSession.cookie },
        body: JSON.stringify({ topN: 1 })
      }
    );
    expect(trialRenderRes.status).toBe(202);

    let trialClipId = "";
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const res = await instance.app.request(
        `/api/projects/${trialProject.projectId}/clips`,
        { headers: { cookie: trialSession.cookie } }
      );
      const body = (await res.json()) as {
        clips: Array<{
          id: string;
          resolution: string;
          watermarked: boolean;
          renderStatus: string;
        }>;
      };
      if (body.clips[0]?.renderStatus === "ready") {
        trialClipId = body.clips[0].id;
        expect(body.clips[0].resolution).toBe("720p");
        expect(body.clips[0].watermarked).toBe(true);
        break;
      }
    }
    expect(trialClipId).not.toBe("");

    const trialDl = await instance.app.request(`/api/clips/${trialClipId}/download`, {
      headers: { cookie: trialSession.cookie }
    });
    expect(trialDl.status).toBe(200);
    expect(trialDl.headers.get("content-type")).toBe("video/mp4");
    expect(trialDl.headers.get("x-virality-resolution")).toBe("720p");
    expect(trialDl.headers.get("x-virality-watermarked")).toBe("true");
    const trialBytes = new Uint8Array(await trialDl.arrayBuffer());
    expect(trialBytes.byteLength).toBeGreaterThan(24);
    expect(new TextDecoder().decode(trialBytes.slice(4, 8))).toBe("ftyp");
    expect(new TextDecoder().decode(trialBytes)).toContain('"resolution":"720p"');
    expect(new TextDecoder().decode(trialBytes)).toContain('"watermarked":true');

    // 2. Pro workspace user -> 1080p clean (not watermarked)
    const proSession = await createVerifiedSession(
      instance,
      email,
      "pro-export@example.com"
    );
    instance.services.db
      .prepare(`UPDATE users SET plan = 'pro' WHERE id = ?`)
      .run(proSession.userId);

    const proProject = await createAnalyzedProject(instance, proSession.cookie);
    const proRenderRes = await instance.app.request(
      `/api/projects/${proProject.projectId}/render`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: proSession.cookie },
        body: JSON.stringify({ topN: 1 })
      }
    );
    expect(proRenderRes.status).toBe(202);

    let proClipId = "";
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const res = await instance.app.request(
        `/api/projects/${proProject.projectId}/clips`,
        { headers: { cookie: proSession.cookie } }
      );
      const body = (await res.json()) as {
        clips: Array<{
          id: string;
          resolution: string;
          watermarked: boolean;
          renderStatus: string;
        }>;
      };
      if (body.clips[0]?.renderStatus === "ready") {
        proClipId = body.clips[0].id;
        expect(body.clips[0].resolution).toBe("1080p");
        expect(body.clips[0].watermarked).toBe(false);
        break;
      }
    }
    expect(proClipId).not.toBe("");

    const proDl = await instance.app.request(`/api/clips/${proClipId}/download`, {
      headers: { cookie: proSession.cookie }
    });
    expect(proDl.status).toBe(200);
    expect(proDl.headers.get("x-virality-resolution")).toBe("1080p");
    expect(proDl.headers.get("x-virality-watermarked")).toBe("false");
    const proBytes = new Uint8Array(await proDl.arrayBuffer());
    expect(new TextDecoder().decode(proBytes.slice(4, 8))).toBe("ftyp");
    expect(new TextDecoder().decode(proBytes)).toContain('"resolution":"1080p"');
    expect(new TextDecoder().decode(proBytes)).toContain('"watermarked":false');
  });

  it("supports post-render lightweight edits (trim, caption text, crop offset, appearance) and re-renders cleanly", async () => {
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      enableDevOutbox: true
    });

    const { cookie, userId } = await createVerifiedSession(
      instance,
      email,
      "editor@example.com"
    );
    // Full post-render editor (crop reframing + appearance styling) belongs to paid plans
    instance.services.db
      .prepare(`UPDATE users SET plan = 'pro' WHERE id = ?`)
      .run(userId);
    const { projectId, momentIds } = await createAnalyzedProject(instance, cookie);

    await instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ momentIds: [momentIds[0]!] })
    });

    let clipId = "";
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const res = await instance.app.request(`/api/projects/${projectId}/clips`, {
        headers: { cookie }
      });
      const body = (await res.json()) as {
        clips: Array<{ id: string; renderStatus: string }>;
      };
      if (body.clips[0]?.renderStatus === "ready") {
        clipId = body.clips[0].id;
        break;
      }
    }
    expect(clipId).not.toBe("");

    // Reject invalid trim boundaries or out-of-range crop offset
    const badPatch = await instance.app.request(`/api/clips/${clipId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ startSec: 50, endSec: 20 })
    });
    expect(badPatch.status).toBe(400);

    const badCrop = await instance.app.request(`/api/clips/${clipId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ cropOffsetX: 90 })
    });
    expect(badCrop.status).toBe(400);

    // Apply valid lightweight edits: trim, caption text, crop offset, appearance
    const patchRes = await instance.app.request(`/api/clips/${clipId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        startSec: 12,
        endSec: 44,
        cropOffsetX: -25,
        captionCues: [
          { startSec: 12, endSec: 28, text: "Corrected hook caption line." },
          { startSec: 28, endSec: 44, text: "Tightened takeaway line." }
        ],
        appearance: {
          captionStyle: "high_contrast",
          fontFamily: "Space Grotesk",
          accentColor: "#ff9f1c"
        }
      })
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      clip: {
        startSec: number;
        endSec: number;
        durationSec: number;
        cropOffsetX: number;
        captionCues: Array<{ startSec: number; endSec: number; text: string }>;
        appearance: {
          captionStyle: string;
          fontFamily: string;
          primaryColor: string;
          accentColor: string;
        };
        renderStatus: string;
      };
    };

    expect(patched.clip.renderStatus).toBe("ready");
    expect(patched.clip.startSec).toBe(12);
    expect(patched.clip.endSec).toBe(44);
    expect(patched.clip.durationSec).toBe(32);
    expect(patched.clip.cropOffsetX).toBe(-25);
    expect(patched.clip.captionCues).toEqual([
      { startSec: 12, endSec: 28, text: "Corrected hook caption line." },
      { startSec: 28, endSec: 44, text: "Tightened takeaway line." }
    ]);
    expect(patched.clip.appearance).toMatchObject({
      captionStyle: "high_contrast",
      fontFamily: "Space Grotesk",
      accentColor: "#ff9f1c"
    });

    // Verify updated bytes and VTT captions reflect edits
    const dlRes = await instance.app.request(`/api/clips/${clipId}/download`, {
      headers: { cookie }
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("x-virality-crop-offset-x")).toBe("-25");
    const dlText = new TextDecoder().decode(new Uint8Array(await dlRes.arrayBuffer()));
    expect(dlText).toContain('"startSec":12');
    expect(dlText).toContain('"endSec":44');
    expect(dlText).toContain('"cropOffsetX":-25');
    expect(dlText).toContain('"captionStyle":"high_contrast"');

    const vttRes = await instance.app.request(`/api/clips/${clipId}/captions.vtt`, {
      headers: { cookie }
    });
    expect(vttRes.status).toBe(200);
    const vttText = await vttRes.text();
    expect(vttText).toContain("Corrected hook caption line.");
    expect(vttText).toContain("Tightened takeaway line.");
  });
});
