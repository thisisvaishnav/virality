import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createYouTubeSegmentFetcher, RANGE_READ_BUFFER_BYTES, type AuthorizedSegmentSource } from "../../src/server/adapters/node-youtube-segment.js";

const id = "fixture0001";
const timeoutMs = 4_000;
const prefixBytes = 8 * 1024 * 1024;
let root: string;
let video: Buffer;
let audio: Buffer;
let working: string;
let mode: "range" | "ignore" | "stall" | "bad-range" | "bad-audio";
let served: number;
let ranges: string[];
let writes = 0;
const server = createServer((req, res) => {
  const track = req.url === "/video" ? video : audio;
  const size = prefixBytes + track.length;
  const range = req.headers.range ?? "";
  ranges.push(range);
  if (mode === "stall") return;
  if (mode === "ignore") {
    res.writeHead(200, { "Content-Length": size });
    const chunk = Buffer.alloc(8192);
    const timer = setInterval(() => {
      if (writes++ < 16 && !res.destroyed) { served += chunk.length; res.write(chunk); }
    }, 15);
    res.on("close", () => clearInterval(timer));
    return;
  }
  const match = /^bytes=(\d+)-(\d+)$/.exec(range);
  if (!match) { res.writeHead(400).end(); return; }
  const start = Number(match[1]);
  const end = Number(match[2]);
  const data = start >= prefixBytes ? track.subarray(start - prefixBytes, end - prefixBytes + 1) : Buffer.alloc(end - start + 1);
  served += data.length;
  res.writeHead(206, {
    "Content-Range": `bytes ${mode === "bad-range" ? start - 1 : start}-${end}/${size}`,
    "Content-Length": data.length
  }).end(mode === "bad-audio" && req.url === "/audio" ? Buffer.alloc(data.length) : data);
});

function source(allowed = true): AuthorizedSegmentSource | null {
  if (!allowed) return null;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP fixture");
  const url = `http://127.0.0.1:${address.port}`;
  const track = (name: string, data: Buffer) => ({
    url: `${url}/${name}`, offset: prefixBytes, length: data.length,
    objectLength: prefixBytes + data.length, inputFormat: "matroska" as const
  });
  const late = { startSec: 596, endSec: 600, resolution: 1080 as const,
    video: track("video", video), audio: track("audio", audio) };
  const early = { ...late, startSec: 0, endSec: 4,
    video: { ...late.video, offset: 0 }, audio: { ...late.audio, offset: 0 } };
  return { videoId: id, durationSec: 600, windows: [early, late] };
}
const fetcher = (allowed = true) => createYouTubeSegmentFetcher({
  tempRoot: working,
  lookupAuthorizedSource: async ({ accountId, workspaceId, videoId }) =>
    allowed && accountId === "owner" && workspaceId === "studio" && videoId === id ? source() : null
});
const request = () => ({
  accountId: "owner", workspaceId: "studio", videoId: id, startSec: 597, endSec: 599,
  desiredResolution: 1080 as const, maxInputBytes: 1024 * 1024, timeoutMs
});

describe.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1")("offline bounded YouTube segments", () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "bounded-fixture-"));
    const v = join(root, "video.mkv");
    const a = join(root, "audio.mka");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=blue:size=1920x1080:rate=4",
      "-t", "4", "-c:v", "libx264", "-preset", "ultrafast", "-threads", "1", "-g", "4", "-an", v]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=700:sample_rate=16000",
      "-t", "4", "-c:a", "flac", "-vn", a]);
    [video, audio] = await Promise.all([readFile(v), readFile(a)]);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  });
  afterAll(async () => {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (root) await rm(root, { recursive: true, force: true });
  });
  afterEach(async () => {
    if (working) await rm(working, { recursive: true, force: true });
  });

  async function begin(behavior: typeof mode = "range") {
    mode = behavior;
    ranges = [];
    served = 0;
    writes = 0;
    working = await mkdtemp(join(root, "work-"));
  }

  it("late_window_skips_prefix", async () => {
    await begin();
    const start = performance.now();
    const result = await fetcher()(request());
    try {
      expect(result).toMatchObject({ inputFormat: "matroska", sourceTimeAtLocalZeroSec: 596,
        width: 1920, height: 1080, incomingBytes: video.length + audio.length });
      expect(ranges).toEqual([video, audio].map(track => `bytes=${prefixBytes}-${prefixBytes + track.length - 1}`));
      expect(served).toBe(result.incomingBytes);
      const fixtureBytes = prefixBytes * 2 + video.length + audio.length;
      expect(result.incomingBytes).toBeLessThan(fixtureBytes / 100);
      execFileSync("ffmpeg", ["-v", "error", "-xerror", "-i", result.path, "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"]);
      console.info(JSON.stringify({ case: "late_window", fixtureBytes, requested: [597, 599], segment: [596, 600],
        mediaBytes: result.incomingBytes, socketBytes: result.socketBytes, elapsedMs: Math.round(performance.now() - start) }));
    } finally {
      await result.dispose();
      await result.dispose();
    }
    expect(await readdir(working)).toEqual([]);
  });

  it("ignored_range_stops_within_budget", async () => {
    await begin("ignore");
    const start = performance.now();
    const maxInputBytes = video.length + audio.length;
    const failed = await fetcher()({ ...request(), maxInputBytes }).catch((error: unknown) => error);
    expect(failed).toMatchObject({ code: "range_unsupported", incomingBytes: 0 });
    const socketBytes = (failed as { socketBytes: number }).socketBytes;
    expect(socketBytes).toBeGreaterThan(0);
    expect(socketBytes).toBeLessThanOrEqual(maxInputBytes + RANGE_READ_BUFFER_BYTES);
    expect(served).toBeLessThanOrEqual(maxInputBytes + RANGE_READ_BUFFER_BYTES);
    expect(ranges).toHaveLength(1);
    expect(await readdir(working)).toEqual([]);
    console.info(JSON.stringify({ case: "ignored_range", maxInputBytes, socketBytes, served,
      overshoot: Math.max(socketBytes - maxInputBytes, 0), elapsedMs: Math.round(performance.now() - start) }));
  });

  it("rejects unauthorized, uncovered, and over-budget requests before network I/O", async () => {
    await begin();
    await expect(fetcher(false)(request())).rejects.toMatchObject({ code: "source_unavailable" });
    await expect(fetcher()({ ...request(), startSec: 595 })).rejects.toMatchObject({ code: "window_unavailable" });
    await expect(fetcher()({ ...request(), desiredResolution: 2160 })).rejects.toMatchObject({ code: "window_unavailable" });
    await expect(fetcher()({ ...request(), maxInputBytes: 8 })).rejects.toMatchObject({ code: "budget_exceeded" });
    expect(ranges).toEqual([]);
    expect(await readdir(working)).toEqual([]);
  });

  it.each(["bad-range", "bad-audio"] as const)("removes temporary files on %s", async (behavior) => {
    await begin(behavior);
    await expect(fetcher()(request())).rejects.toMatchObject({ code: behavior === "bad-range" ? "range_unsupported" : "media_invalid" });
    expect(await readdir(working)).toEqual([]);
  });

  it("times out and cancels without leaving temporary files", async () => {
    await begin("stall");
    await expect(fetcher()({ ...request(), timeoutMs: 60 })).rejects.toMatchObject({ code: "timed_out" });
    const controller = new AbortController();
    const pending = fetcher()({ ...request(), signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    expect(await readdir(working)).toEqual([]);
  });
});
