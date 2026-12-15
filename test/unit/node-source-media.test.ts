import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileSourceMediaStorage, NodeMediaUploadAdapter, nativeOriginalUploadBytes, selectYouTubeMomentTracks } from "../../src/server/adapters/node-source-media.js";

describe("Node source media adapters", () => {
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

  it("keeps the original route opt-in and validates its configuration", () => {
    expect(nativeOriginalUploadBytes(undefined)).toBeUndefined();
    expect(nativeOriginalUploadBytes("6442450944")).toBe(6442450944);
    for (const value of ["0", "-1", "Infinity", "1.2", "17179869185"]) {
      expect(() => nativeOriginalUploadBytes(value)).toThrow("VIRALITY_ORIGINAL_UPLOAD_MAX_BYTES");
    }
  });

  it("rejects concurrent originals and removes the partial file on abort", async () => {
    const adapter = new NodeMediaUploadAdapter(storage, {maxOriginalBytes: 65536});
    const aborter = new AbortController();
    let cancelled = false;
    let started!: () => void;
    const reading = new Promise<void>((resolve) => { started = resolve; });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const prefix = Buffer.alloc(4096);
        prefix.write("ftyp", 4);
        controller.enqueue(prefix);
      },
      pull() { started(); },
      cancel() { cancelled = true; }
    });
    const input = { fileName: "original.mp4", mimeType: "application/octet-stream", sizeBytes: 65536 };
    const pending = adapter.inspectUpload({...input, original: {body, signal: aborter.signal}});
    try {
      await reading;
      const other = new Blob(["second"]).stream();
      await expect(adapter.inspectUpload({...input, original: {body: other, signal: new AbortController().signal}}))
        .resolves.toMatchObject({ok: false, code: "original_busy"});
    } finally {
      aborter.abort();
      await expect(pending).resolves.toMatchObject({ok: false, code: "invalid_file"});
    }
    expect(cancelled).toBe(true);
    expect(await readdir(join(root, "private"))).toEqual([]);
    const bad = new Blob([new Uint8Array(8192)]).stream();
    await expect(adapter.inspectUpload({...input, original: {body: bad, signal: new AbortController().signal}}))
      .resolves.toMatchObject({ok: false, code: "unsupported_format"});
    expect(await readdir(join(root, "private"))).toEqual([]);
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
});

describe("authorized YouTube moment format selection", () => {
  const index = {
    startSec: 1087, endSec: 1123,
    range: { url: "https://media.example/video", offset: 4096, length: 1_000, objectLength: 100_000, inputFormat: "mov" as const }
  };
  const formats = [
    { id: "combined-480", kind: "combined", width: 854, height: 480, windows: [index] },
    { id: "video-1080", kind: "video", width: 1920, height: 1080, windows: [index] },
    { id: "video-2160", kind: "video", width: 3840, height: 2160, windows: [index] },
    { id: "audio-es", kind: "audio", language: "es", windows: [index] },
    { id: "audio-en", kind: "audio", language: "en", windows: [index] }
  ] as const satisfies readonly import("../../src/server/adapters/node-source-media.js").YouTubeMomentFormat[];
  const select = (available: readonly import("../../src/server/adapters/node-source-media.js").YouTubeMomentFormat[] = formats, resolution = 1080 as 720 | 1080 | 2160) =>
    selectYouTubeMomentTracks(available, { ...index, desiredResolution: resolution, language: "en" });

  it("prefers_2160_video_and_separate_audio", () => {
    expect(select(formats, 2160)).toMatchObject({ selection: { videoFormatId: "video-2160", audioFormatId: "audio-en" } });
    expect(select()).toMatchObject({ selection: { videoFormatId: "video-1080", audioFormatId: "audio-en" } });
  });

  it("allows portrait 4K but never upgrades 480p or treats a missing audio track as playable", () => {
    const portrait = { ...formats[2]!, width: 2160, height: 3840 };
    expect(select([portrait, formats[4]!], 2160)).toMatchObject({ dimensions: { width: 2160, height: 3840 }, selection: { audioFormatId: "audio-en" } });
    expect(() => select([formats[0]!, formats[1]!, formats[4]!], 2160)).toThrow(/4K/);
    expect(() => select([formats[2]!], 2160)).toThrow(/audio/i);
  });

  it("uses a valid combined track only when that tier has no aligned separate pair", () => {
    const combined = { ...formats[0]!, width: 1920, height: 1080, id: "combined-1080", language: "en" };
    expect(select([...formats, combined])).toMatchObject({ selection: { videoFormatId: "video-1080", audioFormatId: "audio-en" } });
    expect(select([combined])).toMatchObject({ selection: { combinedFormatId: "combined-1080" } });
  });

  it("rejects unsupported seeking and unaligned timestamps instead of choosing an entire original", () => {
    const alignedVideo = formats[2]!;
    const misaligned = { ...formats[4]!, windows: [{ ...index, startSec: 1086 }] };
    expect(() => select([alignedVideo, misaligned], 2160)).toThrow(/align|seek/i);
    expect(() => select([{ ...alignedVideo, windows: [] }, formats[4]!], 2160)).toThrow(/seek/i);
  });
});
