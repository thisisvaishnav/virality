import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createNodeYouTubeMomentSource, type YouTubeMomentFormat } from "../../src/server/adapters/node-source-media.js";
import { createYouTubeSegmentFetcher, RANGE_READ_BUFFER_BYTES, type AuthorizedSegmentSource } from "../../src/server/adapters/node-youtube-segment.js";

const id = "fixture0001";
const timeoutMs = 4_000;
const prefixBytes = 8 * 1024 * 1024;
let root: string;
let video: Buffer;
let audio: Buffer;
let working: string;
let mode: "range" | "ignore" | "stall" | "bad-range" | "bad-audio" | "interrupt" | "interrupt-once";
let served: number;
let ranges: string[];
let requests: string[];
const assets = new Map<string, Buffer>();
let writes = 0;
let latencyMs = 0;
let connectionCount = 0;
let activeRequests = 0;
let maxActiveRequests = 0;
const server = createServer((req, res) => {
  const track = req.url === "/video" ? video : req.url === "/audio" ? audio : assets.get(req.url ?? "");
  if (!track) { res.writeHead(404).end(); return; }
  requests.push(req.url ?? "");
  activeRequests++;
  maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
  res.once("close", () => activeRequests--);
  const endResponse = (data: Buffer) => {
    const write = () => { if (!res.destroyed) { served += data.length; res.end(data); } };
    if (latencyMs) {
      const timer = setTimeout(write, latencyMs);
      res.once("close", () => clearTimeout(timer));
    } else write();
  };
  if (req.url?.startsWith("/selected-part-") && !req.headers.range) {
    res.writeHead(200, { "Content-Length": track.length });
    endResponse(track);
    return;
  }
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
  res.writeHead(206, {
    "Content-Range": `bytes ${mode === "bad-range" ? start - 1 : start}-${end}/${size}`,
    "Content-Length": data.length
  });
  if (mode === "interrupt" || (mode === "interrupt-once" && requests.length === 1)) {
    const prefix = data.subarray(0, 128);
    served += prefix.length;
    res.write(prefix);
    const timer = setTimeout(() => res.destroy(), 15);
    res.once("close", () => clearTimeout(timer));
    return;
  }
  endResponse(mode === "bad-audio" && req.url === "/audio" ? Buffer.alloc(data.length) : data);
});
server.on("connection", () => { connectionCount++; });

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
    for (const [name, size] of [["v480", "854x480"], ["v1080", "1920x1080"], ["v2160", "3840x2160"], ["portrait", "2160x3840"]]) {
      const path = join(root, name + ".mkv");
      const combined = name === "v480";
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=blue:size=${size}:rate=1`,
        ...(combined ? ["-f", "lavfi", "-i", "sine=frequency=500:sample_rate=16000"] : []),
        "-t", "36", "-c:v", "libx264", "-preset", "ultrafast", "-threads", "1", "-g", "4",
        ...(combined ? ["-c:a", "flac"] : ["-an"]), path]);
      assets.set("/" + name, await readFile(path));
    }
    for (const [name, frequency] of [["english", 700], ["spanish", 800]]) {
      const path = join(root, name + ".mka");
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=16000`,
        "-t", "36", "-c:a", "flac", "-vn", path]);
      assets.set("/" + name, await readFile(path));
    }
    const combined = join(root, "combined.mkv");
    execFileSync("ffmpeg", ["-v", "error", "-i", join(root, "v1080.mkv"), "-i", join(root, "english.mka"),
      "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", combined]);
    assets.set("/combined", await readFile(combined));
    const shortVideo = join(root, "short-in-combined.mkv");
    execFileSync("ffmpeg", ["-v", "error", "-i", v, "-i", join(root, "english.mka"),
      "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", shortVideo]);
    assets.set("/short-in-combined", await readFile(shortVideo));
    const mp4video = join(root, "separate-video.mp4");
    const webmAudio = join(root, "separate-audio.webm");
    execFileSync("ffmpeg", ["-v", "error", "-i", join(root, "v1080.mkv"), "-c", "copy", mp4video]);
    execFileSync("ffmpeg", ["-v", "error", "-i", join(root, "english.mka"), "-c:a", "libopus", "-b:a", "64k", webmAudio]);
    assets.set("/separate-video", await readFile(mp4video));
    assets.set("/separate-audio", await readFile(webmAudio));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }, 30_000);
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
    requests = [];
    served = 0;
    writes = 0;
    latencyMs = 0;
    connectionCount = 0;
    activeRequests = 0;
    maxActiveRequests = 0;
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

  it("fetches only the ordered segment objects for a late selected window under the shared meter", async () => {
    await begin();
    const fixture = source()!;
    const late = fixture.windows[1]!;
    if (!("video" in late)) throw new Error("Expected separate tracks.");
    const pieces = [video.subarray(0, 1024), video.subarray(1024)];
    const parts = pieces.map((bytes, index) => {
      const url = new URL("/selected-part-" + index, late.video.url).href;
      assets.set(new URL(url).pathname, bytes);
      return { url, offset: 0, length: bytes.length, objectLength: bytes.length, wholeSegment: true as const };
    });
    const indexed = { ...fixture, windows: [{ ...late, video: { ...late.video, parts }, audio: late.audio }] };
    const fetch = createYouTubeSegmentFetcher({ tempRoot: working, lookupAuthorizedSource: async () => indexed });
    const fetched = await fetch(request());
    try {
      expect(requests).toEqual(["/selected-part-0", "/selected-part-1", "/audio"]);
      expect(fetched).toMatchObject({ incomingBytes: video.length + audio.length, sourceTimeAtLocalZeroSec: 596 });
      expect(fetched.socketBytes).toBeGreaterThan(fetched.incomingBytes);
    } finally { await fetched.dispose(); }
    expect(await readdir(working)).toEqual([]);
  });

  it("pools two bounded tracks while preserving order, payload, and cleanup", async () => {
    const comparisons = [];
    let reference: Buffer | undefined;
    for (const parallel of [1, 2, 2, 1] as const) {
      await begin();
      latencyMs = 75;
      const fixture = source()!;
      const late = fixture.windows[1]!;
      if (!("video" in late)) throw new Error("Expected separate tracks.");
      const split = (name: string, data: Buffer, url: string) => {
        const parts = [];
        const step = Math.ceil(data.length / 4);
        for (let offset = 0; offset < data.length; offset += step) {
          const bytes = data.subarray(offset, offset + step);
          const partUrl = new URL(`/selected-part-${name}-${offset}`, url);
          assets.set(partUrl.pathname, bytes);
          parts.push({ url: partUrl.href, offset: 0, length: bytes.length, objectLength: bytes.length, wholeSegment: true as const });
        }
        return parts;
      };
      const indexed = { ...fixture, windows: [{ ...late,
        video: { ...late.video, parts: split("video", video, late.video.url) },
        audio: { ...late.audio, parts: split("audio", audio, late.audio.url) }
      }] };
      const fetch = createYouTubeSegmentFetcher({
        tempRoot: working, maxConcurrentRequests: parallel, lookupAuthorizedSource: async () => indexed
      });
      const started = performance.now();
      const fetched = await fetch(request());
      const elapsedMs = Math.round(performance.now() - started);
      try {
        expect(requests).toHaveLength(8);
        expect(connectionCount).toBe(parallel === 1 ? 8 : 2);
        expect(maxActiveRequests).toBe(parallel);
        expect(fetched.incomingBytes).toBe(video.length + audio.length);
        expect(served).toBe(fetched.incomingBytes);
        expect(fetched.socketBytes).toBeGreaterThan(fetched.incomingBytes);
        const decoded = execFileSync("ffmpeg", ["-v", "error", "-xerror", "-i", fetched.path,
          "-map", "0:v:0", "-map", "0:a:0", "-f", "framehash", "-"]);
        if (!reference) reference = decoded; else expect(decoded).toEqual(reference);
        comparisons.push({ parallel, elapsedMs, connectionCount,
          incomingBytes: fetched.incomingBytes, socketBytes: fetched.socketBytes });
      } finally {
        await fetched.dispose();
      }
      expect(await readdir(working)).toEqual([]);
    }
    console.info(JSON.stringify({ case: "pool_loopback_75ms_delay", comparisons }));
  }, 15_000);

  it("cancels pooled peers and cleans up after an invalid range", async () => {
    await begin("bad-range");
    latencyMs = 200;
    const fetch = createYouTubeSegmentFetcher({
      tempRoot: working, maxConcurrentRequests: 2, lookupAuthorizedSource: async () => source()
    });
    await expect(fetch(request())).rejects.toMatchObject({ code: "range_unsupported" });
    expect(requests).toHaveLength(2);
    expect(await readdir(working)).toEqual([]);
  });

  it("refuses a wrong segment allowlist before sending any requests", async () => {
    await begin();
    const fixture = source()!;
    const late = fixture.windows[1]!;
    if (!("video" in late)) throw new Error("Expected separate tracks.");
    const parts = [late.video, { ...late.video, url: "https://outside.example.test/file" }]
      .map((part, index) => ({ ...part, length: index === 0 ? Math.floor(part.length / 2) : Math.ceil(part.length / 2) }));
    const fetch = createYouTubeSegmentFetcher({ tempRoot: working, allowOrigin: url => url.hostname === "127.0.0.1",
      lookupAuthorizedSource: async () => ({...fixture, windows: [{ ...late, video: { ...late.video, parts } }] }) });
    await expect(fetch(request())).rejects.toMatchObject({ code: "window_unavailable", incomingBytes: 0 });
    expect(requests).toEqual([]);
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
  function track(path: string, startSec: number, endSec: number) {
    const a = server.address();
    if (!a || typeof a === "string") throw new Error("Expected TCP fixture");
    const data = path === "/video" ? video : path === "/audio" ? audio : assets.get(path)!;
    return { startSec, endSec, range: {
      url: `http://127.0.0.1:${a.port}${path}`, offset: prefixBytes,
      length: data.length, objectLength: prefixBytes + data.length, inputFormat: "matroska" as const
    } };
  }

  function current(portrait = false): YouTubeMomentFormat[] {
    return [
      { id: "480-combined", kind: "combined", width: 854, height: 480, windows: [track("/v480", 1087, 1123)] },
      { id: "1080-video", kind: "video", width: 1920, height: 1080, windows: [track("/v1080", 1087, 1123)] },
      { id: portrait ? "2160-portrait" : "2160-video", kind: "video", width: portrait ? 2160 : 3840,
        height: portrait ? 3840 : 2160, windows: [track(portrait ? "/portrait" : "/v2160", 1087, 1123)] },
      { id: "default-es", kind: "audio", language: "es", isDefault: true, windows: [track("/spanish", 1087, 1123)] },
      { id: "english-audio", kind: "audio", language: "en", windows: [track("/english", 1087, 1123)] }
    ];
  }

  const momentRequest = { ...request(), sourceId: "source", startSec: 1090, endSec: 1120,
    desiredResolution: undefined, language: "en-GB", timeoutMs: 15_000 };
  function momentSource(
    formats: YouTubeMomentFormat[] | null, durationSec = 1800, allowOrigin = true, retryInterrupted = false
  ) {
    const resolveFormats = vi.fn(async () => formats ? { videoId: id, formats } : null);
    const resolveAuthorizedSource = vi.fn(async ({ accountId, workspaceId, sourceId }) =>
      accountId === "owner" && workspaceId === "studio" && sourceId === "source"
        ? { kind: "youtube" as const, videoId: id, durationSec } : null);
    return {
      resolveFormats, resolveAuthorizedSource,
      get: createNodeYouTubeMomentSource({
        tempRoot: working, provider: { resolveFormats }, resolveAuthorizedSource, retryInterrupted,
        allowOrigin: url => allowOrigin && url.origin === new URL(track("/video", 0, 4).range.url).origin
      })
    };
  }

  it.each([
    [undefined, false, "1080-video", "/v1080", 1920, 1080],
    [2160, false, "2160-video", "/v2160", 3840, 2160],
    [2160, true, "2160-portrait", "/portrait", 2160, 3840]
  ] as const)("acquires the requested tier %s, verifies orientation, and meters both tracks", async (resolution, portrait, videoId, videoPath, width, height) => {
    await begin();
    const f = momentSource(current(portrait));
    const result = await f.get({ ...momentRequest, desiredResolution: resolution });
    try {
      const v = track(videoPath, 1087, 1123).range;
      const a = track("/english", 1087, 1123).range;
      const fullBytes = v.objectLength + a.objectLength;
      expect(f.resolveFormats).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ videoId: id, startSec: 1087, endSec: 1123 }));
      expect(result).toMatchObject({
        selection: { videoFormatId: videoId, audioFormatId: "english-audio" }, width, height,
        sourceTimeAtLocalZeroSec: 1087, incomingBytes: v.length + a.length
      });
      expect(requests).toEqual([videoPath, "/english"]);
      expect(ranges).toEqual([v, a].map(item => `bytes=${item.offset}-${item.offset + item.length - 1}`));
      expect(served).toBe(result.incomingBytes);
      expect(result.incomingBytes).toBeLessThan(fullBytes / 10);
      const probe = JSON.parse(execFileSync("ffprobe", [
        "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height,start_time", "-of", "json", result.path
      ], { encoding: "utf8" }));
      expect(probe.streams).toMatchObject([{ codec_type: "video", width, height, start_time: "0.000000" }, { codec_type: "audio", start_time: "0.000000" }]);
      expect(Number(probe.format.duration)).toBeCloseTo(36, 1);
      console.info(JSON.stringify({ case: videoId, audio: "english-audio", fullBytes,
        videoBytes: v.length, audioBytes: a.length, mediaBytes: result.incomingBytes,
        socketBytes: result.socketBytes, paddedWindow: [1087, 1123] }));
    } finally { await result.dispose(); }
  }, 15_000);

  it.each([[0, 1, 0, 4], [599, 600, 596, 600]] as const)(
    "clamps padded interval %s–%s at the source boundary", async (startSec, endSec, from, to) => {
      await begin();
      const f = momentSource([
        { id: "video", kind: "video", width: 1920, height: 1080, windows: [track("/video", from, to)] },
        { id: "audio", kind: "audio", windows: [track("/audio", from, to)] }
      ], 600);
      const result = await f.get({ ...momentRequest, startSec, endSec });
      try {
        expect(f.resolveFormats).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ startSec: from, endSec: to }));
        expect(result.sourceTimeAtLocalZeroSec).toBe(from);
        expect(requests).toEqual(["/video", "/audio"]);
      } finally { await result.dispose(); }
    });

  it("authorizes before listing formats, rejects unavailable formats and refuses an unapproved origin", async () => {
    await begin();
    const f = momentSource(current(), 1800, false);
    await expect(f.get({ ...momentRequest, workspaceId: "outside" })).rejects.toMatchObject({ code: "source_unavailable" });
    await expect(f.get({ ...momentRequest, videoId: "different01" })).rejects.toMatchObject({ code: "source_unavailable" });
    expect(f.resolveFormats).not.toHaveBeenCalled();
    await expect(momentSource(null).get(momentRequest)).rejects.toMatchObject({ code: "formats_unavailable" });
    await expect(f.get(momentRequest)).rejects.toMatchObject({ code: "window_unavailable" });
    await expect(momentSource(current().filter(format => format.id !== "2160-video"))
      .get({ ...momentRequest, desiredResolution: 2160 })).rejects.toMatchObject({
      code: "resolution_unavailable", fallbackOptions: ["lower_quality", "manual_upload"]
    });
    await expect(momentSource(current()).get({ ...momentRequest, maxInputBytes: 4 })).rejects.toMatchObject({
      code: "budget_exceeded", fallbackOptions: ["lower_quality", "manual_upload"]
    });
    expect(requests).toEqual([]);
  });

  it("rechecks permission after resolving formats, before any media request", async () => {
    await begin();
    const f = momentSource(current());
    f.resolveAuthorizedSource
      .mockResolvedValueOnce({ kind: "youtube", videoId: id, durationSec: 1800 })
      .mockResolvedValueOnce(null);
    await expect(f.get(momentRequest)).rejects.toMatchObject({ code: "source_unavailable" });
    expect(f.resolveFormats).toHaveBeenCalledOnce();
    expect(requests).toEqual([]);
    expect(await readdir(working)).toEqual([]);
  });

  it("refuses a window that reaches far beyond the padded request", async () => {
    await begin();
    const f = momentSource([
      { id: "video", kind: "video", width: 1920, height: 1080, windows: [track("/v1080", 1050, 1160)] },
      { id: "audio", kind: "audio", windows: [track("/english", 1050, 1160)] }
    ]);
    await expect(f.get(momentRequest)).rejects.toMatchObject({ code: "window_unavailable" });
    expect(requests).toEqual([]);
  });

  it("never retries an interrupted transfer or downloads its companion track", async () => {
    await begin("interrupt");
    const f = momentSource(current());
    const error = await f.get(momentRequest).catch(error => error);
    expect(error).toMatchObject({ code: "transfer_failed", fallbackOptions: ["manual_upload"] });
    expect(requests).toEqual(["/v1080"]);
    expect(served).toBe(128);
    expect(error.socketBytes).toBeLessThan(RANGE_READ_BUFFER_BYTES);
    expect(await readdir(working)).toEqual([]);
  });

  it("refuses a false portrait claim instead of using the wrong framing", async () => {
    await begin();
    const formats = current().map(format => format.id === "2160-video"
      ? { ...format, width: 2160, height: 3840 } : format);
    await expect(momentSource(formats).get({ ...momentRequest, desiredResolution: 2160 }))
      .rejects.toMatchObject({ code: "media_invalid" });
    expect(requests).toEqual(["/v2160", "/english"]);
    expect(await readdir(working)).toEqual([]);
  });

  it("can acquire an aligned 1080p combined range when a separate track is not available", async () => {
    await begin();
    const got = await momentSource([
      { id: "combined-1080", kind: "combined", width: 1920, height: 1080,
        windows: [track("/combined", 1087, 1123)] }
    ]).get(momentRequest);
    try {
      expect(got.selection).toEqual({ combinedFormatId: "combined-1080" });
      expect(got.incomingBytes).toBe(assets.get("/combined")!.length);
      expect(requests).toEqual(["/combined"]);
    } finally { await got.dispose(); }
  });

  it("muxes independently indexed MP4 video and WebM audio without giving FFmpeg a URL", async () => {
    await begin();
    const mp4 = track("/separate-video", 1087, 1123);
    const webm = track("/separate-audio", 1087, 1123);
    const got = await momentSource([
      { id: "h264", kind: "video", width: 1920, height: 1080, windows: [{ ...mp4, range: { ...mp4.range, inputFormat: "mov" } }] },
      { id: "opus", kind: "audio", windows: [webm] }
    ]).get(momentRequest);
    try {
      const tracks = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name",
        "-of", "json", got.path], { encoding: "utf8" }));
      expect(tracks.streams).toEqual([{ codec_name: "h264" }, { codec_name: "opus" }]);
      expect(got.incomingBytes).toBe(mp4.range.length + webm.range.length);
      expect(requests).toEqual(["/separate-video", "/separate-audio"]);
    } finally { await got.dispose(); }
  });

  it("rejects a 36-second container when the video packets stop after four seconds", async () => {
    await begin();
    await expect(momentSource([
      { id: "short-in-combined", kind: "combined", width: 1920, height: 1080,
        windows: [track("/short-in-combined", 1087, 1123)] }
    ]).get(momentRequest)).rejects.toMatchObject({ code: "media_invalid" });
    expect(requests).toEqual(["/short-in-combined"]);
    expect(await readdir(working)).toEqual([]);
  });

  it("counts failed-attempt bytes, then retries exactly once within the original job budget", async () => {
    await begin("interrupt-once");
    const f = momentSource(current(), 1800, true, true);
    const onTransferRetry = vi.fn(async () => {});
    const maxInputBytes = 400_000;
    const got = await f.get({ ...momentRequest, maxInputBytes, onTransferRetry });
    try {
      expect(onTransferRetry).toHaveBeenCalledOnce();
      expect(requests).toEqual(["/v1080", "/v1080", "/english"]);
      expect(f.resolveFormats).toHaveBeenCalledTimes(2);
      expect(got.incomingBytes).toBe(assets.get("/v1080")!.length + assets.get("/english")!.length + 128);
      expect(got.socketBytes).toBeLessThanOrEqual(maxInputBytes);
      expect(await readdir(working)).toHaveLength(1);
    } finally { await got.dispose(); }
    expect(await readdir(working)).toEqual([]);
  });

  it("leaves no files on a failed retry and refuses to reset its byte or time budget", async () => {
    await begin("interrupt");
    const f = momentSource(current(), 1800, true, true);
    const needed = assets.get("/v1080")!.length + assets.get("/english")!.length;
    const tightBudget = needed + RANGE_READ_BUFFER_BYTES + 64;
    const failed = await f.get({ ...momentRequest, maxInputBytes: tightBudget }).catch(error => error);
    expect(failed).toMatchObject({ code: "budget_exceeded", incomingBytes: 128 });
    expect(failed.socketBytes).toBeLessThanOrEqual(tightBudget);
    expect(requests).toEqual(["/v1080"]);
    expect(await readdir(working)).toEqual([]);

    await begin("interrupt");
    const twice = await momentSource(current(), 1800, true, true).get(momentRequest).catch(error => error);
    expect(twice).toMatchObject({ code: "transfer_failed", incomingBytes: 256 });
    expect(requests).toEqual(["/v1080", "/v1080"]);
    expect(await readdir(working)).toEqual([]);

    await begin("stall");
    const timeout = momentSource(current(), 1800, true, true);
    await expect(timeout.get({ ...momentRequest, timeoutMs: 65 })).rejects.toMatchObject({ code: "timed_out" });
    expect(timeout.resolveFormats).toHaveBeenCalledTimes(1);
    expect(requests).toEqual(["/v1080"]);
    expect(await readdir(working)).toEqual([]);

    await begin("ignore");
    const unsupported = momentSource(current(), 1800, true, true);
    await expect(unsupported.get(momentRequest)).rejects.toMatchObject({ code: "range_unsupported" });
    expect(unsupported.resolveFormats).toHaveBeenCalledTimes(1);
    expect(requests).toEqual(["/v1080"]);
  });

});
