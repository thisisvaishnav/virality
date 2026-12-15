import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createSyntheticMediaFixture } from "../helpers/native-media-fixture.js";
import {
  FileSourceMediaStorage,
  NodeMediaUploadAdapter
} from "../../src/server/adapters/node-source-media.js";
import { makeNodeMediaAdapters } from "../../src/server/adapters/node-real-media.js";
import { makeAuthorizedYouTubeSourceLookup, makeNodeSourceResolver } from "../../src/server/adapters/node-source-resolver.js";
import type { YouTubeMetadataPort } from "../../src/server/adapters/ports.js";
import { createApp } from "../../src/server/app.js";
import { bootstrapPgOwner, createPgAppHarness } from "../helpers/pg-app.js";

describe.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1")("Real media ingestion", () => {
  it("stores actual upload bytes, scopes access, rejects bad media and purges after deletion", async () => {
    const root = await mkdtemp(join(tmpdir(), "virality-source-test-"));
    const storage = new FileSourceMediaStorage(join(root, "objects"));
    const upload = new NodeMediaUploadAdapter(storage);
    const h = await createPgAppHarness({ mediaUpload: upload, youtubeGenerationAvailable: false });
    try {
      const owner = await bootstrapPgOwner(h, "real-media-owner@example.com");
      const other = await bootstrapPgOwner(h, "real-media-other@example.com");
      const bytes = await readFile(await createSyntheticMediaFixture(root));
      const makeForm = (data: Uint8Array) => {
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(data)], { type: "video/mp4" }), "sample.mp4");
        form.append("durationHintSec", "999");
        return form;
      };
      const denied = await h.instance.app.request("/api/sources/upload", { method: "POST", body: makeForm(bytes) });
      expect(denied.status).toBe(401);
      const corrupt = await h.instance.app.request("/api/sources/upload", {
        method: "POST", headers: owner.headers, body: makeForm(new Uint8Array([1, 2, 3]))
      });
      expect(corrupt.status).toBe(422);

      const metadataOnly = await h.instance.app.request("/api/sources/upload", {
        method: "POST", headers: { ...owner.headers, "content-type": "application/json" },
        body: JSON.stringify({ fileName: "fake.mp4", mimeType: "video/mp4", sizeBytes: 99, durationHintSec: 10 })
      });
      expect(metadataOnly.status).toBe(422);

      const stored = await h.instance.app.request("/api/sources/upload", {
        method: "POST", headers: owner.headers, body: makeForm(bytes)
      });
      expect(stored.status).toBe(201);
      const output = await stored.json() as { source: { id: string; durationSec: number; filePath: string | null } };
      expect(output.source.durationSec).toBe(10);
      expect(output.source.filePath).toBeNull();
      const endpoint = `/api/sources/${output.source.id}`;
      const [ref] = await h.ctx.sql<Array<{ file_path: string }>>`
        SELECT file_path FROM sources WHERE id = ${output.source.id}`;
      expect(ref?.file_path).toMatch(/^media:/);
      expect(await readFile(storage.pathFor(ref!.file_path))).toEqual(bytes);
      const local = makeNodeSourceResolver(h.ctx.sql, storage, () => h.clock.now());
      await expect(local({ sourceId: output.source.id, accountId: owner.userId, workspaceId: owner.workspaceId }))
        .resolves.toMatchObject({ path: storage.pathFor(ref!.file_path), durationSec: 10 });
      await expect(local({ sourceId: output.source.id, accountId: other.userId, workspaceId: other.workspaceId }))
        .rejects.toThrow("no longer available");
      await h.ctx.sql`UPDATE sources SET kind = 'youtube', youtube_video_id = 'dQw4w9WgXcQ' WHERE id = ${output.source.id}`;
      const access = { sourceId: output.source.id, accountId: owner.userId, workspaceId: owner.workspaceId };
      await expect(local(access)).rejects.toThrow("no longer available");
      const authorizedLocal = makeNodeSourceResolver(h.ctx.sql, storage, () => h.clock.now(), {
        isVideoPermitted: async videoId => videoId === "dQw4w9WgXcQ"
      });
      await expect(authorizedLocal(access)).resolves.toMatchObject({ path: storage.pathFor(ref!.file_path) });
      await h.ctx.sql`UPDATE sources SET kind = 'upload', youtube_video_id = NULL WHERE id = ${output.source.id}`;
      const forbidden = await h.instance.app.request(endpoint, { headers: other.headers });
      expect(forbidden.status).toBe(404);
      const deleted = await h.instance.app.request(endpoint, { method: "DELETE", headers: owner.headers });
      expect(deleted.status).toBe(200);
      await expect(readFile(storage.pathFor(ref!.file_path))).rejects.toMatchObject({ code: "ENOENT" });

      const unavailable = await h.instance.app.request("/api/sources/youtube", {
        method: "POST", headers: { ...owner.headers, "content-type": "application/json" },
        body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
      });
      expect(unavailable.status).toBe(503);
      expect(await unavailable.json()).toMatchObject({ error: { code: "YOUTUBE_CLIPPING_UNAVAILABLE", details: { manualUploadFallback: true } } });
    } finally {
      h.instance.close();
      await h.ctx.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1")("authorized metadata-only YouTube projects", () => {
  const id = "dQw4w9WgXcQ";
  const link = (videoId = id) => `https://www.youtube.com/watch?v=${videoId}`;
  const metadata = { ok: true as const, videoId: id, title: "Authorized talking video",
    thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, durationSec: 1820 };

  async function setup() {
    const isVideoPermitted = vi.fn(async (videoId: string) => videoId === id);
    const adapter = {
      inspectUrl: vi.fn<YouTubeMetadataPort["inspectUrl"]>(async () => metadata),
      acquire: vi.fn(async () => { throw new Error("Must not download media"); })
    };
    const h = await createPgAppHarness({ youtubeGenerationAvailable: false,
      stagedYouTube: { metadata: adapter, permission: { isVideoPermitted } } });
    const owner = await bootstrapPgOwner(h, "youtube-stage-owner@example.com");
    const other = await bootstrapPgOwner(h, "youtube-stage-other@example.com");
    const ingest = (url = link(), workspaceId = owner.workspaceId) => h.instance.app.request("/api/sources/youtube", {
      method: "POST", headers: { ...owner.headers, "content-type": "application/json" },
      body: JSON.stringify({ url, workspaceId })
    });
    const cleanup = async () => { h.instance.close(); await h.ctx.cleanup(); };
    return { h, owner, other, ingest, cleanup, adapter, isVideoPermitted };
  }

  it("authorized_link_creates_project_without_media", async () => {
    const { h, owner, ingest, cleanup, adapter, isVideoPermitted } = await setup();
    try {
      const response = await ingest();
      expect(response.status).toBe(201);
      const result = await response.json() as { source: { id: string }; project: { id: string } };
      expect(result).toMatchObject({ source: { kind: "youtube", youtubeVideoId: id, filePath: null,
        durationSec: 1820, thumbnailUrl: metadata.thumbnailUrl, title: metadata.title }, project: { status: "configuring" } });
      const [row] = await h.ctx.sql`
        SELECT s.kind, s.youtube_video_id, s.file_path, p.source_id FROM sources s
        JOIN projects p ON p.source_id = s.id WHERE p.id = ${result.project.id}`;
      expect(row).toMatchObject({ kind: "youtube", youtube_video_id: id, file_path: null, source_id: result.source.id });
      const resolver = makeAuthorizedYouTubeSourceLookup(h.ctx.sql, { isVideoPermitted }, () => h.clock.now());
      await expect(resolver({ sourceId: result.source.id, workspaceId: owner.workspaceId, accountId: owner.userId }))
        .resolves.toEqual({ kind: "youtube", videoId: id, durationSec: 1820 });
      const analysis = await h.instance.app.request(`/api/projects/${result.project.id}/analyze`, {
        method: "POST", headers: { ...owner.headers, "content-type": "application/json" },
        body: JSON.stringify({ async: true })
      });
      expect(analysis.status).toBe(422);
      expect(await analysis.json()).toMatchObject({ error: { code: "SOURCE_MEDIA_UNAVAILABLE", details: {
        fallbackAction: "manual_upload"
      } } });
      expect(await h.ctx.sql`SELECT id FROM analysis_jobs`).toHaveLength(0);
      const availability = await h.instance.app.request("/api/public/config");
      expect(await availability.json()).toMatchObject({ youtubeGenerationAvailable: false });
      const gateway = await h.instance.app.request("/api/public/youtube-metadata", { method: "POST" });
      expect(gateway.status).toBe(503);
      expect(adapter.inspectUrl).toHaveBeenCalledTimes(1);
      expect(adapter.acquire).not.toHaveBeenCalled();
    } finally { await cleanup(); }
  });

  it("rejects denied, malformed, wrong-workspace and invalid-duration imports without downloading", async () => {
    const { h, other, ingest, cleanup, adapter, isVideoPermitted } = await setup();
    try {
      const denied = await ingest(link("denied00001"));
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ error: { details: { fallbackAction: "manual_upload" } } });
      expect((await ingest("http://www.youtube.com/watch?v=" + id)).status).toBe(400);
      expect((await ingest(link(), other.workspaceId)).status).toBe(404);
      expect(adapter.inspectUrl).not.toHaveBeenCalled();
      expect(isVideoPermitted).toHaveBeenCalledTimes(1);
      adapter.inspectUrl.mockResolvedValueOnce({ ...metadata, durationSec: 0 });
      expect((await ingest()).status).toBe(422);
      adapter.inspectUrl.mockResolvedValueOnce({ ...metadata, videoId: "denied00001" });
      expect((await ingest()).status).toBe(422);
      expect(await h.ctx.sql`SELECT id FROM sources`).toHaveLength(0);
      expect(await h.ctx.sql`SELECT id FROM projects`).toHaveLength(0);
      adapter.inspectUrl.mockResolvedValueOnce({ ok: false, code: "private", reason: "Private fixture." });
      const unavailable = await ingest();
      expect(unavailable.status).toBe(422);
      expect(await unavailable.json()).toMatchObject({ error: { code: "PRIVATE_VIDEO", details: {
        fallbackAction: "manual_upload"
      } } });
      expect(await h.ctx.sql`SELECT status, file_path FROM sources`).toEqual([{ status: "error", file_path: null }]);
      expect(await h.ctx.sql`SELECT id FROM projects`).toHaveLength(0);
      expect(adapter.acquire).not.toHaveBeenCalled();
    } finally { await cleanup(); }
  });

  it("checks ownership, deletion, expiry and revoked permission before returning a remote descriptor", async () => {
    const { h, owner, other, ingest, cleanup, adapter, isVideoPermitted } = await setup();
    try {
      const response = await ingest();
      expect(response.status).toBe(201);
      const { source } = await response.json() as { source: { id: string } };
      const resolve = makeAuthorizedYouTubeSourceLookup(h.ctx.sql, { isVideoPermitted }, () => h.clock.now());
      const access = { sourceId: source.id, workspaceId: owner.workspaceId, accountId: owner.userId };
      isVideoPermitted.mockClear();
      await expect(resolve({ ...access, workspaceId: other.workspaceId })).resolves.toBeNull();
      await expect(resolve({ ...access, accountId: other.userId })).resolves.toBeNull();
      await h.ctx.sql`UPDATE sources SET deleted_at = now() WHERE id = ${source.id}`;
      await expect(resolve(access)).resolves.toBeNull();
      await h.ctx.sql`UPDATE sources SET deleted_at = NULL, retention_expires_at = ${h.clock.now().toISOString()} WHERE id = ${source.id}`;
      await expect(resolve(access)).resolves.toBeNull();
      expect(isVideoPermitted).not.toHaveBeenCalled();
      await h.ctx.sql`UPDATE sources SET retention_expires_at = NULL WHERE id = ${source.id}`;
      isVideoPermitted.mockResolvedValueOnce(false);
      await expect(resolve(access)).resolves.toBeNull();
      expect(adapter.inspectUrl).toHaveBeenCalledTimes(1);
      expect(adapter.acquire).not.toHaveBeenCalled();
    } finally { await cleanup(); }
  });

  it("binds staged moment formats to an approved, active database source before media acquisition", async () => {
    const { h, owner, other, ingest, cleanup, adapter, isVideoPermitted } = await setup();
    try {
      const imported = await ingest();
      expect(imported.status).toBe(201);
      const { source } = await imported.json() as { source: { id: string } };
      const resolveFormats = vi.fn(async () => null);
      const node = makeNodeMediaAdapters(h.ctx.sql, {
        rootDir: "/unused-staged-moment-test", clock: h.clock,
        stagedYouTube: { metadata: adapter, permission: { isVideoPermitted } },
        youtubeMomentProvider: { resolveFormats },
        allowYouTubeSegmentOrigin: () => false
      });
      expect(node.overrides.youtubeGenerationAvailable).toBe(false);
      const request = {
        sourceId: source.id, videoId: id, accountId: owner.userId, workspaceId: owner.workspaceId,
        startSec: 1090, endSec: 1120
      };
      const fetch = node.youtubeMoments!;
      await expect(fetch({ ...request, workspaceId: other.workspaceId })).rejects.toMatchObject({ code: "source_unavailable" });
      isVideoPermitted.mockResolvedValueOnce(false);
      await expect(fetch(request)).rejects.toMatchObject({ code: "source_unavailable" });
      expect(resolveFormats).not.toHaveBeenCalled();
      await expect(fetch(request)).rejects.toMatchObject({ code: "formats_unavailable" });
      expect(resolveFormats).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ videoId: id, startSec: 1087, endSec: 1123 }));
      expect(adapter.acquire).not.toHaveBeenCalled();
    } finally { await cleanup(); }
  });

  it("does not activate the internal import in production", async () => {
    const inspectUrl = vi.fn(async () => metadata);
    const isVideoPermitted = vi.fn(async () => true);
    const app = createApp({ env: { NODE_ENV: "production" }, mediaGenerationAvailable: true,
      youtubeGenerationAvailable: false, stagedYouTube: { metadata: { inspectUrl }, permission: { isVideoPermitted } } });
    try {
      const response = await app.app.request("/api/sources/youtube", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: link() })
      });
      expect(response.status).toBe(503);
      expect(inspectUrl).not.toHaveBeenCalled();
      expect(isVideoPermitted).not.toHaveBeenCalled();
    } finally { app.close(); }
  });

  it("rolls back the source if project creation fails", async () => {
    const { h, ingest, cleanup, adapter } = await setup();
    try {
      await h.ctx.sql`ALTER TABLE projects ADD CONSTRAINT test_reject_project CHECK (title <> 'Authorized talking video')`;
      expect((await ingest()).status).toBe(500);
      expect(adapter.inspectUrl).toHaveBeenCalledTimes(1);
      expect(await h.ctx.sql`SELECT id FROM sources`).toHaveLength(0);
      expect(await h.ctx.sql`SELECT id FROM projects`).toHaveLength(0);
      expect(adapter.acquire).not.toHaveBeenCalled();
    } finally { await cleanup(); }
  });
});
