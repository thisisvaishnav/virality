import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { StubRenderAdapter } from "../../src/server/adapters/stubs.js";
import type {
  RenderClipInput,
  RenderClipOutput,
  RenderPort
} from "../../src/server/adapters/ports.js";
import {
  bootstrapPgOwner,
  createPgAppHarness,
  type PgAppHarness
} from "../helpers/pg-app.js";

async function createAnalyzedProject(
  harness: PgAppHarness,
  headers: { authorization: string }
): Promise<{
  projectId: string;
  momentIds: string[];
}> {
  const ingestRes = await harness.instance.app.request("/api/sources/youtube", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
  });
  expect(ingestRes.status).toBe(201);
  const ingestBody = (await ingestRes.json()) as { project: { id: string } };
  const projectId = ingestBody.project.id;

  const analyzeRes = await harness.instance.app.request(`/api/projects/${projectId}/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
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
  let harness: PgAppHarness | null = null;

  afterEach(async () => {
    if (harness) {
      harness.instance.close();
      await harness.ctx.cleanup();
      harness = null;
    }
  });

  beforeEach(() => {
    // Harness instantiated per test to allow custom RenderPort injection where needed
  });

  it("renders captions from an earlier cached range even when a later range was added", async () => {
    harness = await createPgAppHarness({ initialIso: "2026-06-02T10:00:00.000Z" });
    const owner = await bootstrapPgOwner(harness, "earlier-range@example.com");
    const { projectId, momentIds } = await createAnalyzedProject(harness, owner.headers);
    const [project] = await harness.ctx.sql`SELECT source_id FROM projects WHERE id = ${projectId}`;
    const [moment] = await harness.ctx.sql`SELECT start_sec, end_sec FROM candidate_moments WHERE id = ${momentIds[0]!}`;
    expect(project?.source_id).toBeTruthy();
    expect(moment?.start_sec).toBeDefined();
    const sql = harness.ctx.sql;
    const startSec = Number(moment?.start_sec);
    const endSec = startSec + 0.5;
    const first = [{ startSec, endSec, text: "The exact first-range speech cue." }];
    const later = [{ startSec: 1000, endSec: 1001, text: "Later range." }];
    await sql`DELETE FROM cached_transcripts WHERE source_id = ${project?.source_id} AND language = 'en'`;
    await sql`
      INSERT INTO cached_transcripts (source_id,language,covered_start_sec,covered_end_sec,cues,created_at) VALUES
      (${project?.source_id},'en',${Math.floor(startSec)},${Math.ceil(endSec)},${sql.json(first)},'2026-06-02T10:01:00Z'),
      (${project?.source_id},'en',1000,1001,${sql.json(later)},'2026-06-02T10:02:00Z')
    `;
    const response = await harness.instance.app.request('/api/projects/' + projectId + '/render', {
      method: "POST", headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ momentIds: [momentIds[0]!] })
    });
    expect(response.status).toBe(202);
    await harness.instance.waitForBackgroundTasks();
    const [clip] = await sql`SELECT id FROM clips WHERE project_id = ${projectId}`;
    const vtt = await harness.instance.app.request('/api/clips/' + clip?.id + '/captions.vtt', { headers: owner.headers });
    expect(vtt.status).toBe(200);
    expect(await vtt.text()).toContain("The exact first-range speech cue.");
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

    harness = await createPgAppHarness({
      initialIso: "2026-06-02T10:00:00.000Z",
      render: progressiveRender,
      enableDevOutbox: true
    });

    const owner = await bootstrapPgOwner(harness, "progressive@example.com");
    const { projectId, momentIds } = await createAnalyzedProject(harness, owner.headers);
    expect(momentIds.length).toBeGreaterThanOrEqual(2);

    const fastMomentId = momentIds[0]!;
    slowMomentId = momentIds[1]!;

    const startRes = await harness.instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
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

    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 15));
      const pollRes = await harness.instance.app.request(`/api/projects/${projectId}/clips`, {
        headers: owner.headers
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
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 15));
      const pollRes = await harness.instance.app.request(`/api/projects/${projectId}/clips`, {
        headers: owner.headers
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
    const events = await harness.ctx.sql<Array<{ event_name: string }>>`
      SELECT event_name
      FROM analytics_events
      WHERE project_id = ${projectId} AND event_name = 'first_clip_rendered'
    `;
    expect(events).toHaveLength(1);
  });

  it("isolates single clip failures, automatically retries once, and recovers via manual retry without losing successful clips", async () => {
    const render = new StubRenderAdapter();
    harness = await createPgAppHarness({
      initialIso: "2026-06-02T10:00:00.000Z",
      render,
      enableDevOutbox: true
    });

    const owner = await bootstrapPgOwner(harness, "retry-recovery@example.com");
    const { projectId, momentIds } = await createAnalyzedProject(harness, owner.headers);
    expect(momentIds.length).toBeGreaterThanOrEqual(3);

    const okMomentId = momentIds[0]!;
    const transientFailMomentId = momentIds[1]!;
    const persistentFailMomentId = momentIds[2]!;

    render.failNextForClip(transientFailMomentId);
    render.failAlwaysForClip(persistentFailMomentId);

    const startRes = await harness.instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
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
      await new Promise((r) => setTimeout(r, 15));
      const res = await harness.instance.app.request(`/api/projects/${projectId}/clips`, {
        headers: owner.headers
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
    const failedDl = await harness.instance.app.request(
      `/api/clips/${persistentClip.id}/download`,
      { headers: owner.headers }
    );
    expect(failedDl.status).toBe(409);

    // Clear persistent failure and manually retry
    render.clearFailuresForClip(persistentFailMomentId);
    const retryRes = await harness.instance.app.request(`/api/clips/${persistentClip.id}/retry`, {
      method: "POST",
      headers: owner.headers
    });
    expect(retryRes.status).toBe(202);

    let recovered: ClipItem | null = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 15));
      const res = await harness.instance.app.request(`/api/clips/${persistentClip.id}`, {
        headers: owner.headers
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
    harness = await createPgAppHarness({
      initialIso: "2026-06-02T10:00:00.000Z",
      enableDevOutbox: true
    });

    // 1. Free trial user -> 720p watermarked
    const trialOwner = await bootstrapPgOwner(harness, "trial-export@example.com");
    const trialProject = await createAnalyzedProject(harness, trialOwner.headers);
    const trialRenderRes = await harness.instance.app.request(
      `/api/projects/${trialProject.projectId}/render`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...trialOwner.headers },
        body: JSON.stringify({ topN: 1 })
      }
    );
    expect(trialRenderRes.status).toBe(202);

    let trialClipId = "";
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 15));
      const res = await harness.instance.app.request(
        `/api/projects/${trialProject.projectId}/clips`,
        { headers: trialOwner.headers }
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

    const trialDl = await harness.instance.app.request(`/api/clips/${trialClipId}/download`, {
      headers: trialOwner.headers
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
    const proOwner = await bootstrapPgOwner(harness, "pro-export@example.com");
    await harness.ctx.sql`UPDATE accounts SET plan = 'pro' WHERE id = ${proOwner.userId}`;

    const proProject = await createAnalyzedProject(harness, proOwner.headers);
    const proRenderRes = await harness.instance.app.request(
      `/api/projects/${proProject.projectId}/render`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...proOwner.headers },
        body: JSON.stringify({ topN: 1 })
      }
    );
    expect(proRenderRes.status).toBe(202);

    let proClipId = "";
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 15));
      const res = await harness.instance.app.request(
        `/api/projects/${proProject.projectId}/clips`,
        { headers: proOwner.headers }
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

    const proDl = await harness.instance.app.request(`/api/clips/${proClipId}/download`, {
      headers: proOwner.headers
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
    harness = await createPgAppHarness({
      initialIso: "2026-06-02T10:00:00.000Z",
      enableDevOutbox: true
    });

    const owner = await bootstrapPgOwner(harness, "editor@example.com");
    // Full post-render editor (crop reframing + appearance styling) belongs to paid plans
    await harness.ctx.sql`UPDATE accounts SET plan = 'pro' WHERE id = ${owner.userId}`;
    const { projectId, momentIds } = await createAnalyzedProject(harness, owner.headers);

    await harness.instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ momentIds: [momentIds[0]!] })
    });

    let clipId = "";
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 15));
      const res = await harness.instance.app.request(`/api/projects/${projectId}/clips`, {
        headers: owner.headers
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
    const badPatch = await harness.instance.app.request(`/api/clips/${clipId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ startSec: 50, endSec: 20 })
    });
    expect(badPatch.status).toBe(400);

    const badCrop = await harness.instance.app.request(`/api/clips/${clipId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ cropOffsetX: 90 })
    });
    expect(badCrop.status).toBe(400);

    // Apply valid lightweight edits: trim, caption text, crop offset, appearance
    const patchRes = await harness.instance.app.request(`/api/clips/${clipId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...owner.headers },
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
    const dlRes = await harness.instance.app.request(`/api/clips/${clipId}/download`, {
      headers: owner.headers
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("x-virality-crop-offset-x")).toBe("-25");
    const dlText = new TextDecoder().decode(new Uint8Array(await dlRes.arrayBuffer()));
    expect(dlText).toContain('"startSec":12');
    expect(dlText).toContain('"endSec":44');
    expect(dlText).toContain('"cropOffsetX":-25');
    expect(dlText).toContain('"captionStyle":"high_contrast"');

    const vttRes = await harness.instance.app.request(`/api/clips/${clipId}/captions.vtt`, {
      headers: owner.headers
    });
    expect(vttRes.status).toBe(200);
    const vttText = await vttRes.text();
    expect(vttText).toContain("Corrected hook caption line.");
    expect(vttText).toContain("Tightened takeaway line.");
  });
});
