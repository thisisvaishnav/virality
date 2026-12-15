import { describe, expect, it, vi } from "vitest";
import { createTrustedPublisher } from "../../src/server/adapters/trusted-publisher.js";

const prefix = "https://publisher.example.test/releases/";
const id = "pubclip0001";
const canonical = `${prefix}${id}.json`;
const index = {
  videoId: id, commercialClipRights: true, title: "Publisher-owned video", thumbnailUrl: "https://publisher.example.test/thumb.jpg",
  durationSec: 1800, permittedUntil: "2040-01-01T00:00:00Z",
  tracks: [{ kind: "video", codec: "av1", width: 3840, height: 2160,
    playlist: { url: "https://publisher.example.test/asset/video.m3u8" } },
  { kind: "audio", codec: "aac", language: "en",
    playlist: { url: "https://publisher.example.test/asset/audio.m3u8" } }],
  captions: [{ language: "en", intervals: [{ startSec: 0, endSec: 1800, cues: [] }] }]
};

describe("authenticated publisher URL ingestion", () => {
  it("resolves previously unseen valid publisher IDs, without an app-maintained per-video list", async () => {
    const read = vi.fn(async (_url: URL) => index);
    const p = createTrustedPublisher({ descriptorBase: prefix }, read);
    expect(p.stagedYouTube.resolveSourceUrl!(new URL(canonical))).toEqual({ videoId: id, canonicalUrl: canonical });
    await expect(p.stagedYouTube.metadata.inspectUrl(canonical)).resolves.toMatchObject({ ok: true, videoId: id, title: index.title });
    await expect(p.stagedYouTube.captions!.getCaptions({ videoId: id, language: "en" })).resolves
      .toMatchObject({ intervals: [{ startSec: 0, endSec: 1800 }] });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[0]).toEqual(new URL(canonical));
  });

  it("resolves pasted YouTube watch and share links through the trusted publisher only", async () => {
    const read = vi.fn(async (_url: URL) => index);
    const p = createTrustedPublisher({ descriptorBase: prefix }, read);
    for (const url of [`https://www.youtube.com/watch?v=${id}&t=90`, `https://youtu.be/${id}?si=tracking`]) {
      expect(p.stagedYouTube.resolveSourceUrl!(new URL(url))).toEqual({ videoId: id, canonicalUrl: canonical });
      await expect(p.stagedYouTube.metadata.inspectUrl(url)).resolves.toMatchObject({ ok: true, videoId: id });
    }
    expect(read).toHaveBeenCalledExactlyOnceWith(new URL(canonical), expect.any(AbortSignal));

  });

  it("does not accept spoofed, non-HTTPS or ambiguous YouTube links", async () => {
    const read = vi.fn(async (_url: URL) => index);
    const p = createTrustedPublisher({ descriptorBase: prefix }, read);
    for (const url of [
      `http://youtube.com/watch?v=${id}`, `https://youtube.com:444/watch?v=${id}`,
      `https://youtube.com.evil.test/watch?v=${id}`, `https://example.test@youtube.com/watch?v=${id}`,
      `https://youtube.com/watch?v=${id}&v=other000001`, `https://youtu.be/${id}/extra`
    ]) {
      await expect(p.stagedYouTube.metadata.inspectUrl(url)).resolves.toMatchObject({ ok: false, code: "invalid_url" });
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects a watch link without a matching publisher grant", async () => {
    const p = createTrustedPublisher({ descriptorBase: prefix }, async () => ({ ...index, commercialClipRights: false }));
    await expect(p.stagedYouTube.metadata.inspectUrl(`https://youtube.com/watch?v=${id}`))
      .resolves.toMatchObject({ ok: false, code: "not_permitted" });
  });

  it("rejects untrusted, ambiguous and credential-bearing URLs without contacting them", async () => {
    const read = vi.fn(async (_url: URL) => index);
    const p = createTrustedPublisher({ descriptorBase: prefix }, read);
    const urls = [
      "https://bad.test/releases/pubclip0001.json",
      "https://publisher.example.test/releases/extra/pubclip0001.json",
      canonical + "?media=https://bad.test",
      canonical + "#fragment",
      canonical.replace("https://", "https://account@")
    ];
    for (const url of urls) {
      await expect(p.stagedYouTube.metadata.inspectUrl(url)).resolves.toMatchObject({ ok: false, code: "invalid_url" });
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("does not accept expired grants or a descriptor served for the wrong source ID", async () => {
    const read = vi.fn(async () => ({ ...index, videoId: "other000001" }));
    const p = createTrustedPublisher({ descriptorBase: prefix }, read);
    await expect(p.stagedYouTube.permission.isVideoPermitted(id)).resolves.toBe(false);
    const expired = createTrustedPublisher({ descriptorBase: prefix }, async () => index, () => new Date("2041-01-01"));
    await expect(expired.stagedYouTube.permission.isVideoPermitted(id)).resolves.toBe(false);
  });
});
