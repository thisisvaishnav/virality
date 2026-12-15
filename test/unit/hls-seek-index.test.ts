import { describe, it, expect, vi } from "vitest";
import { parseVodHlsIndex, resolveHlsVideoWindow } from "../../src/server/adapters/hls-seek-index.js";
const origin = "https://licensed.example.test";
const allowed = (url: URL) => url.origin === origin;
const uri = new URL(origin + "/streams/index.m3u8");
const playlist = [
  "#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-INDEPENDENT-SEGMENTS",
  '#EXT-X-MAP:URI="init.mp4",BYTERANGE="800@0"',
  "#EXTINF:10,", "early-1.m4s",
  "#EXTINF:10,", "#EXT-X-BYTERANGE:1000@9000", "late.mp4",
  "#EXTINF:10,", "#EXT-X-BYTERANGE:1100", "late.mp4",
  "#EXTINF:10,", "later.m4s", "#EXT-X-ENDLIST"
].join("\n");

describe("authorized HLS seek index", () => {
  it("indexes durations and implicit offsets and probes only init and selected objects", async () => {
    const head = vi.fn(async (_url: URL) => 50_000);
    const index = parseVodHlsIndex(playlist, uri, allowed);
    expect(index.durationSec).toBe(40);
    const got = await resolveHlsVideoWindow(index, { startSec: 13, endSec: 27 }, head);
    expect(got).toMatchObject({ startSec: 10, endSec: 30, range: {
      inputFormat: "mov", timelineStartSec: 10, length: 2900, parts: [
        { url: origin + "/streams/init.mp4", offset: 0, length: 800, objectLength: 50_000 },
        { url: origin + "/streams/late.mp4", offset: 9000, length: 1000, objectLength: 50_000 },
        { url: origin + "/streams/late.mp4", offset: 10000, length: 1100, objectLength: 50_000 }
      ] } });
    expect(head.mock.calls.map(([url]) => url.pathname).sort()).toEqual(["/streams/init.mp4", "/streams/late.mp4"]);
  });
  it("does not plan the whole source even with keyframe padding", async () => {
    const index = parseVodHlsIndex(playlist, uri, allowed);
    const head = vi.fn(async () => 50_000);
    await expect(resolveHlsVideoWindow(index, { startSec: 1, endSec: 39 }, head)).rejects.toThrow(/entire/i);
    expect(head).not.toHaveBeenCalled();
  });
  it.each([
    ["encrypted", playlist.replace("#EXTINF:10,", "#EXT-X-KEY:METHOD=AES-128,URI=key\n#EXTINF:10,")],
    ["discontinuous", playlist.replace("#EXTINF:10,", "#EXT-X-DISCONTINUITY\n#EXTINF:10,")],
    ["not independently decodable", playlist.replace("#EXT-X-INDEPENDENT-SEGMENTS", "")],
    ["live", playlist.replace("#EXT-X-ENDLIST", "")],
    ["unapproved URL", playlist.replace("early-1.m4s", "https://other.example.test/early")],
    ["implicit range on a different object", playlist.replace("1100\nlate.mp4", "1100\nwrong.mp4")]
  ])("refuses %s playlists", (_name, draft) => expect(() => parseVodHlsIndex(draft, uri, allowed)).toThrow());
});
