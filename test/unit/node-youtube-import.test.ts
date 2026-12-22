import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NodeYouTubeMetadataAdapter } from "../../src/server/adapters/node-youtube-import.js";
import { FileSourceMediaStorage } from "../../src/server/adapters/node-source-media.js";
import * as filesystem from "node:fs/promises";
import { createYouTubeCliFixture } from "../helpers/youtube-cli-fixture.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, statfs: vi.fn(actual.statfs) };
});

let root: string;
let fixture: Awaited<ReturnType<typeof createYouTubeCliFixture>>;
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), "youtube-import-test-")); fixture = await createYouTubeCliFixture(root); }, 30_000);
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });
const link = "https://youtu.be/BaW_jenozKc?t=2";
function adapter(options: { maxBytes?: number; timeoutMs?: number } = {}) {
  return new NodeYouTubeMetadataAdapter({ binary: fixture.binary, storage: new FileSourceMediaStorage(join(root, "objects")),
    tempRoot: root, ...options });
}

describe("native YouTube acquisition", () => {
  it("canonicalizes a public URL and inspects without downloading media", async () => {
    const result = await adapter().inspectUrl(link);
    expect(result).toMatchObject({ ok: true, videoId: "BaW_jenozKc", title: "YouTube import fixture", durationSec: 10 });
    const calls = (await readFile(fixture.callsPath, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(calls).toHaveLength(1);
    expect(calls[0].at(-1)).toBe("https://www.youtube.com/watch?v=BaW_jenozKc");
    expect(calls[0]).toContain("--skip-download");
  });
  it("accepts audio metadata with nullable dimensions and size returned by yt-dlp", async () => {
    await fixture.setState({ metadata: { ...fixture.metadata, requested_formats: [fixture.metadata.requested_formats[0],
      { ...fixture.metadata.requested_formats[1], height: null, filesize: null }] } });
    expect(await adapter().inspectUrl(link)).toMatchObject({ ok: true });
    await fixture.setState();
  });
  it("requests compact metadata so unrelated provider fields cannot exhaust the metadata budget", async () => {
    await fixture.setState({ metadata: { ...fixture.metadata, unusedData: "x".repeat(3 * 1024 ** 2) } });
    expect(await adapter().inspectUrl(link)).toMatchObject({ ok: true });
    await fixture.setState();
  });
  it("accepts a single combined MP4 when separate tracks are unavailable", async () => {
    const { requested_formats: _separate, ...metadata } = fixture.metadata;
    await fixture.setState({ metadata: { ...metadata, format_id: "18", ext: "mp4", vcodec: "avc1", acodec: "mp4a", height: 360 } });
    try { expect(await adapter().inspectUrl(link)).toMatchObject({ ok: true }); }
    finally { await fixture.setState(); }
  });
  it("rejects non-YouTube, credentialed, malformed and insecure targets before spawning", async () => {
    const before = await readFile(fixture.callsPath, "utf8");
    for (const url of ["https://evil.test/watch?v=BaW_jenozKc", "http://youtube.com/watch?v=BaW_jenozKc",
      "https://user:pass@youtube.com/watch?v=BaW_jenozKc", "https://youtube.com:444/watch?v=BaW_jenozKc",
      "https://youtu.be/bad;touch", "BaW_jenozKc", "https://youtube.com/playlist?list=anything"]) {
      expect(await adapter().inspectUrl(url)).toMatchObject({ ok: false, code: "invalid_url" });
    }
    expect(await readFile(fixture.callsPath, "utf8")).toBe(before);
  });
  it("acquires separate tracks, remuxes, probes and saves actual private media", async () => {
    await fixture.setState();
    const storage = new FileSourceMediaStorage(join(root, "objects"));
    const result = await adapter().acquireMedia("BaW_jenozKc");
    expect(result).toMatchObject({ ok: true, durationSec: 10 });
    if (!result.ok) throw new Error(result.reason);
    expect(await storage.exists(result.filePath)).toBe(true);
    expect(await storage.inputFormatFor(result.filePath)).toBe("mov");
    expect((await stat(storage.pathFor(result.filePath))).mode & 0o077).toBe(0);
    expect((await readdir(root)).filter(x => x.startsWith("virality-youtube-"))).toEqual([]);
    await storage.remove(result.filePath);
  });
  it("rejects live, DRM, private, mismatched identity and excessive duration", async () => {
    for (const patch of [{ live_status: "is_live" }, { has_drm: true }, { availability: "private" },
      { id: "different01" }, { duration: 14_401 }]) {
      await fixture.setState({ metadata: { ...fixture.metadata, ...patch } });
      expect(await adapter().inspectUrl(link)).toMatchObject({ ok: false });
    }
    await fixture.setState();
  });
  it("caps streamed bytes even when the provider lies about size and cleans partial tracks", async () => {
    await fixture.setState({ oversize: 4096 });
    expect(await adapter({ maxBytes: 1024 }).acquireMedia("BaW_jenozKc")).toMatchObject({ ok: false });
    expect((await readdir(root)).filter(x => x.startsWith("virality-youtube-"))).toEqual([]);
    expect(await readdir(join(root, "objects"))).toEqual([]);
    await fixture.setState();
  });
  it("aborts an in-flight download and cleans scratch", async () => {
    await fixture.setState({ slow: true });
    const controller = new AbortController();
    const pending = adapter().acquireMedia("BaW_jenozKc", controller.signal);
    setTimeout(() => controller.abort(), 200);
    expect(await pending).toMatchObject({ ok: false });
    expect((await readdir(root)).filter(x => x.startsWith("virality-youtube-"))).toEqual([]);
    await fixture.setState();
  });
  it("checks the persistent storage volume before copying acquired media", async () => {
    await fixture.setState();
    const real = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).statfs;
    const disk = vi.mocked(filesystem.statfs).mockImplementation(async (...args: Parameters<typeof real>) => {
      const info = await real(...args);
      if (String(args[0]).endsWith("objects")) {
        if (typeof info.bavail === "bigint") return { ...info, bavail: 0n } as typeof info;
        return { ...info, bavail: 0 } as typeof info;
      }
      return info;
    });
    try {
      expect(await adapter().acquireMedia("BaW_jenozKc")).toMatchObject({ ok: false, code: "insufficient_storage" });
      expect(await readdir(join(root, "objects"))).toEqual([]);
    } finally { disk.mockImplementation(real); }
  });
  it("bounds imports by deadline and refuses a concurrent import", async () => {
    await fixture.setState({ slow: true });
    const worker = adapter({ timeoutMs: 250 });
    const first = worker.acquireMedia("BaW_jenozKc");
    expect(await worker.acquireMedia("BaW_jenozKc")).toMatchObject({ ok: false, code: "original_busy" });
    expect(await first).toMatchObject({ ok: false });
    expect((await readdir(root)).filter(x => x.startsWith("virality-youtube-"))).toEqual([]);
    await fixture.setState();
    expect(await worker.inspectUrl(link)).toMatchObject({ ok: true });
  });
  it("returns a safe provider error instead of leaking stderr or command paths", async () => {
    await fixture.setState({ error: "ERROR HTTP Error 403: https://secret.example/private?token=sensitive" });
    const result = await adapter().inspectUrl(link);
    expect(result).toMatchObject({ ok: false, code: "provider_access_rejected" });
    expect(JSON.stringify(result)).not.toContain("sensitive");
    await fixture.setState();
  });
});
