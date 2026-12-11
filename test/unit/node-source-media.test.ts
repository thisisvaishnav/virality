import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FileSourceMediaStorage,
  NodeMediaUploadAdapter,
  NodeYouTubeMetadataAdapter
} from "../../src/server/adapters/node-source-media.js";

const VIDEO_ID = "dQw4w9WgXcQ";

describe("Node source media adapters", () => {
  it("never fetches unapproved captions or follows a caption URL to another origin", async () => {
    const id = "dQw4w9WgXcQ";
    const seen: string[] = [];
    const adapter = new NodeYouTubeMetadataAdapter({
      enableCaptionLookup: true,
      youtubeDownloadPermission: true,
      permittedVideoIds: new Set([id]),
      captionFetcher: async (target, options) => {
        const url = new URL(String(target));
        seen.push(url.origin + url.pathname);
        expect(options?.redirect).toBe("error");
        if (url.pathname === "/oembed") return Response.json({ title: "Fixture" });
        return new Response(`ytInitialPlayerResponse = ${JSON.stringify({
          videoDetails: { title: "Fixture", lengthSeconds: "10" },
          captions: { playerCaptionsTracklistRenderer: { captionTracks: [
            { languageCode: "en", baseUrl: `https://unsafe.invalid/api/timedtext?v=${id}` }
          ] } }
        })};`);
      }
    });
    expect(await adapter.captions("aaaaaaaaaaa", "en")).toEqual([]);
    expect(seen).toEqual([]);
    expect(await adapter.captions(id, "en")).toEqual([]);
    expect(seen).toEqual(["https://www.youtube.com/oembed", "https://www.youtube.com/watch"]);
  });


  let root: string;
  let storage: FileSourceMediaStorage;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "virality-source-test-"));
    storage = new FileSourceMediaStorage(join(root, "private"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("persists original bytes under a private opaque key and safely enumerates only aged media", async () => {
    const file = new Blob([new Uint8Array([0, 1, 2, 255])]);
    const key = await storage.save(file, 4);
    const path = storage.pathFor(key);
    expect(key).toMatch(/^media:[a-f0-9-]{36}$/);
    expect(await readFile(path)).toEqual(Buffer.from([0, 1, 2, 255]));
    expect(await storage.exists(key)).toBe(true);
    expect(() => storage.pathFor("media:../outside")).toThrow();
    expect(await storage.exists("media:../outside")).toBe(false);

    const old = new Date("2025-01-01T00:00:00Z");
    const cutoff = new Date("2026-01-01T00:00:00Z");
    await utimes(path, old, old);
    await writeFile(join(root, "private", "unrelated"), "keep");
    const symlinkKey = "media:cf53eb15-de22-44db-a278-043adcaa4d55";
    await symlink(path, storage.pathFor(symlinkKey));
    expect(await storage.exists(symlinkKey)).toBe(false);
    expect(await storage.listOlderThan(cutoff)).toEqual([key]);

    await storage.remove(key);
    await storage.remove(key);
    expect(await storage.exists(key)).toBe(false);
    await expect(storage.save(file, 3)).rejects.toThrow();
  });

  it("rejects length-only requests, oversized blobs, and non-video bytes before storing them", async () => {
    const adapter = new NodeMediaUploadAdapter(storage, { maxBytes: 8 });
    const file = new Blob(["not mp4"]);
    const metadata = { fileName: "fake.mp4", mimeType: "video/mp4", sizeBytes: file.size };
    await expect(adapter.inspectUpload(metadata)).resolves.toMatchObject({ ok: false, code: "invalid_file" });
    await expect(adapter.inspectUpload({ ...metadata, file })).resolves.toMatchObject({
      ok: false, code: "unsupported_format"
    });
    const tooLarge = new Blob(["large file"]);
    await expect(adapter.inspectUpload({ ...metadata, file: tooLarge, sizeBytes: tooLarge.size }))
      .resolves.toMatchObject({ ok: false, code: "invalid_file" });
    await expect(readdir(join(root, "private"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  const hasMediaBinaries = ["ffmpeg", "ffprobe"].every(
    (name) => spawnSync(name, ["-version"], { stdio: "ignore", timeout: 3_000 }).status === 0
  );
  it.skipIf(!hasMediaBinaries && process.env.VIRALITY_REAL_MEDIA_TESTS !== "1")("probes real MP4 bytes, ignores hints and paths, and removes failed probes", async () => {
    const fixture = join(root, "sample.mp4");
    const generated = spawnSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "color=blue:s=32x32:d=1.3:r=10",
      "-an", "-c:v", "mpeg4", fixture
    ], { timeout: 8_000 });
    expect(generated.status, generated.stderr.toString()).toBe(0);
    const original = new Uint8Array(await readFile(fixture));
    const real = new Blob([original]);
    const adapter = new NodeMediaUploadAdapter(storage);
    const result = await adapter.inspectUpload({
      file: real, fileName: "../../owned.mp4", mimeType: "video/mp4",
      sizeBytes: real.size, durationHintSec: 15_000
    });
    expect(result).toMatchObject({ ok: true, title: "owned", durationSec: 2, filePath: expect.stringMatching(/^media:/) });
    if (!result.ok) throw new Error(result.reason);
    expect(await readFile(storage.pathFor(result.filePath))).toEqual(Buffer.from(original));
    expect(await storage.inputFormatFor(result.filePath)).toBe("mov");
    expect(await storage.inputFormatFor("media:../outside")).toBeNull();

    const invalid = new Blob([real.slice(0, 24)]);
    await expect(adapter.inspectUpload({
      file: invalid, fileName: "truncated.mp4", mimeType: "video/mp4", sizeBytes: invalid.size
    })).resolves.toMatchObject({ ok: false, code: "invalid_file" });
    expect(await readdir(join(root, "private"))).toHaveLength(1);
    await adapter.remove(result.filePath);
    expect(await adapter.exists(result.filePath)).toBe(false);
  });

  it("fetches only official YouTube metadata for a canonical valid ID and reports upstream failures honestly", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ items: [{
        id: VIDEO_ID, snippet: { title: "Original" }, contentDetails: { duration: "PT1H2M3S" }
      }] }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    const adapter = new NodeYouTubeMetadataAdapter({ apiKey: "test", fetcher });
    await expect(adapter.inspectUrl("https://www.youtube.com.evil.test/watch?v=" + VIDEO_ID))
      .resolves.toMatchObject({ ok: false, code: "invalid_url" });
    await expect(adapter.inspectUrl("http://www.youtube.com/watch?v=" + VIDEO_ID))
      .resolves.toMatchObject({ ok: false, code: "invalid_url" });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(adapter.inspectUrl("https://youtu.be/" + VIDEO_ID))
      .resolves.toMatchObject({ ok: true, videoId: VIDEO_ID, title: "Original", durationSec: 3723 });
    const url = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(url.origin + url.pathname).toBe("https://youtube.googleapis.com/youtube/v3/videos");
    expect(url.searchParams.get("id")).toBe(VIDEO_ID);
    expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe("error");
    await expect(adapter.inspectUrl(VIDEO_ID)).resolves.toMatchObject({ ok: false, code: "metadata_unavailable" });
  });

  it("requires both download settings and a valid ID before permitting an injected authorized acquisition", async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "video/mp4" });
    const dispose = vi.fn(async () => {});
    const downloader = vi.fn(async () => ({ blob, dispose }));
    const inspectUpload = vi.fn(async () => ({ ok: true as const, title: "Owned", durationSec: 1, filePath: "media:fixture" }));
    const mediaUpload = { maxBytes: 4, inspectUpload };
    const enableOnly = new NodeYouTubeMetadataAdapter({ enableYtdlp: true, mediaUpload, downloader });
    const permitOnly = new NodeYouTubeMetadataAdapter({ youtubeDownloadPermission: true, mediaUpload, downloader });
    await expect(enableOnly.acquire(VIDEO_ID)).resolves.toMatchObject({ ok: false });
    await expect(permitOnly.acquire(VIDEO_ID)).resolves.toMatchObject({ ok: false });
    const withoutAllowlist = new NodeYouTubeMetadataAdapter({
      enableYtdlp: true, youtubeDownloadPermission: true, mediaUpload, downloader
    });
    await expect(withoutAllowlist.acquire(VIDEO_ID)).resolves.toMatchObject({ ok: false });
    const enabled = new NodeYouTubeMetadataAdapter({
      enableYtdlp: true, youtubeDownloadPermission: true, permittedVideoIds: new Set([VIDEO_ID]),
      mediaUpload, downloader
    });
    await expect(enabled.acquire("aaaaaaaaaaa")).resolves.toMatchObject({ ok: false });
    await expect(enabled.acquire("https://youtu.be/" + VIDEO_ID)).resolves.toMatchObject({ ok: false });
    expect(downloader).not.toHaveBeenCalled();
    await expect(enabled.acquire(VIDEO_ID)).resolves.toMatchObject({ ok: true, filePath: "media:fixture" });
    expect(downloader).toHaveBeenCalledWith(VIDEO_ID, expect.objectContaining({ maxBytes: 4 }));
    expect(inspectUpload).toHaveBeenCalledWith(expect.objectContaining({ file: blob, sizeBytes: 3 }));
    expect(dispose).toHaveBeenCalledOnce();
  });
});
