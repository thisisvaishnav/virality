import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { makeNodeMediaAdapters } from "../../src/server/adapters/node-real-media.js";
import { NodeYouTubeMetadataAdapter } from "../../src/server/adapters/node-youtube-import.js";
import { FileSourceMediaStorage } from "../../src/server/adapters/node-source-media.js";
import { bootstrapPgOwner, createPgAppHarness } from "../helpers/pg-app.js";
import { createYouTubeCliFixture } from "../helpers/youtube-cli-fixture.js";

const exec = promisify(execFile);
describe.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1")("YouTube URL to native MP4 export", () => {
  async function setup() {
    const root = await mkdtemp(join(tmpdir(), "youtube-full-flow-"));
    const fixture = await createYouTubeCliFixture(root, 30);
    const h = await createPgAppHarness();
    const storage = new FileSourceMediaStorage(join(root, "objects"));
    const youtubeMetadata = new NodeYouTubeMetadataAdapter({ binary: fixture.binary, storage, tempRoot: root });
    const node = makeNodeMediaAdapters(h.ctx.sql, {
      rootDir: join(root, "objects"), renderScratchRoot: join(root, "renders"), clock: h.clock, youtubeMetadata,
      speechToText: { transcribe: async () => [
        { startSec: 2, endSec: 10, text: "The problem was we could not fit a full video on disk." },
        { startSec: 10, endSec: 22, text: "Instead, we used three small clips, which reduced transfer by 90% and saved time for every creator." }
      ] }
    });
    h.instance.close();
    h.instance = createApp({ ...node.overrides, pg: h.ctx.sql, clock: h.clock,
      jwtVerifier: h.jwtVerifier, authAdmin: h.authAdmin, env: { NODE_ENV: "test" } });
    const owner = await bootstrapPgOwner(h, "youtube-import-owner@example.com");
    const other = await bootstrapPgOwner(h, "youtube-import-other@example.com");
    const post = (path: string, body: unknown, headers = owner.headers) => h.instance.app.request(path, {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body)
    });
    const cleanup = async () => { h.instance.close(); await h.ctx.cleanup(); await rm(root, { recursive: true, force: true }); };
    return { root, fixture, h, storage, owner, other, post, cleanup };
  }

  it("imports, frames, analyzes, renders and downloads decodable media with account isolation and deletion", async () => {
    const { root, h, owner, other, post, cleanup, storage } = await setup();
    try {
      const capability = await h.instance.app.request("/api/public/config");
      expect(await capability.json()).toMatchObject({ youtubeGenerationAvailable: true, referenceFramesAvailable: true, framingVideoPreviewAvailable: true });
      const denied = await post("/api/sources/youtube", { url: "https://youtu.be/BaW_jenozKc" }, {} as typeof owner.headers);
      expect(denied.status).toBe(401);
      const imported = await post("/api/sources/youtube", { url: "https://youtu.be/BaW_jenozKc" });
      expect(imported.status, await imported.clone().text()).toBe(201);
      const { source, project } = await imported.json() as { source: { id: string; filePath: string | null }; project: { id: string } };
      expect(source.filePath).toBeNull();
      const [saved] = await h.ctx.sql<Array<{ file_path: string; kind: string; youtube_video_id: string }>>`SELECT file_path, kind, youtube_video_id FROM sources WHERE id = ${source.id}`;
      expect(saved).toMatchObject({ kind: "youtube", youtube_video_id: "BaW_jenozKc", file_path: expect.stringMatching(/^media:/) });
      expect(await storage.exists(saved!.file_path)).toBe(true);
      const framePath = `/api/sources/${source.id}/reference-frame?fraction=0.36`;
      const frame = await h.instance.app.request(framePath, { headers: owner.headers });
      expect(frame.status, await frame.clone().text()).toBe(200);
      expect(frame.headers.get("content-type")).toBe("image/jpeg");
      expect((await h.instance.app.request(framePath, { headers: other.headers })).status).toBe(404);
      const preview = await h.instance.app.request(`/api/sources/${source.id}/preview-media`, { headers: { ...owner.headers, range: "bytes=0-63" } });
      expect(preview.status).toBe(206);
      expect((await preview.arrayBuffer()).byteLength).toBe(64);
      const framingPath = `/api/projects/${project.id}/framing-preview`;
      expect((await post(framingPath, { startSec: 5 }, other.headers)).status).toBe(404);
      expect((await post(framingPath, { startSec: -1 })).status).toBe(400);
      expect((await post(framingPath, { startSec: 30 })).status).toBe(400);
      const framingPreview = await post(framingPath, { startSec: 5 });
      expect(framingPreview.status, await framingPreview.clone().text()).toBe(200);
      expect(framingPreview.headers.get("content-type")).toBe("video/mp4");
      expect(framingPreview.headers.get("cache-control")).toBe("private, no-store");
      const framingPathOnDisk = join(root, "configure-preview.mp4");
      await writeFile(framingPathOnDisk, Buffer.from(await framingPreview.arrayBuffer()));
      const probe = await exec("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", framingPathOnDisk]);
      expect(Number(probe.stdout)).toBeCloseTo(15, 0);
      const beforeAnalysis = await h.instance.services.source.getProjectDetails(project.id, owner.userId);
      expect(beforeAnalysis.project.status).toBe("configuring");
      expect(beforeAnalysis.balance.remainingMinutes).toBe(10);
      const details = await h.instance.services.source.getProjectDetails(project.id, owner.userId);
      await h.instance.services.source.updateProjectConfig({ projectId: project.id, userId: owner.userId,
        patch: { ...details.config, durationMode: "custom", durationMinSec: 15, durationMaxSec: 25 } });
      const analyzed = await post(`/api/projects/${project.id}/analyze`, {});
      expect(analyzed.status, await analyzed.clone().text()).toBe(201);
      const { moments } = await analyzed.json() as { moments: Array<{ id: string }> };
      expect(moments.length).toBeGreaterThan(0);
      const rendered = await post(`/api/projects/${project.id}/render`, { momentIds: [moments[0]!.id] });
      expect(rendered.ok, await rendered.clone().text()).toBe(true);
      await h.instance.waitForBackgroundTasks();
      const [clip] = await h.ctx.sql<Array<{ id: string; render_status: string; render_error: string | null }>>`SELECT id, render_status, render_error FROM clips WHERE project_id = ${project.id}`;
      expect(clip, JSON.stringify(clip)).toMatchObject({ render_status: "ready" });
      const endpoint = `/api/clips/${clip!.id}/download`;
      expect((await h.instance.app.request(endpoint, { headers: other.headers })).status).toBe(404);
      const downloaded = await h.instance.app.request(endpoint, { headers: owner.headers });
      expect(downloaded.status).toBe(200);
      expect(downloaded.headers.get("content-type")).toContain("video/mp4");
      const path = join(root, "download.mp4");
      await writeFile(path, Buffer.from(await downloaded.arrayBuffer()));
      const { stdout } = await exec("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", path]);
      const probed = JSON.parse(stdout);
      expect(probed.streams).toContainEqual(expect.objectContaining({ codec_type: "video", width: 720, height: 1280 }));
      expect(probed.streams).toContainEqual(expect.objectContaining({ codec_type: "audio" }));
      expect(Number(probed.format.duration)).toBeGreaterThanOrEqual(15);
      expect((await h.instance.app.request(`/api/sources/${source.id}`, { method: "DELETE", headers: owner.headers })).status).toBe(200);
      expect(await storage.exists(saved!.file_path)).toBe(false);
    } finally { await cleanup(); }
  }, 90_000);

  it("removes acquired media if the source/project transaction fails", async () => {
    const { h, post, storage, cleanup, root } = await setup();
    try {
      await h.ctx.sql`ALTER TABLE projects ADD CONSTRAINT reject_youtube_test CHECK (title <> 'YouTube import fixture')`;
      const response = await post("/api/sources/youtube", { url: "https://youtu.be/BaW_jenozKc" });
      expect(response.status).toBe(500);
      expect(await h.ctx.sql`SELECT id FROM sources`).toHaveLength(0);
      expect(await readdir(join(root, "objects"))).toEqual([]);
      expect(await storage.listOlderThan(new Date("2030-01-01"))).toEqual([]);
    } finally { await cleanup(); }
  }, 30_000);
});
