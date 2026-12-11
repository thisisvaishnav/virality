import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSyntheticMediaFixture } from "../../engine/test/media-fixture.js";
import { FileSourceMediaStorage, NodeMediaUploadAdapter } from "../../src/server/adapters/node-source-media.js";
import { reconcileNodeSourceStorage } from "../../src/server/adapters/node-real-media.js";
import { bootstrapPgOwner, createPgAppHarness } from "../helpers/pg-app.js";

describe.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1")("Real-source lifecycle", () => {
  it("refunds a failed analysis and purges expired media without reviving it on upgrade", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-media-lifecycle-"));
    const storage = new FileSourceMediaStorage(join(dir, "media"));
    const h = await createPgAppHarness({
      mediaUpload: new NodeMediaUploadAdapter(storage),
      transcriptionScoring: { analyze: async () => { throw new Error("Synthetic analysis failure"); } }
    });

    try {
      const owner = await bootstrapPgOwner(h, "media-lifecycle@example.com");
      const headers = { ...owner.headers, "content-type": "application/json" };
      const sourceFile = await readFile(await createSyntheticMediaFixture(dir));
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
      const analysis = await h.instance.app.request(`/api/projects/${project.id}/analyze`, {
        method: "POST", headers, body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
      });
      expect(analysis.status).toBe(500);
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
      h.clock.advanceHours(25);
      await reconcileNodeSourceStorage(h.instance, h.ctx.sql, storage, h.clock.now());
      expect(await storage.exists(before!.file_path)).toBe(false);
      const [after] = await h.ctx.sql<Array<{ file_path: string | null; status: string; failure_code: string }>>`
        SELECT file_path, status, failure_code FROM sources WHERE id = ${source.id}
      `;
      expect(after).toEqual({ file_path: null, status: "expired", failure_code: "MEDIA_PURGED" });
      const cached = await h.ctx.sql`SELECT id FROM cached_transcripts WHERE source_id = ${source.id}`;
      expect(cached).toHaveLength(0);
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
});
