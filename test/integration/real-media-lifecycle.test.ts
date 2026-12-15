import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createSyntheticMediaFixture } from "../helpers/native-media-fixture.js";
import { FileSourceMediaStorage, NodeMediaUploadAdapter } from "../../src/server/adapters/node-source-media.js";
import { LocalWhisperAdapter } from "../../src/server/adapters/node-whisper.js";
import { NodeMediaAnalysisAdapter } from "../../src/server/adapters/node-media-analysis.js";
import { makeNodeMediaAdapters, reconcileNodeSourceStorage } from "../../src/server/adapters/node-real-media.js";
import { audioPeak, createTimedClipAudio, createTimedClipVideo, pickFrameColor } from "../helpers/timed-clip-fixture.js";
import { createApp } from "../../src/server/app.js";
import type { ScoredCandidate } from "../../src/server/adapters/ports.js";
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
  it("renders only the selected late YouTube moment and keeps 1080p and 4K downloads after segment cleanup", async () => {
    const root = await mkdtemp(join(tmpdir(), "virality-selected-moment-"));
    const scratch = join(root, "scratch");
    await mkdir(scratch);
    const media = new Map<string, Buffer>();
    const requests: Array<{ path: string; range: string }> = [];
    const prefix = 8 * 1024 * 1024;
    const server = createServer((req, res) => {
      const path = req.url ?? "";
      const range = req.headers.range ?? "";
      requests.push({ path, range });
      const asset = media.get(path);
      if (!asset || range !== `bytes=${prefix}-${prefix + asset.length - 1}`) {
        res.writeHead(416).end();
        return;
      }
      res.writeHead(206, {
        "Content-Range": `bytes ${prefix}-${prefix + asset.length - 1}/${prefix + asset.length}`,
        "Content-Length": asset.length
      }).end(asset);
    });
    const h = await createPgAppHarness();
    let originClosed = false;
    try {
      const files = { "/v1080": join(root, "v1080.mkv"), "/v2160": join(root, "v2160.mkv"), "/audio": join(root, "audio.mka") };
      createTimedClipVideo(files["/v1080"], "1920x1080");
      createTimedClipVideo(files["/v2160"], "3840x2160");
      createTimedClipAudio(files["/audio"]);
      for (const [name, path] of Object.entries(files)) media.set(name, await readFile(path));
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected loopback server.");
      const origin = `http://127.0.0.1:${address.port}`;
      const windowFor = (name: keyof typeof files) => {
        const length = media.get(name)!.length;
        return { startSec: 1086.5, endSec: 1123.5, range: {
          url: origin + name, offset: prefix, length, objectLength: prefix + length, inputFormat: "matroska" as const
        } };
      };
      const videoId = "sample00001";
      let allowed = true;
      const resolveFormats = vi.fn(async () => ({
        videoId, formats: [
          { kind: "video" as const, id: "1080", width: 1920, height: 1080, windows: [windowFor("/v1080")] },
          { kind: "video" as const, id: "2160", width: 3840, height: 2160, windows: [windowFor("/v2160")] },
          { kind: "audio" as const, id: "en", language: "en", windows: [windowFor("/audio")] }
        ]
      }));
      const node = makeNodeMediaAdapters(h.ctx.sql, {
        rootDir: join(root, "uploads"), segmentTempRoot: scratch, clock: h.clock,
        allow4kExport: true, allowYouTubeSegmentOrigin: url => url.origin === origin,
        youtubeMomentProvider: { resolveFormats },
        stagedYouTube: {
          metadata: { inspectUrl: async () => ({ ok: true, videoId, title: "Independent timed media",
            thumbnailUrl: "https://example.test/fixture.jpg", durationSec: 1200 }) },
          permission: { isVideoPermitted: async id => allowed && id === videoId },
          captions: { getCaptions: async () => ({ language: "en", intervals: [{
            startSec: 0, endSec: 1200, cues: [{ startSec: 1092, endSec: 1092.8, text: "Aligned caption" }]
          }] }) }
        }
      });
      const candidates: ScoredCandidate[] = Array.from({ length: 20 }, (_, index) => {
        const startSec = index === 19 ? 1090 : 30 * index;
        return {
          startSec, endSec: startSec + 30, suggestedStartSec: null, suggestedEndSec: null, autoFixed: false,
          fixConfidence: "none", fixNote: null, summary: "Candidate " + index, oneLineReason: "Synthetic ranking fixture",
          weakTraitWarning: null, overallScore: 95, strengthLabel: "strong", isWeakerCandidate: false,
          hookScore: 90, retentionScore: 90, emotionScore: 90, clarityScore: 90, trendScore: 90, transcriptExcerpt: "Aligned caption"
        };
      });
      // Real app, persistence, stage access and native renderer. Only the
      // scoring output is deterministic so the fixture yields exactly 20.
      h.instance.close();
      h.instance = createApp({
        ...node.overrides, pg: h.ctx.sql, clock: h.clock, jwtVerifier: h.jwtVerifier, authAdmin: h.authAdmin,
        env: { NODE_ENV: "test" },
        transcriptionScoring: {
          supportsYouTubeTranscripts: true,
          analyze: async input => ({ cues: input.youtubeTranscript?.cues ?? [], candidates })
        }
      });
      const owner = await bootstrapPgOwner(h, "late-render@example.com");
      const stranger = await bootstrapPgOwner(h, "other-render@example.com");
      await h.ctx.sql`UPDATE accounts SET plan = 'pro' WHERE id = ${owner.userId}`;
      await h.ctx.sql`UPDATE workspaces SET auto_generate_enabled = true WHERE id = ${owner.workspaceId}`;
      const app = h.instance.app;
      const post = (path: string, body: unknown, headers = owner.headers) => app.request(path, {
        method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body)
      });
      const imported = await post("/api/sources/youtube", { url: `https://www.youtube.com/watch?v=${videoId}` });
      expect(imported.status).toBe(201);
      const { project, source } = await imported.json() as { project: { id: string }; source: { id: string } };
      const analyzed = await post(`/api/projects/${project.id}/analyze`, {});
      expect(analyzed.status).toBe(201);
      const result = await analyzed.json() as { moments: Array<{ id: string; startSec: number; endSec: number }> };
      expect(result.moments).toHaveLength(20);
      const selected = result.moments.find(moment => moment.startSec === 1090)!;
      expect(selected.endSec).toBe(1120);
      expect(resolveFormats).not.toHaveBeenCalled();
      expect(requests).toEqual([]);
      expect(await h.ctx.sql`SELECT id FROM clips`).toHaveLength(0);
      expect(await h.ctx.sql`SELECT file_path FROM sources WHERE id = ${source.id}`).toEqual([{ file_path: null }]);

      const endpoint = `/api/projects/${project.id}/render`;
      expect((await post(endpoint, { momentIds: [selected.id] }, stranger.headers)).status).toBe(404);
      expect((await post(endpoint, { momentIds: [selected.id] })).ok).toBe(true);
      await h.instance.waitForBackgroundTasks();
      expect(requests.map(req => req.path)).toEqual(["/v1080", "/audio"]);
      expect(resolveFormats).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ startSec: 1087, endSec: 1123 }));
      expect(await readdir(scratch)).toEqual([]);
      allowed = false;
      expect((await post(endpoint, { momentIds: [selected.id], resolution: "2160p" })).status).toBe(403);
      expect(resolveFormats).toHaveBeenCalledTimes(1);
      allowed = true;
      expect((await post(endpoint, { momentIds: [selected.id], resolution: "2160p" })).ok).toBe(true);
      await h.instance.waitForBackgroundTasks();
      expect(requests.map(req => req.path)).toEqual(["/v1080", "/audio", "/v2160", "/audio"]);
      expect(resolveFormats).toHaveBeenCalledTimes(2);
      expect(await readdir(scratch)).toEqual([]);

      const clips = await h.ctx.sql<Array<{ id: string; resolution: string; start_sec: number; end_sec: number;
        render_status: string; render_error: string | null; vtt_content: string; caption_cues: unknown }>>`
        SELECT id, resolution, start_sec, end_sec, render_status, render_error, vtt_content, caption_cues
        FROM clips ORDER BY seq`;
      expect(clips).toHaveLength(2);
      for (const clip of clips) {
        expect(clip).toMatchObject({
          start_sec: 1090, end_sec: 1120, render_status: "ready", render_error: null,
          caption_cues: [{ startSec: 1092, endSec: 1092.8, text: "Aligned caption" }]
        });
        expect(clip.vtt_content).toContain("00:00:02.000 --> 00:00:02.800\nAligned caption");
      }

      await new Promise<void>(resolve => server.close(() => resolve()));
      originClosed = true;
      await Promise.all(Object.values(files).map(file => rm(file)));
      const sizes = [[1080, 1920], [2160, 3840]] as const;
      for (const [index, clip] of clips.entries()) {
        const [width, height] = sizes[index]!;
        expect(clip.resolution).toBe(index === 0 ? "1080p" : "2160p");
        const url = `/api/clips/${clip.id}/download`;
        expect((await app.request(url, { headers: stranger.headers })).status).toBe(404);
        const download = await app.request(url, { headers: owner.headers });
        expect(download.status).toBe(200);
        const output = join(root, `download-${clip.resolution}.mp4`);
        await writeFile(output, new Uint8Array(await download.arrayBuffer()));
        const measured = JSON.parse(execFileSync("ffprobe", [
          "-v", "error", "-show_entries", "stream=codec_name,width,height,duration:format=duration,size",
          "-of", "json", output
        ], { encoding: "utf8" }));
        expect(measured.streams).toMatchObject([{ codec_name: "h264", width, height }, { codec_name: "aac" }]);
        expect(Number(measured.format.duration)).toBeCloseTo(30, 1);
        execFileSync("ffmpeg", ["-v", "error", "-xerror", "-threads", "2", "-i", output,
          "-map", "0:v", "-map", "0:a", "-f", "null", "-"]);
        expect(pickFrameColor(output, 0)[0]).toBeGreaterThan(160);
        expect(pickFrameColor(output, 29.93)[2]).toBeGreaterThan(160);
        expect(audioPeak(output, 2.1)).toBeGreaterThan(8000);
        console.info(JSON.stringify({ case: "saved_selected_clip", input: index ? [3840, 2160] : [1920, 1080],
          output: [width, height], durationSec: Number(measured.format.duration), bytes: Number(measured.format.size) }));
      }
      expect(await readdir(scratch)).toEqual([]);
    } finally {
      h.instance.close();
      await h.instance.waitForBackgroundTasks();
      if (!originClosed && server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      await h.ctx.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  }, 180_000);

});
