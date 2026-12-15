import { z } from "zod";
import { parseStaticDashMpd } from "./static-dash-mpd.js";
import { createAuthorizedYouTubeProvider } from "./authorized-youtube-provider.js";
import type { StagedYouTubeIngest, YouTubeMetadataResult } from "./ports.js";
import type { YouTubeAudioProvider, YouTubeMomentProvider } from "./node-source-media.js";

const maxDescriptorBytes = 1024 * 1024;
const keyPattern = /^[\w-]{11}$/u;
const codecNames: Record<string, string> = { av1: "av1", avc: "h264", vp9: "vp9", aac: "aac", opus: "opus" };
const feedSchema = z.object({
  videoId: z.string().regex(keyPattern), title: z.string().trim().min(1).max(255),
  thumbnailUrl: z.url(), durationSec: z.number().int().min(1).max(86400),
  permittedUntil: z.iso.datetime(), commercialClipRights: z.literal(true),
  mpdUrl: z.url().optional(),
  audioLanguage: z.string().min(2).max(40).optional(),
  tracks: z.array(z.object({
    kind: z.enum(["video", "audio"]), codec: z.enum(["av1", "avc", "vp9", "aac", "opus"]),
    width: z.number().int().optional(), height: z.number().int().optional(), language: z.string().optional()
  }).passthrough()).min(2).max(32).optional(),
  captions: z.array(z.unknown()).default([]),
  audioExcerpts: z.array(z.unknown()).optional()
});

async function readPublisherText(url: URL, signal: AbortSignal, mime: string): Promise<string> {
  const resp = await fetch(url, { redirect: "error", signal, headers: { Accept: mime } });
  const length = Number(resp.headers.get("content-length"));
  if (resp.status !== 200 || !resp.body || !resp.headers.get("content-type")?.startsWith(mime) ||
      !Number.isSafeInteger(length) || length <= 0 || length > maxDescriptorBytes) {
    await resp.body?.cancel();
    throw new Error("Publisher did not return a bounded source descriptor.");
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      bytes += item.value.length;
      if (bytes > maxDescriptorBytes) throw new Error("Publisher descriptor exceeds its size limit.");
      chunks.push(item.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString("utf8");
}

async function readPublisherJson(url: URL, signal: AbortSignal): Promise<unknown> {
  return JSON.parse(await readPublisherText(url, signal, "application/json"));
}

function codecsToCanonical(codec: string): PublisherTrack["codec"] | undefined {
  if (/^av01(?:\.|$)/u.test(codec)) return "av1";
  if (/^avc[13](?:\.|$)/u.test(codec)) return "avc";
  if (/^vp0?9(?:\.|$)/u.test(codec)) return "vp9";
  if (/^mp4a\.40\./u.test(codec)) return "aac";
  if (codec === "opus") return "opus";
}

type Descriptor = z.infer<typeof feedSchema>;
type PublisherTrack = NonNullable<Descriptor["tracks"]>[number];

async function derivePublisherDash(body: Descriptor, base: URL, signal: AbortSignal): Promise<PublisherTrack[]> {
  if (!body.mpdUrl) return [];
  const manifestUrl = new URL(body.mpdUrl);
  const allowed = (url: URL) => url.origin === base.origin && !url.username && !url.password && !url.hash;
  if (!allowed(manifestUrl)) throw new Error("Publisher DASH manifest is outside the trusted origin.");
  const manifest = parseStaticDashMpd(await readPublisherText(manifestUrl, signal, "application/dash+xml"),
    { manifestUrl: manifestUrl.href, allowImmutableUrl: allowed });
  if (Math.abs(manifest.durationSec - body.durationSec) > 1) throw new Error("Publisher DASH duration mismatch.");
  const result: PublisherTrack[] = [];
  for (const representation of manifest.representations.slice(0, 32)) {
    signal.throwIfAborted();
    const { access, kind, width, height } = representation;
    const codec = codecsToCanonical(representation.codec);
    const language = representation.language ?? body.audioLanguage;
    if (!codec || representation.inputFormat !== "mov" || (kind === "audio" && !language)) continue;
    const prototype = { kind, codec, width, height, language };
    if (access.kind === "segment_template") {
      result.push({ ...prototype, dashTimeline: { initializationUrl: access.initializationUrl,
        durationSec: manifest.durationSec, segments: access.segments } });
      continue;
    }
    if (access.indexKind !== "sidx") continue;
    // Metadata only: no body is received or 4K video selected at admission.
    const response = await fetch(access.mediaUrl, { method: "HEAD", redirect: "error", signal,
      headers: { "Accept-Encoding": "identity" } });
    const etag = response.headers.get("etag");
    const objectLength = Number(response.headers.get("content-length"));
    if (response.status !== 200 || !etag || !/^"[^"\r\n]+"$/u.test(etag) ||
        !Number.isSafeInteger(objectLength) || objectLength <= 0 ||
        access.index.offset + access.index.length > objectLength) continue;
    result.push({ ...prototype, mp4Index: { url: access.mediaUrl, objectLength, etag,
      initialization: access.initialization, index: access.index } });
  }
  return result;
}

function youtubeLinkId(url: URL): string {
  if (url.port) return "";
  if (url.hostname === "youtu.be") {
    return /^\/([\w-]{11})\/?$/u.exec(url.pathname)?.[1] ?? "";
  }
  if (!["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)) return "";
  if (url.pathname === "/watch") {
    const ids = url.searchParams.getAll("v");
    return ids.length === 1 ? (ids[0] ?? "") : "";
  }
  return /^\/(?:shorts|live)\/([\w-]{11})\/?$/u.exec(url.pathname)?.[1] ?? "";
}

/** An operator trusts a publisher namespace, not a list of individual video identifiers. */
export function createTrustedPublisher(options: { descriptorBase: string; shutdownSignal?: AbortSignal },
  read = readPublisherJson, now = () => new Date()) {
  const base = new URL(options.descriptorBase);
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash ||
      !/^\/(?:[A-Za-z0-9_-]+\/)+$/u.test(base.pathname)) {
    throw new Error("Publisher descriptor base must be an exact HTTPS directory.");
  }
  const sourceUrl = (id: string) => new URL(`${id}.json`, base);
  const resolveSourceUrl = (url: URL) => {
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (url.origin === base.origin && !url.search && !url.hash && url.pathname.startsWith(base.pathname)) {
      const file = url.pathname.slice(base.pathname.length);
      const id = file.endsWith(".json") ? file.slice(0, -5) : "";
      if (keyPattern.test(id)) return { videoId: id, canonicalUrl: sourceUrl(id).href };
    }
    const id = youtubeLinkId(url);
    return keyPattern.test(id) ? { videoId: id, canonicalUrl: sourceUrl(id).href } : null;
  };
  type Entry = { provider: ReturnType<typeof createAuthorizedYouTubeProvider>; expires: number };
  const cache = new Map<string, Promise<Entry | null>>();
  const load = async (id: string) => {
    if (!keyPattern.test(id)) return null;
    const at = now().getTime();
    const current = cache.get(id);
    if (current) {
      const found = await current;
      if (found && found.expires > at) return found.provider;
      if (cache.get(id) === current) cache.delete(id);
    }
    if (cache.size >= 16) return null;
    const run = (async () => {
      try {
        const signal = AbortSignal.any([AbortSignal.timeout(6000), ...(options.shutdownSignal ? [options.shutdownSignal] : [])]);
        const body = feedSchema.parse(await read(sourceUrl(id), signal));
        const expires = Date.parse(body.permittedUntil);
        const image = new URL(body.thumbnailUrl);
        if (body.videoId !== id || expires <= now().getTime() || image.protocol !== "https:" || image.origin !== base.origin) return null;
        if (Boolean(body.tracks) === Boolean(body.mpdUrl)) return null;
        const tracks = body.tracks ?? await derivePublisherDash(body, base, signal);
        if (!tracks.some(track => track.kind === "audio") || !tracks.some(track => track.kind === "video")) return null;
        const provider = createAuthorizedYouTubeProvider({ origins: [base.origin], sources: [{ ...body, tracks }] }, async () => ({
          id, availability: "public", duration: body.durationSec, title: body.title, thumbnail: body.thumbnailUrl,
          formats: tracks.map((track, index) => ({
            format_id: String(index), width: track.width, height: track.height, language: track.language,
            vcodec: track.kind === "video" ? codecNames[track.codec] : "none",
            acodec: track.kind === "audio" ? codecNames[track.codec] : "none"
          }))
        }), now);
        return { provider, expires: Math.min(expires, now().getTime() + 15_000) };
      } catch { return null; }
    })();
    cache.set(id, run);
    const found = await run;
    if (!found && cache.get(id) === run) cache.delete(id);
    else if (found) {
      const timer = setTimeout(() => { if (cache.get(id) === run) cache.delete(id); }, Math.max(0, found.expires - now().getTime()));
      timer.unref();
    }
    return found?.provider ?? null;
  };
  const stagedYouTube: StagedYouTubeIngest = {
    resolveSourceUrl,
    permission: { isVideoPermitted: async id => Boolean(await load(id)) },
    metadata: { inspectUrl: async url => {
      const ref = URL.canParse(url) ? resolveSourceUrl(new URL(url)) : null;
      if (!ref) return { ok: false, code: "invalid_url", reason: "Enter a YouTube link or a supported publisher source URL." } satisfies YouTubeMetadataResult;
      const provider = await load(ref.videoId);
      return provider
        ? provider.stagedYouTube.metadata.inspectUrl(`https://www.youtube.com/watch?v=${ref.videoId}`)
        : { ok: false, code: "not_permitted", reason: "No authorized publisher original was found for this video. Upload the original to continue." };
    } },
    captions: { getCaptions: async input =>
      (await load(input.videoId))?.stagedYouTube.captions?.getCaptions(input) ?? null }
  };
  const youtubeMomentProvider: YouTubeMomentProvider = {
    async resolveFormats(input) { return (await load(input.videoId))?.youtubeMomentProvider.resolveFormats(input) ?? null; }
  };
  const youtubeAudioProvider: YouTubeAudioProvider = {
    async listAudio(input) { return (await load(input.videoId))?.youtubeAudioProvider.listAudio(input) ?? []; },
    async openAudio(input) {
      const provider = await load(input.videoId);
      if (!provider) throw new Error("Publisher approval is no longer available.");
      return provider.youtubeAudioProvider.openAudio(input);
    }
  };
  return { stagedYouTube, youtubeMomentProvider, youtubeAudioProvider,
    allowYouTubeSegmentOrigin: (url: URL) => url.origin === base.origin && !url.username && !url.password && !url.hash };
}
