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
