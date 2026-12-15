import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { extractYouTubeVideoId } from "../../shared/youtube.js";
import { parseMp4Sidx, selectMp4SidxWindow } from "./iso-bmff-sidx.js";
import { parseVodHlsIndex, resolveHlsVideoWindow } from "./hls-seek-index.js";
import { classifyDiscoveryFailure } from "./media-provider-failure.js";
import { NativeJobLimiter } from "./native-job-limiter.js";
import { runLockedMediaCommand } from "./native-render-files.js";
import { matchesResolution, openIndexedAudio } from "./node-youtube-segment.js";
import type { YouTubeAudioProvider, YouTubeMomentFormat, YouTubeMomentProvider } from "./node-source-media.js";
import type { StagedYouTubeIngest, YouTubeMetadataResult } from "./ports.js";

const exec = promisify(execFile);
const maxIndexBytes = 2 * 1024 ** 2;
const videoId = z.string().regex(/^[\w-]{11}$/u);
const maxSec = 24 * 3600;
const second = z.number().min(0).max(maxSec);
const dim = z.number().int().min(1).max(8192);
const positive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const nonnegative = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const language = z.string().min(2).max(40);
const part = z.object({
  url: z.url(), offset: nonnegative, length: positive, objectLength: positive, etag: z.string().regex(/^"[^"\r\n]+"$/u).optional(), wholeSegment: z.literal(true).optional()
});
const window = z.object({
  startSec: second, endSec: second,
  range: part.extend({ inputFormat: z.enum(["mov", "matroska"]), parts: z.array(part).min(2).max(24).optional() })
});
const windows = z.array(window).min(1).max(1200);
const playlistInput = z.object({ url: z.url(), independentSegments: z.boolean().optional() });
const byteCoordinates = z.object({ offset: nonnegative, length: positive.max(256 * 1024) });
const mp4IndexInput = z.object({ url: z.url(), objectLength: positive, etag: z.string().max(256).regex(/^"[^"\r\n]+"$/u),
  initialization: byteCoordinates, index: byteCoordinates });
const dashTimeline = z.object({
  initializationUrl: z.url(), durationSec: second,
  segments: z.array(z.object({ url: z.url(), startSec: second, endSec: second })).min(2).max(4096)
});
const trackIndex = { windows: windows.optional(), playlist: playlistInput.optional(), mp4Index: mp4IndexInput.optional(),
  dashTimeline: dashTimeline.optional() };
const indexedTrack = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("video"), codec: z.enum(["av1", "vp9", "avc"]), width: dim, height: dim, ...trackIndex }),
  z.object({ kind: z.literal("audio"), codec: z.enum(["aac", "opus"]), language, isDefault: z.boolean().optional(), ...trackIndex })
]);
const captionTrack = z.object({ language, intervals: z.array(z.object({
  startSec: second, endSec: second, cues: z.array(z.object({ startSec: second, endSec: second, text: z.string().min(1).max(2000) })).max(20_000)
})).max(128) });
const catalogSchema = z.object({
  origins: z.array(z.url()).min(1).max(12),
  sources: z.array(z.object({
    videoId, durationSec: z.number().int().min(1).max(maxSec), permittedUntil: z.iso.datetime(),
    tracks: z.array(indexedTrack).min(2).max(32), captions: z.array(captionTrack).max(24),
    audioExcerpts: z.array(z.object({
      codec: z.enum(["aac", "opus"]), language, bitrateKbps: z.number().min(16).max(128),
      windows: z.array(window).min(1).max(128)
    })).max(24).optional()
  })).min(1).max(100)
});
const discoveredSchema = z.object({
  id: videoId, availability: z.literal("public"), title: z.string().min(1).max(255),
  duration: z.number().min(1).max(maxSec), thumbnail: z.url(), is_live: z.literal(false).optional(),
  formats: z.array(z.object({
    format_id: z.string().min(1).max(100), width: z.number().nullish(), height: z.number().nullish(),
    vcodec: z.string().nullish(), acodec: z.string().nullish(), language: z.string().nullish(),
    has_drm: z.boolean().nullish()
  })).max(1000)
});
type Discovered = z.infer<typeof discoveredSchema>;
type Discover = (id: string, signal: AbortSignal) => Promise<unknown>;

function mediaCodec(value: string | null | undefined) {
  if (!value) return undefined;
  if (/^(av01(?:\.|$)|av1$)/u.test(value)) return "av1";
  if (/^(vp09(?:\.|$)|vp9$)/u.test(value)) return "vp9";
  if (/^(avc[13](?:\.|$)|h264$)/u.test(value)) return "avc";
  if (/^(mp4a\.40\.|aac$)/u.test(value)) return "aac";
  if (value === "opus") return "opus";
}

function sameLanguage(actual: string | null | undefined, expected: string) {
  if (!actual) return false;
  const a = actual.toLowerCase().split("-");
  const b = expected.toLowerCase().split("-");
  return a[0] === b[0] && (!a[1] || !b[1] || a[1] === b[1]);
}

export function createAuthorizedYouTubeProvider(rawCatalog: unknown, discover: Discover, now = () => new Date()) {
  const catalog = catalogSchema.parse(rawCatalog);
  const origins = new Set(catalog.origins.map(value => {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== value || url.username || url.password) {
      throw new Error("Acquisition catalog origins must be exact HTTPS origins.");
    }
    return url.origin;
  }));
  const allowYouTubeSegmentOrigin = (url: URL) =>
    url.protocol === "https:" && !url.username && !url.password && !url.hash && origins.has(url.origin);
  const grants = new Map(catalog.sources.map(source => [source.videoId, source]));
  if (grants.size !== catalog.sources.length) throw new Error("Duplicate acquisition grants.");
  for (const source of grants.values()) {
    for (const track of source.tracks) {
      if ([track.windows, track.playlist, track.mp4Index, track.dashTimeline].filter(Boolean).length !== 1 ||
          (track.dashTimeline && (
            Math.abs(track.dashTimeline.durationSec - source.durationSec) > 1 ||
            !allowYouTubeSegmentOrigin(new URL(track.dashTimeline.initializationUrl)) ||
            track.dashTimeline.segments.some((seg, i, list) => seg.endSec <= seg.startSec ||
              Math.abs(seg.startSec - (list[i - 1]?.endSec ?? 0)) > 0.001 ||
              !allowYouTubeSegmentOrigin(new URL(seg.url)))
          )) ||
          (track.playlist && !allowYouTubeSegmentOrigin(new URL(track.playlist.url))) ||
          (track.mp4Index && !allowYouTubeSegmentOrigin(new URL(track.mp4Index.url)))) {
        throw new Error("A source track needs exactly one approved media index.");
      }
    }
    for (const track of source.tracks) for (const indexed of track.windows ?? []) {
      if (indexed.endSec <= indexed.startSec || indexed.endSec > source.durationSec ||
          indexed.endSec - indexed.startSec > 180 || (indexed.startSec === 0 && indexed.endSec === source.durationSec) ||
          [indexed.range, ...(indexed.range.parts ?? [])].some(range => !allowYouTubeSegmentOrigin(new URL(range.url)))) {
        throw new Error("Invalid or unapproved partial acquisition window.");
      }
    }
    if (!source.captions.length && !source.audioExcerpts?.length) throw new Error("Source must supply captions or indexed analysis audio.");
    for (const track of source.audioExcerpts ?? []) for (const indexed of track.windows) {
      if (indexed.endSec <= indexed.startSec || indexed.endSec > source.durationSec ||
          indexed.range.inputFormat !== (track.codec === "aac" ? "mov" : "matroska") ||
          [indexed.range, ...(indexed.range.parts ?? [])].some(range => !allowYouTubeSegmentOrigin(new URL(range.url)))) {
        throw new Error("Invalid or unapproved analysis audio excerpt.");
      }
    }
    for (const track of source.captions) for (const span of track.intervals) {
      if (span.endSec <= span.startSec || span.endSec > source.durationSec ||
          span.cues.some(c => c.endSec <= c.startSec || c.startSec < span.startSec || c.endSec > span.endSec)) {
        throw new Error("Invalid authorized caption coverage.");
      }
    }
  }

  const grant = (id: string) => {
    const found = grants.get(id);
    return found && Date.parse(found.permittedUntil) > now().getTime() ? found : undefined;
  };
  const cache = new Map<string, { found: Discovered; until: number }>();
  const limiter = new NativeJobLimiter(4);
  const lookup = (id: string, signal: AbortSignal) => limiter.run(async () => {
    const allowed = grant(id);
    if (!allowed) return null;
    const previous = cache.get(id);
    const ms = now().getTime();
    if (previous && previous.until > ms) return previous.found;
    const parsed = discoveredSchema.safeParse(await discover(id, signal));
    signal.throwIfAborted();
    if (!parsed.success || !grant(id) || parsed.data.id !== id ||
        Math.abs(parsed.data.duration - allowed.durationSec) > 1 ||
        new URL(parsed.data.thumbnail).protocol !== "https:") return null;
    // The schema strips all resolved CDN URLs and headers from the cache.
    cache.set(id, { found: parsed.data, until: ms + 30_000 });
    return parsed.data;
  }, signal);
  const stagedYouTube: StagedYouTubeIngest = {
    permission: { isVideoPermitted: async id => Boolean(grant(id)) },
    metadata: { inspectUrl: async (url): Promise<YouTubeMetadataResult> => {
      const id = extractYouTubeVideoId(url);
      const allowed = id ? grant(id) : undefined;
      if (!id || !allowed) return { ok: false, code: "not_permitted", reason: "This source is not approved for acquisition. Upload the original to continue." };
      let found = null;
      try { found = await lookup(id, AbortSignal.timeout(15_000)); }
      catch (error) {
        // Classify bounded stderr locally; do not disclose provider URLs or tokens.
        const failure = classifyDiscoveryFailure(error);
        return { ok: false, code: failure.code, reason: failure.message };
      }
      return found ? { ok: true, videoId: id, title: found.title, thumbnailUrl: found.thumbnail, durationSec: allowed.durationSec }
        : { ok: false, code: "metadata_unavailable", reason: "YouTube discovery could not verify an eligible public source." };
    } },
    captions: { getCaptions: async ({ videoId: id, language: requested, signal }) => {
      signal?.throwIfAborted();
      const tracks = grant(id)?.captions;
      return (requested === "auto" ? tracks?.[0] : tracks?.find(t => sameLanguage(t.language, requested))) ?? null;
    } }
  };
  const playlistCache = new Map<string, { index: ReturnType<typeof parseVodHlsIndex>; until: number }>();
  async function openPlaylist(url: URL, independent: boolean, signal: AbortSignal) {
    const key = `${url.href}:${independent}`;
    const last = playlistCache.get(key);
    if (last && last.until > now().getTime()) return last.index;
    const response = await fetch(url, { redirect: "error", signal });
    const type = response.headers.get("content-type")?.split(";")[0]?.toLowerCase();
    const length = Number(response.headers.get("content-length"));
    // This is an index, never open a playable representation as a manifest.
    if (response.status !== 200 || !response.body ||
        !["application/vnd.apple.mpegurl", "application/x-mpegurl", "audio/mpegurl"].includes(type ?? "") ||
        !Number.isSafeInteger(length) || length <= 0 || length > 1024 ** 2) {
      await response.body?.cancel();
      throw new Error("No bounded HLS index was available.");
    }
    const reader = response.body.getReader();
    let bytes = 0;
    const chunks: Uint8Array[] = [];
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        bytes += item.value.length;
        if (bytes > 1024 ** 2) throw new Error("HLS index exceeds its limit.");
        chunks.push(item.value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    const index = parseVodHlsIndex(Buffer.concat(chunks).toString("utf8"), url, allowYouTubeSegmentOrigin, independent);
    // Strict cap; callers cannot introduce arbitrary keys beyond the configured protected catalog.
    if (playlistCache.size >= 32) playlistCache.delete(playlistCache.keys().next().value!);
    playlistCache.set(key, { index, until: now().getTime() + 30_000 });
    return index;
  }
  async function partSize(url: URL, signal: AbortSignal) {
    if (!allowYouTubeSegmentOrigin(url)) throw new Error("Unapproved indexed object.");
    const response = await fetch(url, { method: "HEAD", redirect: "error", signal, headers: { "Accept-Encoding": "identity" } });
    if (response.status !== 200 || (response.headers.has("content-encoding") &&
        response.headers.get("content-encoding") !== "identity")) throw new Error("Could not verify object size.");
    return Number(response.headers.get("content-length"));
  }
  const mp4Cache = new Map<string, { index: ReturnType<typeof parseMp4Sidx>; until: number }>();
  async function indexedMp4(config: z.infer<typeof mp4IndexInput>, startSec: number, endSec: number, sourceDurationSec: number, signal: AbortSignal) {
    const key = JSON.stringify([config.url, config.etag, config.objectLength, config.index]);
    const previous = mp4Cache.get(key);
    let index = previous && previous.until > now().getTime() ? previous.index : undefined;
    const { offset, length } = config.index;
    if (!index) {
      if (offset > config.objectLength - length) throw new Error("Invalid MP4 index range.");
      const end = offset + length - 1;
      const range = `bytes ${offset}-${end}/${config.objectLength}`;
      const response = await fetch(config.url, { redirect: "error", signal, headers: {
        Range: `bytes=${offset}-${end}`, "If-Match": config.etag, "Accept-Encoding": "identity"
      } });
      if (response.status !== 206 || !response.body || response.headers.get("content-range") !== range ||
          response.headers.get("content-length") !== String(length) || response.headers.get("etag") !== config.etag ||
          (response.headers.has("content-encoding") && response.headers.get("content-encoding") !== "identity")) {
        await response.body?.cancel();
        throw new Error("The publisher did not return the exact immutable MP4 index.");
      }
      let bytes = 0;
      const chunks: Uint8Array[] = [];
      const reader = response.body.getReader();
      try {
        for (;;) {
          const item = await reader.read();
          if (item.done) break;
          bytes += item.value.length;
          if (bytes > length) throw new Error("The MP4 index exceeded its declared byte budget.");
          chunks.push(item.value);
        }
      } finally { await reader.cancel().catch(() => {}); }
      if (bytes !== length) throw new Error("Incomplete MP4 index.");
      index = parseMp4Sidx(Buffer.concat(chunks), offset, config.objectLength);
      if (mp4Cache.size >= 32) mp4Cache.delete(mp4Cache.keys().next().value!);
      mp4Cache.set(key, { index, until: now().getTime() + 30_000 });
    }
    if (index.references[0]!.startUnits / index.timeScale > 0.15 ||
        Math.abs(index.references.at(-1)!.endUnits / index.timeScale - sourceDurationSec) > 1) {
      throw new Error("The MP4 index does not cover the verified source timeline.");
    }
    const selected = selectMp4SidxWindow(index, { initialization: config.initialization, startSec, endSec,
      maxInputBytes: 64 * 1024 ** 2, maxPrerollSec: 6, maxPostrollSec: 6, maxWindowSeconds: 180 });
    if (!selected) throw new Error("The selected MP4 interval has no bounded random-access window.");
    const { url, objectLength, etag } = config;
    return { startSec: selected.startSec, endSec: selected.endSec,
      range: { url, offset: 0, length: selected.totalBytes, objectLength, inputFormat: "mov" as const,
        timelineStartSec: selected.startSec, verifyFragmentedInitialization: true as const, parts: [selected.initialization, selected.media].map(p => ({ ...p, url, objectLength, etag })) } };
  }
  const youtubeMomentProvider: YouTubeMomentProvider = {
    async resolveFormats({ videoId: id, startSec, endSec, desiredResolution, signal }) {
      const discovered = await lookup(id, signal);
      const allowed = grant(id);
      if (!discovered || !allowed) return null;
      const formats: YouTubeMomentFormat[] = [];
      for (const track of allowed.tracks) {
        if (desiredResolution && track.kind === "video" && !matchesResolution(track.width, track.height, desiredResolution)) continue;
        const found = discovered.formats.find(f => !f.has_drm && (track.kind === "video"
          ? f.acodec === "none" && mediaCodec(f.vcodec) === track.codec && f.width === track.width && f.height === track.height
          : f.vcodec === "none" && mediaCodec(f.acodec) === track.codec && sameLanguage(f.language, track.language)));
        if (!found) continue;
        let covering: YouTubeMomentFormat["windows"] =
          (track.windows ?? []).filter(w => w.startSec <= startSec && w.endSec >= endSec);
        if (track.playlist) {
          try {
            const index = await openPlaylist(new URL(track.playlist.url), track.playlist.independentSegments === true, signal);
            if (Math.abs(index.durationSec - allowed.durationSec) > 1) continue;
            covering = [await resolveHlsVideoWindow(index, { startSec, endSec }, url => partSize(url, signal))];
          } catch { signal.throwIfAborted(); continue; }
        }
        if (track.dashTimeline) {
          try {
            const { initializationUrl, durationSec, segments } = track.dashTimeline;
            covering = [await resolveHlsVideoWindow({ initialization: { url: initializationUrl }, durationSec, segments },
              { startSec, endSec }, url => partSize(url, signal))];
          } catch { signal.throwIfAborted(); continue; }
        }
        if (track.mp4Index) {
          try { covering = [await indexedMp4(track.mp4Index, startSec, endSec, allowed.durationSec, signal)]; }
          catch { signal.throwIfAborted(); continue; }
        }
        covering = covering.map(w => ({ ...w, range: { ...w.range, expectedCodec: track.codec === "avc" ? "h264" as const : track.codec } }));
        if (covering.length) formats.push(track.kind === "video"
          ? { id: found.format_id, kind: "video", width: track.width, height: track.height, windows: covering }
          : { id: found.format_id, kind: "audio", language: track.language, isDefault: track.isDefault, windows: covering });
      }
      return { videoId: id, formats };
    }
  };
  const youtubeAudioProvider: YouTubeAudioProvider = {
    async listAudio({ videoId: id, language: requested, signal }) {
      const found = await lookup(id, signal);
      if (!found) return [];
      return (grant(id)?.audioExcerpts ?? []).flatMap((track, index) =>
        found.formats.some(f => !f.has_drm && f.vcodec === "none" && mediaCodec(f.acodec) === track.codec && sameLanguage(f.language, track.language)) &&
        (requested === "auto" || sameLanguage(track.language, requested)) ? [{
          id: String(index), kind: "audio", container: track.codec === "aac" ? "m4a" : "webm",
          bitrateKbps: track.bitrateKbps, seekable: true, language: requested === "auto" ? track.language : requested
        }] : []);
    },
    async openAudio({ videoId: id, representationId, startSec, endSec, maxBytes, signal }) {
      const track = /^\d{1,2}$/u.test(representationId) ? grant(id)?.audioExcerpts?.[Number(representationId)] : undefined;
      const found = track?.windows.find(w => w.startSec === startSec && w.endSec === endSec);
      if (!found) throw new Error("No authorized, exactly indexed audio interval. Upload the original to continue.");
      const acquired = await openIndexedAudio(found.range, maxBytes, signal, allowYouTubeSegmentOrigin);
      return { body: acquired.body, startSec, endSec };
    }
  };
  return { stagedYouTube, youtubeMomentProvider, youtubeAudioProvider, allowYouTubeSegmentOrigin };
}

/** The trusted publisher licenses, normalizes and indexes media; yt-dlp only discovers public tracks. */
export async function loadAuthorizedYouTubeProvider(path: string, ytDlp: string, deno: string, shutdown: AbortSignal) {
  if (![path, ytDlp, deno].every(isAbsolute)) throw new Error("Authorized acquisition paths must be absolute.");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let raw: unknown;
  try {
    const info = await file.stat();
    if (!info.isFile() || (info.mode & 0o022) !== 0 || info.size <= 0 || info.size > maxIndexBytes) {
      throw new Error("The acquisition catalog must be a small regular file, not group/world-writable.");
    }
    const buffer = Buffer.alloc(info.size + 1);
    const result = await file.read(buffer, 0, buffer.length, 0);
    if (result.bytesRead !== info.size) throw new Error("The acquisition catalog changed during startup.");
    raw = JSON.parse(buffer.subarray(0, info.size).toString("utf8"));
  } finally { await file.close(); }
  const signal = AbortSignal.any([shutdown, AbortSignal.timeout(5000)]);
  await Promise.all([ytDlp, deno].map(bin => runLockedMediaCommand(bin, ["--version"], { signal, maxBuffer: 4096 })));
  return createAuthorizedYouTubeProvider(raw, async (id, requestSignal) => {
    if (!videoId.safeParse(id).success) throw new Error("Invalid discovery target.");
    const { stdout } = await exec(ytDlp, [
      "--ignore-config", "--no-playlist", "--skip-download", "--dump-single-json", "--no-cache-dir",
      "--no-js-runtimes", "--js-runtimes", `deno:${deno}`, "--socket-timeout", "6", "--retries", "0",
      "--", `https://www.youtube.com/watch?v=${id}`
    ], { signal: AbortSignal.any([requestSignal, shutdown, AbortSignal.timeout(14_000)]), maxBuffer: maxIndexBytes });
    return JSON.parse(stdout);
  });
}
