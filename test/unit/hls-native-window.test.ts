import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, mkdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { parseVodHlsIndex, resolveHlsVideoWindow } from "../../src/server/adapters/hls-seek-index.js";
import { createYouTubeSegmentFetcher } from "../../src/server/adapters/node-youtube-segment.js";

it.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1").each([
  [480, 854, 480], [2160, 3840, 2160]
] as const)(
  "seeks a real %sp HLS fragment sequence, rebases audio/video, and never fetches preceding footage",
  async (resolution, width, height) => {
    const dir = await mkdtemp(join(tmpdir(), "virality-hls-native-test-"));
    const scratch = join(dir, "scratch");
    await mkdir(scratch);
    const requests: string[] = [];
    const server = createServer(async (req, res) => {
      const name = req.url?.slice(1) ?? "";
      if (!/^(?:init\.mp4|stream\d+\.m4s)$/u.test(name)) { res.writeHead(404).end(); return; }
      try {
        const data = await readFile(join(dir, name));
        requests.push(`${req.method} ${name}`);
        res.writeHead(200, { "Content-Length": data.length }).end(req.method === "HEAD" ? undefined : data);
      } catch { res.writeHead(404).end(); }
    });
    try {
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", `color=blue:s=${width}x${height}:r=25:d=18`,
        "-f", "lavfi", "-i", "sine=frequency=700:sample_rate=48000:duration=18",
        "-c:v", "libx264", "-preset", "ultrafast", "-threads:v", "2", "-g", "50", "-sc_threshold", "0",
        "-c:a", "aac", "-hls_time", "2", "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4",
        "-hls_flags", "independent_segments", join(dir, "stream.m3u8")
      ]);
      server.listen(0, "127.0.0.1"); await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected loopback origin");
      const origin = `http://127.0.0.1:${address.port}`;
      const allow = (url: URL) => url.origin === origin;
      const index = parseVodHlsIndex(await readFile(join(dir, "stream.m3u8"), "utf8"), new URL(origin + "/stream.m3u8"), allow);
      const window = await resolveHlsVideoWindow(index, { startSec: 11, endSec: 13 }, async url => {
        const res = await fetch(url, { method: "HEAD", redirect: "error" });
        expect(res.status).toBe(200);
        return Number(res.headers.get("content-length"));
      });
      expect([window.startSec, window.endSec]).toEqual([10, 14]);
      const acquire = createYouTubeSegmentFetcher({ tempRoot: scratch, allowOrigin: allow,
        lookupAuthorizedSource: async () => ({ videoId: "sample00001", durationSec: 18,
          windows: [{ startSec: window.startSec, endSec: window.endSec, combined: window.range, resolution }] })
      });
      const got = await acquire({ accountId: "owner", workspaceId: "test", videoId: "sample00001",
        startSec: 11, endSec: 13, desiredResolution: resolution, maxInputBytes: 1024 * 1024, timeoutMs: 9000 });
      try {
        expect(got).toMatchObject({ sourceTimeAtLocalZeroSec: 10, incomingBytes: window.range.length, width, height });
        expect(requests.sort()).toEqual(["GET init.mp4", "GET stream5.m4s", "GET stream6.m4s",
          "HEAD init.mp4", "HEAD stream5.m4s", "HEAD stream6.m4s"]);
        execFileSync("ffmpeg", ["-v", "error", "-xerror", "-i", got.path, "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"]);
        const assets = (await readdir(dir)).filter(path => /^(?:init\.mp4|stream\d+\.m4s)$/u.test(path));
        const fullIndexedBytes = (await Promise.all(assets.map(path => stat(join(dir, path))))).reduce((sum, f) => sum + f.size, 0);
        expect(got.incomingBytes).toBeLessThan(fullIndexedBytes);
        console.info(JSON.stringify({ fixture: "late-HLS", resolution, durationSec: index.durationSec,
          selectedWindow: [got.sourceTimeAtLocalZeroSec, got.sourceTimeAtLocalZeroSec + got.durationSec],
          downloadedMediaBytes: got.incomingBytes, socketBytes: got.socketBytes, fullIndexedBytes }));

      } finally { await got.dispose(); }
      expect(await readdir(scratch)).toEqual([]);
    } finally {
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000);
