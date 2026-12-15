import { SOURCE_UPLOAD_REQUIRED_CODE, SOURCE_UPLOAD_REQUIRED_MESSAGE } from "../../src/shared/youtube.js";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { NodeClipRenderAdapter } from "../../src/server/adapters/node-clip-render.js";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { StubRenderAdapter, StubTranscriptionScoringAdapter } from "../../src/server/adapters/stubs.js";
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
    const retryStarted = createDeferred<void>();
    const releaseRetry = createDeferred<void>();
    const normalRender = render.renderClip.bind(render);
    const attempts = vi.spyOn(render, "renderClip").mockImplementation(async (input) => {
      if (input.clipId === persistentClip.id) {
        retryStarted.resolve();
        await releaseRetry.promise;
      }
      return normalRender(input);
    });
    const retryPath = `/api/clips/${persistentClip.id}/retry`;
    const retry = () => harness!.instance.app.request(retryPath, {
      method: "POST",
      headers: owner.headers
    });
    try {
      expect((await retry()).status).toBe(202);
      await retryStarted.promise;
      expect((await retry()).status).toBe(202);
    } finally {
      releaseRetry.resolve();
    }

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
    expect((await retry()).status).toBe(202);
    await harness.instance.waitForBackgroundTasks();
    expect(attempts.mock.calls.filter(([input]) => input.clipId === persistentClip.id)).toHaveLength(1);
  });

  it("resumes the same saved timestamps after uploading an original", async () => {
    const videoId = "dQw4w9WgXcQ";
    const inspectUpload = vi.fn(async () => ({
      ok: true as const, title: "Original upload", durationSec: 90, filePath: "media:recovery-test"
    }));
    const remove = vi.fn(async () => {});
    const native = new StubRenderAdapter();
    const scoring = new StubTranscriptionScoringAdapter();
    const renderClip = vi.fn(async (input: RenderClipInput) => input.youtubeSource
      ? { ok: false as const, retryable: false, reason: SOURCE_UPLOAD_REQUIRED_MESSAGE }
      : native.renderClip(input));
    harness = await createPgAppHarness({
      youtubeGenerationAvailable: false,
      transcriptionScoring: { supportsYouTubeTranscripts: true, analyze: input => scoring.analyze(input) },
      stagedYouTube: {
        permission: { isVideoPermitted: async id => id === videoId },
        captions: { getCaptions: async () => ({ language: "en", intervals: [{ startSec: 0, endSec: 90, cues: [] }] }) },
        metadata: { inspectUrl: async () => ({ ok: true, videoId, durationSec: 90, title: "Original",
          thumbnailUrl: "https://example.com/poster.jpg" }) }
      },
      mediaUpload: { inspectUpload, remove, exists: async () => true },
      render: { authorizeYouTubeSource: async () => true, renderClip }
    });
    const owner = await bootstrapPgOwner(harness, "recovery-owner@example.com");
    const unrelated = await bootstrapPgOwner(harness, "recovery-stranger@example.com");
    const { projectId, momentIds } = await createAnalyzedProject(harness, owner.headers);
    const [project] = await harness.ctx.sql`SELECT source_id FROM projects WHERE id = ${projectId}`;
    expect((await harness.instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST", headers: { ...owner.headers, "content-type": "application/json" },
      body: JSON.stringify({ momentIds: [momentIds[0]] })
    })).status).toBe(202);
    await harness.instance.waitForBackgroundTasks();
    const [blocked] = await harness.ctx.sql`
      SELECT c.id, c.start_sec, c.end_sec, s.failure_code FROM clips c
      JOIN projects p ON p.id = c.project_id JOIN sources s ON s.id = p.source_id
      WHERE p.id = ${projectId}
    `;
    expect(blocked?.failure_code).toBe(SOURCE_UPLOAD_REQUIRED_CODE);
    const balanceAfterBlock = (await harness.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes;
    const retry = () => harness!.instance.app.request(`/api/clips/${blocked?.id}/retry`,
      { method: "POST", headers: owner.headers });
    expect((await retry()).status).toBe(409);
    const upload = (headers: typeof owner.headers) => {
      const body = new FormData();
      body.append("file", new Blob(["original"], { type: "video/mp4" }), "original.mp4");
      body.append("recoveryProjectId", projectId);
      return harness!.instance.app.request("/api/sources/upload", { method: "POST", headers, body });
    };
    expect((await upload(unrelated.headers)).status).toBe(404);
    expect(inspectUpload).not.toHaveBeenCalled();
    inspectUpload.mockResolvedValueOnce({ ok: true, title: "Wrong original", durationSec: 70, filePath: "media:wrong-original" });
    expect((await upload(owner.headers)).status).toBe(422);
    expect(remove).toHaveBeenCalledExactlyOnceWith("media:wrong-original");
    expect((await upload(owner.headers)).status).toBe(201);
    const [attached] = await harness.ctx.sql`SELECT kind, failure_code FROM sources WHERE id = ${project?.source_id}`;
    expect(attached).toEqual({ kind: "upload", failure_code: null });
    expect((await retry()).ok).toBe(true);
    await harness.instance.waitForBackgroundTasks();
    const latest = renderClip.mock.calls.at(-1)![0];
    expect(latest.youtubeSource).toBeUndefined();
    expect(latest).toMatchObject({ clipId: blocked?.id, startSec: blocked?.start_sec, endSec: blocked?.end_sec });
    const [ready] = await harness.ctx.sql`SELECT render_status FROM clips WHERE id = ${blocked?.id}`;
    expect(ready?.render_status).toBe("ready");
    expect((await harness.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes).toBe(balanceAfterBlock);
    expect((await harness.instance.app.request(`/api/clips/${blocked?.id}/download`, { headers: unrelated.headers })).status).toBe(404);
  });

  it("does not refund a completed moment when its optional 4K variant fails", async () => {
    const standard = new StubRenderAdapter();
    harness = await createPgAppHarness({ render: {
      supports4k: true,
      renderClip: (input) => input.resolution === "2160p"
        ? Promise.resolve({ ok: false, reason: "Fixture print budget exceeded." })
        : standard.renderClip(input)
    } });
    const owner = await bootstrapPgOwner(harness, "4k-variant-failure@example.com");
    const { projectId, momentIds } = await createAnalyzedProject(harness, owner.headers);
    const headers = { ...owner.headers, "content-type": "application/json" };
    const requestRender = (resolution?: string) => harness!.instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST", headers, body: JSON.stringify({ momentIds: [momentIds[0]], resolution })
    });
    expect((await requestRender("2160p")).status).toBe(403);
    await harness.ctx.sql`UPDATE accounts SET plan = 'pro' WHERE id = ${owner.userId}`;
    await harness.ctx.sql`UPDATE candidate_moments SET start_sec = 0, end_sec = 15 WHERE id = ${momentIds[0]!}`;
    expect((await requestRender()).status).toBe(202);
    await harness.instance.waitForBackgroundTasks();
    const ledger = await harness.instance.services.ledger.getBalanceSummary(owner.userId);
    expect((await requestRender("2160p")).status).toBe(202);
    await harness.instance.waitForBackgroundTasks();
    const clips = await harness.ctx.sql`SELECT resolution, render_status FROM clips WHERE project_id = ${projectId} ORDER BY seq`;
    expect(clips).toEqual([
      { resolution: "1080p", render_status: "ready" },
      { resolution: "2160p", render_status: "failed" }
    ]);
    expect((await harness.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes).toBe(ledger.remainingMinutes);
  });

  it.runIf(process.env.VIRALITY_REAL_HIGHRES_TESTS === "1")("keeps the 1080p download and exports a separate, decodable 4K variant", async () => {
    const directory = await mkdtemp(join(tmpdir(), "virality-4k-export-"));
    const exec = promisify(execFile);
    try {
      const original = join(directory, "original.mp4");
      const output = join(directory, "download.mp4");
      await exec("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=3840x2160:r=6:d=4",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-c:v", "libx264",
        "-threads:v", "1", "-preset", "ultrafast", "-crf", "34", "-c:a", "aac", original
      ], { timeout: 30_000 });
      const renderer = new NodeClipRenderAdapter({
        allow4kExport: true, maxConcurrent: 1,
        resolveSource: async () => ({ path: original, durationSec: 4, inputFormat: "mov" })
      });
      harness = await createPgAppHarness({ render: renderer });
      const owner = await bootstrapPgOwner(harness, "real-4k-export@example.com");
      const config = await harness.instance.app.request("/api/public/config");
      expect((await config.json() as { export4kAvailable: boolean }).export4kAvailable).toBe(true);
      await harness.ctx.sql`UPDATE accounts SET plan = 'pro' WHERE id = ${owner.userId}`;
      const { projectId, momentIds } = await createAnalyzedProject(harness, owner.headers);
      await harness.ctx.sql`UPDATE candidate_moments SET start_sec = 0.5, end_sec = 2.5 WHERE id = ${momentIds[0]!}`;
      const headers = { ...owner.headers, "content-type": "application/json" };
      const requestRender = (resolution?: string) => harness!.instance.app.request(`/api/projects/${projectId}/render`, {
        method: "POST", headers, body: JSON.stringify({ momentIds: [momentIds[0]], resolution })
      });
      expect((await requestRender()).status).toBe(202);
      await harness.instance.waitForBackgroundTasks();
      const [base] = await harness.ctx.sql`SELECT id, resolution, media_bytes FROM clips WHERE project_id = ${projectId}`;
      expect(base?.resolution).toBe("1080p");
      const saved1080 = Buffer.from(base!.media_bytes as Uint8Array);
      const mismatch = await harness.instance.app.request(`/api/clips/${base!.id}/download?resolution=2160p`, { headers });
      expect(mismatch.status).toBe(409);
      expect((await requestRender("2160p")).status).toBe(202);
      await harness.instance.waitForBackgroundTasks();

      const [variant] = await harness.ctx.sql`
        SELECT id, render_status FROM clips WHERE project_id = ${projectId} AND resolution = '2160p'
      `;
      expect(variant?.render_status).toBe("ready");
      const rendered = await harness.instance.app.request(`/api/clips/${variant!.id}/download`, { headers });
      expect(rendered.status).toBe(200);
      expect(rendered.headers.get("x-virality-resolution")).toBe("2160p");
      await writeFile(output, Buffer.from(await rendered.arrayBuffer()));
      const info = await exec("ffprobe", [
        "-v", "error", "-show_entries", "stream=codec_name,width,height:format=duration", "-of", "json", output
      ]);
      const media = JSON.parse(info.stdout);
      expect(media.streams).toEqual([
        expect.objectContaining({ codec_name: "h264", width: 2160, height: 3840 }),
        expect.objectContaining({ codec_name: "aac" })
      ]);
      expect(Number(media.format.duration)).toBeCloseTo(2, 1);
      await exec("ffmpeg", ["-v", "error", "-xerror", "-i", output, "-f", "null", "-"], { timeout: 30_000 });
      const old = await harness.instance.app.request(`/api/clips/${base!.id}/download`, { headers });
      expect(Buffer.from(await old.arrayBuffer()).equals(saved1080)).toBe(true);
      await harness.ctx.sql`UPDATE accounts SET plan = 'free_trial' WHERE id = ${owner.userId}`;
      expect((await harness.instance.app.request(`/api/clips/${variant!.id}/download?resolution=720p`, { headers })).status).toBe(403);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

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
