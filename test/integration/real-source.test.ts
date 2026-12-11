import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSyntheticMediaFixture } from "../../engine/test/media-fixture.js";
import {
  FileSourceMediaStorage,
  NodeMediaUploadAdapter,
  NodeYouTubeMetadataAdapter
} from "../../src/server/adapters/node-source-media.js";
import { bootstrapPgOwner, createPgAppHarness } from "../helpers/pg-app.js";

describe.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1")("Real media ingestion", () => {
  it("stores actual upload bytes, scopes access, rejects bad media and purges after deletion", async () => {
    const root = await mkdtemp(join(tmpdir(), "virality-source-test-"));
    const storage = new FileSourceMediaStorage(join(root, "objects"));
    const upload = new NodeMediaUploadAdapter(storage);
    const h = await createPgAppHarness({ mediaUpload: upload, youtubeMetadata: new NodeYouTubeMetadataAdapter({}) });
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
      const forbidden = await h.instance.app.request(endpoint, { headers: other.headers });
      expect(forbidden.status).toBe(404);
      const deleted = await h.instance.app.request(endpoint, { method: "DELETE", headers: owner.headers });
      expect(deleted.status).toBe(200);
      await expect(readFile(storage.pathFor(ref!.file_path))).rejects.toMatchObject({ code: "ENOENT" });

      const unavailable = await h.instance.app.request("/api/sources/youtube", {
        method: "POST", headers: { ...owner.headers, "content-type": "application/json" },
        body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
      });
      expect(unavailable.status).toBe(422);
      expect(await unavailable.json()).toMatchObject({ error: { details: { fallbackAction: "manual_upload" } } });
    } finally {
      h.instance.close();
      await h.ctx.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });
});
