import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { makeNodeMediaAdapters } from "../../src/server/adapters/node-real-media.js";
import { bootstrapPgOwner, createPgAppHarness } from "../helpers/pg-app.js";
import { createYouTubeSectionsFixture } from "../helpers/youtube-sections-fixture.js";

describe.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1")("authenticated section-only YouTube", () => {
  it("persists no full source, scopes frames to the owner and renders a real selected section", async () => {
    const f = await createYouTubeSectionsFixture(); const h = await createPgAppHarness();
    try {
      const speech = { transcribe: async () => [], transcribeExcerpt: async () => [
        { startSec: 2, endSec: 10, text: "The problem was that the original video was too large." },
        { startSec: 10, endSec: 22, text: "Instead, we fetched the selected twenty seconds, which reduced storage by ninety percent." }
      ] };
      let rejectAfterFetch = false; let fetched = false;
      const node = makeNodeMediaAdapters(h.ctx.sql, { clock: h.clock, rootDir: join(f.root, "objects"), renderScratchRoot: join(f.root, "renders"),
        speechToText: speech, youtubeMetadata: f.provider,
        stagedYouTube: { publicSections: true, metadata: f.provider, permission: { isVideoPermitted: async id => { if (rejectAfterFetch && fetched) throw new Error("permission unavailable"); return f.provider.isVideoPermitted(id); } },
          audio: { transcribe: async () => [{ startSec: 0, endSec: 30, cues: await speech.transcribeExcerpt() }] } },
        youtubeSectionFetch: async (input) => { const segment = await f.provider.fetchSection({ ...input, quality: input.desiredResolution ?? 1080, signal: input.signal ?? new AbortController().signal }); fetched = true; return segment; } });
      h.instance.close(); h.instance = createApp({ ...node.overrides, pg: h.ctx.sql, clock: h.clock,
        jwtVerifier: h.jwtVerifier, authAdmin: h.authAdmin, env: { NODE_ENV: "production" } });
      const owner = await bootstrapPgOwner(h, "section-owner@example.com"); const other = await bootstrapPgOwner(h, "section-other@example.com");
      const post = (path: string, body: unknown) => h.instance.app.request(path, { method: "POST", headers: { ...owner.headers, "content-type": "application/json" }, body: JSON.stringify(body) });
      const anonymous = await h.instance.app.request("/api/public/youtube-metadata", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: "https://youtu.be/BaW_jenozKc" }) });
      expect(anonymous.status).toBe(503);
      const imported = await post("/api/sources/youtube", { url: "https://youtu.be/BaW_jenozKc" });
      expect(imported.status, await imported.clone().text()).toBe(201);
      const { source, project } = await imported.json() as { source: { id: string }; project: { id: string } };
      const [saved] = await h.ctx.sql`SELECT file_path FROM sources WHERE id = ${source.id}`;
      expect(saved?.file_path).toBeNull();
      const framePath = `/api/sources/${source.id}/reference-frame?fraction=0.36`;
      expect((await h.instance.app.request(framePath, { headers: other.headers })).status).toBe(404);
      const frame = await h.instance.app.request(framePath, { headers: owner.headers });
      expect(frame.status, await frame.clone().text()).toBe(200);
      const capabilities = await h.instance.app.request(`/api/sources/${source.id}/export-capabilities`, { headers: owner.headers });
      expect(await capabilities.json()).toMatchObject({ supports4k: false });
      expect((await h.instance.app.request(`/api/sources/${source.id}/export-capabilities`, { headers: other.headers })).status).toBe(404);
      const details = await h.instance.services.source.getProjectDetails(project.id, owner.userId);
      await h.instance.services.source.updateProjectConfig({ projectId: project.id, userId: owner.userId, patch: { ...details.config,
        durationMode: "custom", durationMinSec: 15, durationMaxSec: 25 } });
      const analysis = await post(`/api/projects/${project.id}/analyze`, { async: true });
      expect(analysis.status, await analysis.clone().text()).toBe(202);
      await h.instance.waitForBackgroundTasks();
      const analyzed = await h.instance.app.request(`/api/projects/${project.id}/moments`, { headers: owner.headers });
      const { moments } = await analyzed.json() as { moments: Array<{ id: string }> }; expect(moments.length).toBeGreaterThan(0);
      const rendered = await post(`/api/projects/${project.id}/render`, { momentIds: [moments[0]!.id] });
      expect(rendered.ok, await rendered.clone().text()).toBe(true); await h.instance.waitForBackgroundTasks();
      const [clip] = await h.ctx.sql`SELECT id,render_status,render_error FROM clips WHERE project_id = ${project.id}`;
      expect(clip, JSON.stringify(clip)).toMatchObject({ render_status: "ready" });
      const download = await h.instance.app.request(`/api/clips/${clip!.id}/download`, { headers: owner.headers });
      expect(download.status).toBe(200); expect((await download.arrayBuffer()).byteLength).toBeGreaterThan(1000);
      expect((await readdir(f.root)).filter(n => n.startsWith("youtube-section-"))).toEqual([]);
      fetched = false; rejectAfterFetch = true;
      const interruptedFrame = await h.instance.app.request(framePath, { headers: owner.headers });
      expect(interruptedFrame.status).toBe(503);
      expect((await readdir(f.root)).filter(n => n.startsWith("youtube-section-"))).toEqual([]);
    } finally { h.instance.close(); await h.ctx.cleanup(); await rm(f.root, { recursive: true, force: true }); }
  }, 90_000);
});
