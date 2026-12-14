import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FileSourceMediaStorage, NodeMediaUploadAdapter } from "../../src/server/adapters/node-source-media.js";
import type { SourceIngestResultDto } from "../../src/shared/types.js";
import { createSyntheticMediaFixture } from "../helpers/native-media-fixture.js";
import { bootstrapPgOwner, createPgAppHarness } from "../helpers/pg-app.js";

describe.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1")("streamed original uploads", () => {
  it("enforces scope and exact size, then creates a normal project without changing multipart", async () => {
    const root = await mkdtemp(join(tmpdir(), "virality-original-route-"));
    const media = join(root, "media");
    const storage = new FileSourceMediaStorage(media);
    const bytes = new Uint8Array(await readFile(await createSyntheticMediaFixture(root)));
    const h = await createPgAppHarness({mediaUpload: new NodeMediaUploadAdapter(storage, {
      maxBytes: bytes.length - 1, maxOriginalBytes: bytes.length + 1
    })});
    const hAuth = {
      "content-type": "application/octet-stream",
      "x-virality-upload-size": String(bytes.length),
      "x-virality-upload-name": encodeURIComponent("Original 真.mp4")
    };
    const endpoint = "/api/sources/upload-original";
    try {
      const owner = await bootstrapPgOwner(h, "original@example.com");
      const other = await bootstrapPgOwner(h, "other-original@example.com");
      const config = await h.instance.app.request("/api/public/config");
      expect(await config.json()).toMatchObject({originalUploadMaxBytes: bytes.length + 1});
      expect((await h.instance.app.request(endpoint, {method: "POST", headers: hAuth, body: bytes})).status).toBe(401);
      const headers = {...hAuth, ...owner.headers};
      expect((await h.instance.app.request(endpoint, {
        method: "POST", headers: {...headers, "x-virality-workspace": other.workspaceId}, body: bytes
      })).status).toBe(404);
      expect((await h.instance.app.request(endpoint, {
        method: "POST", headers: {...headers, "x-virality-upload-size": String(bytes.length + 2)}, body: bytes
      })).status).toBe(413);
      for (const mismatch of [bytes.length - 1, bytes.length + 1]) {
        expect((await h.instance.app.request(endpoint, {
          method: "POST", headers: {...headers, "x-virality-upload-size": String(mismatch)}, body: bytes
        })).status).toBe(422);
      }
      expect(await readdir(media)).toEqual([]);
      expect(await h.ctx.sql`SELECT id FROM sources`).toHaveLength(0);
      const multipart = new FormData();
      multipart.append("file", new Blob([bytes], {type: "video/mp4"}), "original.mp4");
      expect((await h.instance.app.request("/api/sources/upload", {
        method: "POST", headers: owner.headers, body: multipart
      })).status).toBe(422);
      const received = await h.instance.app.request(endpoint, {method: "POST", headers, body: bytes});
      expect(received.status).toBe(201);
      const {source, project} = await received.json() as SourceIngestResultDto;
      expect(source.title).toBe("Original 真");
      expect(project.sourceId).toBe(source.id);
      const [row] = await h.ctx.sql<Array<{file_path: string}>>`SELECT file_path FROM sources WHERE id = ${source.id}`;
      expect(await readFile(storage.pathFor(row!.file_path))).toEqual(Buffer.from(bytes));
      expect((await h.instance.app.request(`/api/sources/${source.id}`, {headers: other.headers})).status).toBe(404);
    } finally {
      h.instance.close();
      await h.ctx.cleanup();
      await rm(root, {recursive: true, force: true});
    }
  });
});
