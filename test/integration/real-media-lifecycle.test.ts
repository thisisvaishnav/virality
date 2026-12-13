import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSyntheticMediaFixture } from "../helpers/native-media-fixture.js";
import { FileSourceMediaStorage, NodeMediaUploadAdapter } from "../../src/server/adapters/node-source-media.js";
import { LocalWhisperAdapter } from "../../src/server/adapters/node-whisper.js";
import { NodeMediaAnalysisAdapter } from "../../src/server/adapters/node-media-analysis.js";
import { reconcileNodeSourceStorage } from "../../src/server/adapters/node-real-media.js";
import { bootstrapPgOwner, createPgAppHarness } from "../helpers/pg-app.js";

describe.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1")("Real-source lifecycle", () => {
  it("refunds a failed analysis and purges expired media without reviving it on upgrade", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-media-lifecycle-"));
    const storage = new FileSourceMediaStorage(join(dir, "media"));
    const path = await createSyntheticMediaFixture(dir);
    const tempRoot = join(dir, "scratch");
    await mkdir(tempRoot);
    const h = await createPgAppHarness({
      mediaUpload: new NodeMediaUploadAdapter(storage),
      transcriptionScoring: new NodeMediaAnalysisAdapter({
        resolveSource: async () => ({ path, durationSec: 10, inputFormat: "mov" }),
        speechToText: new LocalWhisperAdapter({ binary: "/usr/bin/false", model: join(dir, "unused-model"), tempRoot })
      })
    });

    try {
      const owner = await bootstrapPgOwner(h, "media-lifecycle@example.com");
      const headers = { ...owner.headers, "content-type": "application/json" };
      const sourceFile = await readFile(path);
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(sourceFile)], { type: "video/mp4" }), "actual.mp4");
      const upload = await h.instance.app.request("/api/sources/upload", {
        method: "POST", headers: owner.headers, body: form
      });
      expect(upload.status).toBe(201);
      const { source, project } = await upload.json() as { source: { id: string }; project: { id: string } };
      const [before] = await h.ctx.sql<Array<{ file_path: string }>>`
        SELECT file_path FROM sources WHERE id = ${source.id}
      `;
      expect(await storage.exists(before!.file_path)).toBe(true);
      const details = await h.instance.services.source.getProjectDetails(project.id, owner.userId);
      const configured = await h.instance.app.request('/api/projects/' + project.id + '/config', {
        method: "PUT", headers,
        body: JSON.stringify({ ...details.config, durationMode: "custom", durationMinSec: 5, durationMaxSec: 8 })
      });
      expect(configured.ok).toBe(true);
      const analysis = await h.instance.app.request(`/api/projects/${project.id}/analyze`, {
        method: "POST", headers, body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
      });
      expect(analysis.status).toBe(500);
      expect(await readdir(tempRoot)).toEqual([]);
      const ledger = await h.ctx.sql<Array<{ entry_type: string; minutes_delta: number }>>`
        SELECT entry_type, minutes_delta FROM minute_ledger
        WHERE account_id = ${owner.userId} ORDER BY seq
      `;
      expect(ledger).toContainEqual({ entry_type: "reserve", minutes_delta: -1 });
      expect(ledger).toContainEqual({ entry_type: "refund", minutes_delta: 1 });
      expect((await h.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes).toBe(10);
      expect(await storage.exists(before!.file_path)).toBe(true);
      await h.ctx.sql`
        INSERT INTO cached_transcripts (source_id, language, covered_start_sec, covered_end_sec, cues)
        VALUES (${source.id}, 'en', 0, 5, ${h.ctx.sql.json([])})
      `;
      const [clip] = await h.ctx.sql<Array<{ id: string }>>`
        INSERT INTO clips (project_id, workspace_id, title, start_sec, end_sec,
          render_status, media_bytes, media_url, vtt_content, retention_expires_at)
        VALUES (${project.id}, ${owner.workspaceId}, 'fixture', 0, 5,
          'ready', ${sourceFile.subarray(0, 64)}, '/fixture.mp4', 'WEBVTT',
          ${new Date(h.clock.now().getTime() + 24 * 3_600_000).toISOString()})
        RETURNING id
      `;
      h.clock.advanceHours(25);
      await reconcileNodeSourceStorage(h.instance, h.ctx.sql, storage, h.clock.now());
      expect(await storage.exists(before!.file_path)).toBe(false);
      const [after] = await h.ctx.sql<Array<{ file_path: string | null; status: string; failure_code: string }>>`
        SELECT file_path, status, failure_code FROM sources WHERE id = ${source.id}
      `;
      expect(after).toEqual({ file_path: null, status: "expired", failure_code: "MEDIA_PURGED" });
      const cached = await h.ctx.sql`SELECT id FROM cached_transcripts WHERE source_id = ${source.id}`;
      expect(cached).toHaveLength(0);
      const [expiredClip] = await h.ctx.sql<Array<{ media_bytes: Uint8Array | null; vtt_content: string | null; render_status: string }>>`
        SELECT media_bytes, vtt_content, render_status FROM clips WHERE id = ${clip!.id}
      `;
      expect(expiredClip).toEqual({ media_bytes: null, vtt_content: null, render_status: "failed" });

      const upgrade = await h.instance.app.request("/api/billing/checkout", {
        method: "POST", headers, body: JSON.stringify({ plan: "pro", interval: "monthly" })
      });
      expect(upgrade.ok).toBe(true);
      const [upgraded] = await h.ctx.sql<Array<{ status: string }>>`SELECT status FROM sources WHERE id = ${source.id}`;
      expect(upgraded?.status).toBe("expired");
    } finally {
      h.instance.close();
      await h.ctx.cleanup();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refunds a job whose source is deleted while it runs, without restoring transcripts", async () => {
    const root = await mkdtemp(join(tmpdir(), "virality-media-delete-race-"));
    const storage = new FileSourceMediaStorage(join(root, "media"));
    let entered!: () => void;
    let resume!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const release = new Promise<void>((resolve) => { resume = resolve; });
    const h = await createPgAppHarness({
      mediaUpload: new NodeMediaUploadAdapter(storage),
      transcriptionScoring: { async analyze() {
        entered();
        await release;
        return { cues: [{ startSec: 2, endSec: 8, text: "Fixture subtitle" }], candidates: [] };
      } }
    });
    let job: Promise<Response> | undefined;
    try {
      const owner = await bootstrapPgOwner(h, "media-delete-race@example.com");
      const bytes = await readFile(await createSyntheticMediaFixture(root));
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(bytes)], { type: "video/mp4" }), "race.mp4");
      const uploaded = await h.instance.app.request("/api/sources/upload", {
        method: "POST", headers: owner.headers, body: form
      });
      expect(uploaded.status).toBe(201);
      const { source, project } = await uploaded.json() as { source: { id: string }; project: { id: string } };
      const processing = Promise.resolve(h.instance.app.request(`/api/projects/${project.id}/analyze`, {
        method: "POST", headers: { ...owner.headers, "content-type": "application/json" },
        body: JSON.stringify({ clipType: "viral_clips" })
      }));
      job = processing;
      await Promise.race([started, processing.then(() => { throw new Error("Analysis never started."); })]);
      const deleted = await h.instance.app.request(`/api/sources/${source.id}`, {
        method: "DELETE", headers: owner.headers
      });
      expect(deleted.status).toBe(200);
      resume();
      expect((await processing).status).toBe(410);
      expect((await h.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes).toBe(10);
      expect(await h.ctx.sql`SELECT id FROM cached_transcripts WHERE source_id = ${source.id}`).toHaveLength(0);
    } finally {
      resume();
      await job?.catch(() => undefined);
      h.instance.close();
      await h.ctx.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });
});
