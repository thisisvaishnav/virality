import { describe, expect, it, vi } from "vitest";
import { createAuthorizedYouTubeProvider } from "../../src/server/adapters/authorized-youtube-provider.js";

const id = "clip0000001";
const range = (name: string) => ({ url: `https://media.example.test/${name}`,
  offset: 4_000_000, length: 200_000, objectLength: 8_000_000, inputFormat: "mov" });
const window = (name: string, startSec = 1087, endSec = 1123) => ({ startSec, endSec, range: range(name) });
const catalog = {
  origins: ["https://media.example.test"],
  sources: [{
    videoId: id, durationSec: 1800, permittedUntil: "2032-12-31T00:00:00Z",
    captions: [{ language: "en", intervals: [{ startSec: 0, endSec: 1800, cues: [
      { startSec: 1091, endSec: 1094, text: "Permissioned test source." }
    ] }] }],
    tracks: [{
      kind: "video", codec: "av1", width: 3840, height: 2160, windows: [window("early", 0, 35), window("late-av1")]
    }, {
      kind: "video", codec: "vp9", width: 3840, height: 2160, windows: [window("late-vp9")]
    }, { kind: "audio", codec: "aac", language: "en-US", isDefault: true, windows: [window("late-aac")] },
    { kind: "audio", codec: "opus", language: "en-US", isDefault: true, windows: [window("late-opus")] }]
  }]
};
const source = { id, availability: "public", title: "Copyright-cleared source", duration: 1800,
  thumbnail: "https://image.example.test/still.jpg", formats: [
    { format_id: "advertised-av1", width: 3840, height: 2160, vcodec: "av01.0.12M.08", acodec: "none" },
    { format_id: "advertised-vp9", width: 3840, height: 2160, vcodec: "vp09.00.50.08", acodec: "none" },
    { format_id: "another-id", vcodec: "none", acodec: "mp4a.40.2", language: "en-US" },
    { format_id: "an-opus-id", vcodec: "none", acodec: "opus", language: "en-US" }
  ] };

describe("server-owned YouTube acquisition index", () => {
  it("rejects ungranted addresses before discovery and keeps captions out of video acquisition", async () => {
    const discover = vi.fn(async () => source);
    const provider = createAuthorizedYouTubeProvider(catalog, discover);
    await expect(provider.stagedYouTube.metadata.inspectUrl("https://www.youtube.com/watch?v=notgranted1")).resolves
      .toMatchObject({ ok: false, code: "not_permitted" });
    await expect(provider.stagedYouTube.captions!.getCaptions({ videoId: id, language: "en" })).resolves
      .toMatchObject({ intervals: [{ startSec: 0, endSec: 1800 }] });
    expect(discover).not.toHaveBeenCalled();
  });

  it("uses current advertised codecs and IDs without forwarding CDN URLs or early windows", async () => {
    const discover = vi.fn(async () => source);
    const provider = createAuthorizedYouTubeProvider(catalog, discover);
    await expect(provider.stagedYouTube.metadata.inspectUrl(`https://www.youtube.com/watch?v=${id}`)).resolves
      .toMatchObject({ ok: true, videoId: id, durationSec: 1800 });
    const formats = await provider.youtubeMomentProvider.resolveFormats({ videoId: id, startSec: 1088, endSec: 1121,
      signal: new AbortController().signal });
    expect(formats?.formats.map(f => [f.id, f.windows.map(w => w.range.url)])).toEqual([
      ["advertised-av1", ["https://media.example.test/late-av1"]],
      ["advertised-vp9", ["https://media.example.test/late-vp9"]],
      ["another-id", ["https://media.example.test/late-aac"]],
      ["an-opus-id", ["https://media.example.test/late-opus"]]
    ]);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(provider.allowYouTubeSegmentOrigin(new URL("https://other.example.test/file"))).toBe(false);
  });

  it("chooses only indexed authorized audio when captions leave a gap", async () => {
    const raw = structuredClone(catalog);
    const audioExcerpts = [{ codec: "opus", language: "en-US", bitrateKbps: 67,
      windows: [{ ...window("speech", 240, 255), range: { ...range("speech"), inputFormat: "matroska" } }] }];
    Object.assign(raw.sources[0]!, { audioExcerpts });
    const provider = createAuthorizedYouTubeProvider(raw, async () => source);
    const signal = new AbortController().signal;
    await expect(provider.youtubeAudioProvider.listAudio({ videoId: id, signal, language: "en" })).resolves
      .toEqual([{ id: "0", kind: "audio", container: "webm", bitrateKbps: 67, seekable: true, language: "en" }]);
    await expect(provider.youtubeAudioProvider.openAudio({ videoId: id, signal, representationId: "0",
      startSec: 241, endSec: 254, maxBytes: 400_000 })).rejects.toThrow("exactly indexed audio interval");
  });

  it("derives selected windows from publisher HLS without fetching a playlist during import or captions", async () => {
    const manifests = ["licensed-video", "licensed-audio"];
    const raw = structuredClone(catalog);
    raw.sources[0]!.tracks = [raw.sources[0]!.tracks[0]!, raw.sources[0]!.tracks[2]!].map((track, i) => {
      const { windows: _legacy, ...withoutWindows } = track;
      return { ...withoutWindows, playlist: { url: "https://media.example.test/" + manifests[i] + "/index.m3u8" } } as unknown as typeof track;
    });
    const text = ["#EXTM3U", "#EXT-X-INDEPENDENT-SEGMENTS", '#EXT-X-MAP:URI="init.mp4"',
      ...Array.from({ length: 60 }, (_, i) => ["#EXTINF:30,", `part-${i}.m4s`]).flat(), "#EXT-X-ENDLIST"].join("\n");
    const network = vi.fn(async (url: URL, init?: RequestInit) => {
      if (init?.method === "HEAD") return new Response(null, { headers: { "content-length": "1000" } });
      return new Response(text, { headers: { "content-type": "application/vnd.apple.mpegurl", "content-length": String(Buffer.byteLength(text)) } });
    });
    vi.stubGlobal("fetch", network);
    try {
      const provider = createAuthorizedYouTubeProvider(raw, async () => source);
      await provider.stagedYouTube.metadata.inspectUrl(`https://www.youtube.com/watch?v=${id}`);
      await provider.stagedYouTube.captions!.getCaptions({ videoId: id, language: "en" });
      expect(network).not.toHaveBeenCalled();
      const input = { videoId: id, startSec: 1088, endSec: 1121, signal: new AbortController().signal };
      const got = await provider.youtubeMomentProvider.resolveFormats(input);
      expect(got?.formats.map(f => [f.kind, f.windows[0]?.startSec, f.windows[0]?.endSec])).toEqual([
        ["video", 1080, 1140], ["audio", 1080, 1140]
      ]);
      expect(network.mock.calls.filter(([_, init]) => init?.method === "HEAD")
        .map(([url]) => url.pathname.split("/").at(-1))).toEqual([
        "init.mp4", "part-36.m4s", "part-37.m4s", "init.mp4", "part-36.m4s", "part-37.m4s"]);
      await provider.youtubeMomentProvider.resolveFormats(input);
      expect(network.mock.calls.filter(([_, init]) => !init?.method)).toHaveLength(2);
    } finally { vi.unstubAllGlobals(); }
  });

  it("automatically plans only late SIDX ranges and rejects changed object validators", async () => {
    const idxOffset = 200;
    const refs = 180;
    const atom = Buffer.alloc(32 + refs * 12);
    atom.writeUInt32BE(atom.length, 0);
    atom.write("sidx", 4);
    atom.writeUInt32BE(7, 12); // track reference ID
    atom.writeUInt32BE(1000, 16);
    atom.writeUInt16BE(refs, 30);
    for (let i = 0; i < refs; i++) {
      atom.writeUInt32BE(1000, 32 + i * 12);
      atom.writeUInt32BE(10_000, 36 + i * 12);
      atom.writeUInt32BE(0x9000_0000, 40 + i * 12);
    }
    const raw = structuredClone(catalog);
    raw.sources[0]!.tracks = [raw.sources[0]!.tracks[0]!, raw.sources[0]!.tracks[2]!].map((track, i) => {
      const { windows: _legacy, ...rest } = track;
      return { ...rest, mp4Index: { url: `https://media.example.test/stream-${i}.mp4`,
        etag: '"asset-v1"', objectLength: 200000, initialization: { offset: 0, length: 200 },
        index: { offset: idxOffset, length: atom.length } } } as unknown as typeof track;
    });
    let validator = '"asset-v1"';
    const network = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("if-match")).toBe('"asset-v1"');
      expect(headers.get("range")).toBe(`bytes=200-${200 + atom.length - 1}`);
      return new Response(new Uint8Array(atom), { status: 206, headers: {
        etag: validator, "content-length": String(atom.length), "content-range": `bytes 200-${200 + atom.length - 1}/200000`
      } });
    });
    vi.stubGlobal("fetch", network);
    try {
      const late = { videoId: id, startSec: 1711, endSec: 1719, signal: new AbortController().signal };
      const provider = createAuthorizedYouTubeProvider(raw, async () => source);
      const verified = await provider.youtubeMomentProvider.resolveFormats(late);
      expect(verified?.formats).toHaveLength(2);
      expect(verified?.formats[0]?.windows[0]).toMatchObject({ startSec: 1710, endSec: 1720,
        range: { length: 1200, parts: [{ offset: 0, length: 200 }, { offset: 200 + atom.length + 171000, length: 1000 }] } });
      expect(network).toHaveBeenCalledTimes(2);
      validator = '"replacement"';
      const changed = createAuthorizedYouTubeProvider(raw, async () => source);
      expect((await changed.youtubeMomentProvider.resolveFormats(late))?.formats).toHaveLength(0);
    } finally { vi.unstubAllGlobals(); }
  });

  it("fails closed for expired grants, missing 4K format and non-public sources", async () => {
    const discover = vi.fn(async () => ({ ...source, formats: source.formats.slice(2) }));
    const provider = createAuthorizedYouTubeProvider(catalog, discover);
    const req = { videoId: id, startSec: 1088, endSec: 1121, signal: new AbortController().signal };
    const checked = await provider.youtubeMomentProvider.resolveFormats(req);
    expect(checked?.formats.every(f => f.kind === "audio")).toBe(true);
    const privateProvider = createAuthorizedYouTubeProvider(catalog, async () => ({ ...source, availability: "private" }));
    await expect(privateProvider.youtubeMomentProvider.resolveFormats(req)).resolves.toBeNull();
    const expired = createAuthorizedYouTubeProvider(catalog, discover, () => new Date("2033-01-01"));
    await expect(expired.youtubeMomentProvider.resolveFormats(req)).resolves.toBeNull();
    expect(discover).toHaveBeenCalledTimes(1);
  });
});
