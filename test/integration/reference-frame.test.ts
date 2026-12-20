import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/server/app.js";
import { makeNodeMediaAdapters } from "../../src/server/adapters/node-real-media.js";
import { bootstrapPgOwner, createPgAppHarness } from "../helpers/pg-app.js";

const ffmpeg = promisify(execFile);
const referenceUrl = (id: string, fraction = "0.12") =>
  `/api/sources/${id}/reference-frame?fraction=${fraction}`;

describe("authenticated reference frames", () => {
  it("rejects wrong owners, invalid fractions and unsupported sources before returning bytes", async () => {
    const h = await createPgAppHarness();
    try {
      const owner = await bootstrapPgOwner(h, "reference-frame-owner@example.com");
      const other = await bootstrapPgOwner(h, "reference-frame-other@example.com");
      const upload = await h.instance.app.request("/api/sources/upload", {
        method: "POST",
        headers: { ...owner.headers, "content-type": "application/json" },
        body: JSON.stringify({ fileName: "fixture.mp4", mimeType: "video/mp4", sizeBytes: 100, durationHintSec: 12 })
      });
      expect(upload.status).toBe(201);
      const { source } = await upload.json() as { source: { id: string } };
      const url = referenceUrl(source.id);
      expect((await h.instance.app.request(url)).status).toBe(401);
      expect((await h.instance.app.request(url, { headers: other.headers })).status).toBe(404);
      expect((await h.instance.app.request(referenceUrl(source.id, "0.5"), { headers: owner.headers })).status).toBe(400);
      const unavailable = await h.instance.app.request(url, { headers: owner.headers });
      expect(unavailable.status).toBe(422);
      expect(await unavailable.json()).toMatchObject({ error: { code: "REFERENCE_FRAME_UNAVAILABLE" } });
    } finally { h.instance.close(); await h.ctx.cleanup(); }
  });

  it("does not deliver a frame after the source expires while it is being prepared", async () => {
    const sourceFrame = vi.fn();
    const h = await createPgAppHarness({ sourceFrame });
    try {
      const owner = await bootstrapPgOwner(h, "reference-frame-expire@example.com");
      const upload = await h.instance.app.request("/api/sources/upload", {
        method: "POST",
        headers: { ...owner.headers, "content-type": "application/json" },
        body: JSON.stringify({ fileName: "fixture.mp4", mimeType: "video/mp4", sizeBytes: 100, durationHintSec: 12 })
      });
      expect(upload.status).toBe(201);
      const { source } = await upload.json() as { source: { id: string } };
      sourceFrame.mockImplementationOnce(async () => {
        await h.ctx.sql`UPDATE sources SET retention_expires_at = ${h.clock.now().toISOString()} WHERE id = ${source.id}`;
        return { ok: true, bytes: new Uint8Array([255, 216, 255, 217]), timestampSec: 1.5 };
      });
      const response = await h.instance.app.request(referenceUrl(source.id), { headers: owner.headers });
      expect(sourceFrame).toHaveBeenCalledOnce();
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.headers.get("content-type")).not.toBe("image/jpeg");
    } finally { h.instance.close(); await h.ctx.cleanup(); }
  });

  it("rejects invalid successful responses from the native adapter", async () => {
    const sourceFrame = vi.fn();
    const h = await createPgAppHarness({ sourceFrame });
    try {
      const owner = await bootstrapPgOwner(h, "reference-frame-invalid-output@example.com");
      const upload = await h.instance.app.request("/api/sources/upload", {
        method: "POST", headers: { ...owner.headers, "content-type": "application/json" },
        body: JSON.stringify({ fileName: "fixture.mp4", mimeType: "video/mp4", sizeBytes: 100, durationHintSec: 12 })
      });
      expect(upload.status).toBe(201);
      const { source } = await upload.json() as { source: { id: string } };
      const jpeg = new Uint8Array([255, 216, 255, 217]);
      const invalid = [
        { bytes: new Uint8Array(), timestampSec: 1.5 },
        { bytes: jpeg, timestampSec: Number.NaN },
        { bytes: jpeg, timestampSec: 12 },
        { bytes: jpeg, timestampSec: -1 },
        { bytes: new Uint8Array([22, 4, 0, 1]), timestampSec: 1.5 },
        { bytes: new Uint8Array(256 * 1024 + 1), timestampSec: 1.5 }
      ];
      for (const result of invalid) {
        sourceFrame.mockResolvedValueOnce({ ok: true, ...result });
        const response = await h.instance.app.request(referenceUrl(source.id), { headers: owner.headers });
        expect(response.status).toBe(503);
        expect(response.headers.get("content-type")).not.toBe("image/jpeg");
      }
    } finally { h.instance.close(); await h.ctx.cleanup(); }
  });

  it.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1").each([
    { label: "non-square pixels", size: "120x360", sar: 2, rotated: false, dimensions: "240,360", duration: 12 },
    { label: "90-degree rotation", size: "320x180", sar: 1, rotated: true, dimensions: "180,320", duration: 12 },
    { label: "rounded short-video duration", size: null, sar: 1, rotated: false, dimensions: "270,480", duration: 4.208333 }
  ])("returns actual upright stills for $label", async ({ size, sar, rotated, dimensions, duration }) => {
    const root = await mkdtemp(join(tmpdir(), "virality-reference-frame-test-"));
    const scratchRoot = join(root, "scratch");
    const h = await createPgAppHarness();
    const node = makeNodeMediaAdapters(h.ctx.sql, { rootDir: join(root, "media"), renderScratchRoot: scratchRoot, clock: h.clock });
    const nativeApp = createApp({
      ...node.overrides, pg: h.ctx.sql, clock: h.clock, jwtVerifier: h.jwtVerifier, authAdmin: h.authAdmin
    });
    try {
      const owner = await bootstrapPgOwner(h, "native-reference-frame@example.com");
      const fixturePath = size ? join(root, "portrait.mp4") : "src/client/assets/look-preview/podcast-studio.mp4";
      if (size) await ffmpeg("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=red:s=${size}:r=10:d=6`,
        "-f", "lavfi", "-i", `color=blue:s=${size}:r=10:d=6`, "-filter_complex",
        `[0:v][1:v]concat=n=2:v=1:a=0,setsar=${sar}[v]`, "-map", "[v]", "-c:v", "libx264", fixturePath]);
      const uploadedPath = rotated ? join(root, "rotated.mp4") : fixturePath;
      if (rotated) {
        await ffmpeg("ffmpeg", ["-v", "error", "-display_rotation", "90", "-i", fixturePath, "-c", "copy", uploadedPath]);
        const { stdout: rotation } = await ffmpeg("ffprobe", ["-v", "error", "-show_entries", "stream_side_data=rotation", "-of", "csv=p=0", uploadedPath]);
        expect(rotation.trim()).toBe("90");
      }
      const form = new FormData();
      form.set("file", new File([new Uint8Array(await readFile(uploadedPath))], "portrait.mp4", { type: "video/mp4" }));
      const upload = await nativeApp.app.request("/api/sources/upload", { method: "POST", headers: owner.headers, body: form });
      expect(upload.status).toBe(201);
      const { source } = await upload.json() as { source: { id: string; durationSec: number } };
      expect(source.durationSec).toBe(Math.ceil(duration));

      for (const [fraction, color] of [["0.12", "red"], ["0.84", "blue"]] as const) {
        const response = await nativeApp.app.request(referenceUrl(source.id, fraction), { headers: owner.headers });
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/jpeg");
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        const requested = Number(fraction) * duration;
        const timestamp = Number(response.headers.get("x-virality-frame-time"));
        expect(timestamp).toBeGreaterThanOrEqual(requested - 0.01);
        expect(timestamp).toBeLessThan(requested + 0.12);
        const jpeg = new Uint8Array(await response.arrayBuffer());
        expect(jpeg.length).toBeLessThan(256 * 1024);
        const stillPath = join(root, `${color}.jpg`);
        await writeFile(stillPath, jpeg);
        const { stdout: measuredDimensions } = await ffmpeg("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", stillPath]);
        expect(measuredDimensions.trim()).toBe(dimensions);
        if (size) {
          const { stdout: pixel } = await ffmpeg("ffmpeg", ["-v", "error", "-i", stillPath, "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { encoding: "buffer" });
          expect(pixel[color === "red" ? 0 : 2]).toBeGreaterThan(225);
          expect(pixel[color === "red" ? 2 : 0]).toBeLessThan(25);
        }
      }
      expect(await readdir(scratchRoot)).toEqual([]);
    } finally { nativeApp.close(); h.instance.close(); await h.ctx.cleanup(); await rm(root, { recursive: true, force: true }); }
  }, 30_000);
  it.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1")("uses only a bounded low-resolution window from an authorized publisher", async () => {
    const root = await mkdtemp(join(tmpdir(), "virality-linked-reference-test-"));
    const scratchRoot = join(root, "scratch");
    const h = await createPgAppHarness();
    const ranges: Array<string | undefined> = [];
    const prefixBytes = 4 * 1024 ** 2;
    let media: Buffer;
    const server = createServer((request, response) => {
      const range = request.headers.range;
      ranges.push(range);
      const lastByte = prefixBytes + media.length - 1;
      if (range !== `bytes=${prefixBytes}-${lastByte}`) {
        response.writeHead(416).end();
        return;
      }
      response.writeHead(206, {
        "Content-Range": `bytes ${prefixBytes}-${lastByte}/${lastByte + 1}`,
        "Content-Length": media.length
      }).end(media);
    });
    let nativeApp: ReturnType<typeof createApp> | undefined;
    try {
      const fixture = join(root, "low-resolution.mkv");
      await ffmpeg("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=green:s=640x360:r=10:d=8",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "8",
        "-c:v", "libx264", "-threads:v", "1", "-c:a", "aac", fixture]);
      media = await readFile(fixture);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected loopback address");
      const origin = `http://127.0.0.1:${address.port}`;
      const videoId = "fixture0001";
      let permitted = true;
      const resolveFormats = vi.fn(async () => ({
        videoId,
        formats: [{ kind: "combined" as const, id: "preview", width: 640, height: 360, windows: [{
          startSec: 428, endSec: 436, range: {
            url: origin + "/preview", offset: prefixBytes, length: media.length,
            objectLength: prefixBytes + media.length, inputFormat: "matroska" as const
          }
        }] }]
      }));
      const node = makeNodeMediaAdapters(h.ctx.sql, {
        rootDir: join(root, "media"), renderScratchRoot: scratchRoot, clock: h.clock,
        allowYouTubeSegmentOrigin: url => url.origin === origin,
        youtubeMomentProvider: { resolveFormats },
        stagedYouTube: {
          metadata: { inspectUrl: async () => ({
            ok: true, videoId, title: "Bounded publisher reference", thumbnailUrl: "https://example.test/poster.jpg",
            durationSec: 1200
          }) },
          permission: { isVideoPermitted: async id => id === videoId && permitted }
        }
      });
      nativeApp = createApp({
        ...node.overrides, pg: h.ctx.sql, clock: h.clock, jwtVerifier: h.jwtVerifier, authAdmin: h.authAdmin,
        env: { NODE_ENV: "test" }
      });
      const owner = await bootstrapPgOwner(h, "publisher-reference-frame@example.com");
      const response = await nativeApp.app.request("/api/sources/youtube", {
        method: "POST", headers: { ...owner.headers, "content-type": "application/json" },
        body: JSON.stringify({ url: `https://www.youtube.com/watch?v=${videoId}` })
      });
      expect(response.status).toBe(201);
      const { source } = await response.json() as { source: { id: string } };
      const endpoint = referenceUrl(source.id, "0.36");
      const still = await nativeApp.app.request(endpoint, { headers: owner.headers });
      expect(still.status).toBe(200);
      expect(still.headers.get("content-type")).toBe("image/jpeg");
      expect(Number(still.headers.get("x-virality-frame-time"))).toBeCloseTo(432, 0);
      expect(resolveFormats).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        videoId, startSec: 429, endSec: 436, desiredResolution: 480
      }));
      expect(ranges).toEqual([`bytes=${prefixBytes}-${prefixBytes + media.length - 1}`]);
      expect(await readdir(scratchRoot)).toEqual([]);

      permitted = false;
      expect((await nativeApp.app.request(endpoint, { headers: owner.headers })).status).toBe(422);
      expect(resolveFormats).toHaveBeenCalledOnce();
      expect(ranges).toHaveLength(1);
    } finally {
      nativeApp?.close();
      h.instance.close();
      if (server.listening) await new Promise<void>(resolve => { server.close(() => resolve()); });
      await h.ctx.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

});
