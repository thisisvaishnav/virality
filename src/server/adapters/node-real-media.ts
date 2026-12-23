import type { AppInstance, AppOverrides } from "../app.js";
import type { PgSql } from "../db/pg-client.js";
import type { Clock, StagedYouTubeIngest, YouTubeMetadataPort, YouTubeSectionFetcher } from "./ports.js";
import {
  createNodeYouTubeMomentSource, FileSourceMediaStorage, NodeMediaUploadAdapter, NodeYouTubeAudioAdapter,
  type YouTubeAudioProvider, type YouTubeMomentProvider
} from "./node-source-media.js";
import { makeAuthorizedYouTubeSourceLookup, makeNodeSourceResolver } from "./node-source-resolver.js";
import { NodeMediaAnalysisAdapter, type SpeechToTextPort } from "./node-media-analysis.js";
import { nativeFfmpegThreads, NodeClipRenderAdapter } from "./node-clip-render.js";
import { defaultRenderScratchRoot, reapRenderScratch } from "./native-render-files.js";
import { SegmentError } from "./node-youtube-segment.js";
import { makeNodeStoredMomentPreview, makeNodeYouTubePreview } from "./node-youtube-preview.js";
import { makeNodeSourceReferenceFrame } from "./node-source-reference-frame.js";
import { NativeJobLimiter } from "./native-job-limiter.js";

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function assertLocalNodeMediaEnvironment(
  databaseUrl: string,
  supabaseUrl: string,
  appUrl: string
): void {
  function requireLoopback(value: string, name: string, protocols: readonly string[]): URL {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`Local Node media mode requires a loopback ${name}.`);
    }
    if (!loopbackHosts.has(url.hostname) || !protocols.includes(url.protocol)) {
      throw new Error(`Local Node media mode requires a loopback ${name}.`);
    }
    return url;
  }

  const database = requireLoopback(databaseUrl, "DATABASE_URL", ["postgres:", "postgresql:"]);
  if (database.searchParams.has("host")) throw new Error("Local Node media mode does not allow a DATABASE_URL host override.");
  if (supabaseUrl) requireLoopback(supabaseUrl, "SUPABASE_URL", ["http:", "https:"]);
  requireLoopback(appUrl, "APP_URL", ["http:", "https:"]);
}

interface NodeMediaOptions {
  publisherCanary?: import("./hosted-publisher-canary.js").PublisherCanaryScope;
  rootDir: string;
  clock?: Clock;
  speechToText?: SpeechToTextPort;
  stagedYouTube?: StagedYouTubeIngest;
  youtubeMetadata?: YouTubeMetadataPort;
  youtubeSectionFetch?: YouTubeSectionFetcher;
  youtubeAudioProvider?: YouTubeAudioProvider;
  youtubeMomentProvider?: YouTubeMomentProvider;
  allowYouTubeSegmentOrigin?: (url: URL) => boolean;
  segmentTempRoot?: string;
  audioTempRoot?: string;
  allow8k?: boolean;
  allow4kExport?: boolean;
  maxConcurrent4k?: number;
  maxMediaRequests?: 1 | 2;
  ffmpegThreads?: number;
  recordYouTubeTransfer?: (measurement: {
    resolution: number; intervalSec: number; elapsedMs: number; mediaBytes: number; socketBytes: number; outcome: string
  }) => void;
  host4kRoot?: string;
  renderScratchRoot?: string;
  originalUploadMaxBytes?: number;
  shutdownSignal?: AbortSignal;
}

export function makeNodeMediaAdapters(pg: PgSql, options: NodeMediaOptions) {
  const storage = new FileSourceMediaStorage(options.rootDir);
  const mediaUpload = new NodeMediaUploadAdapter(storage, {
    maxOriginalBytes: options.originalUploadMaxBytes, shutdownSignal: options.shutdownSignal
  });
  if (options.youtubeMetadata && !options.stagedYouTube?.publicSections && (!options.youtubeMetadata.acquireMedia || options.stagedYouTube)) {
    throw new Error("Select one complete YouTube media provider per worker.");
  }
  const resolveSource = makeNodeSourceResolver(pg, storage, () => options.clock?.now() ?? new Date(),
    options.youtubeMetadata?.acquireMedia ? { isVideoPermitted: async () => true } : undefined);
  const analysis = new NodeMediaAnalysisAdapter({ resolveSource, speechToText: options.speechToText });
  const lowConcurrency = Boolean(options.allow8k || options.allow4kExport);
  const resolveAuthorizedSource = options.stagedYouTube
    ? makeAuthorizedYouTubeSourceLookup(pg, options.stagedYouTube.permission, () => options.clock?.now() ?? new Date(), options.publisherCanary?.allowsAccount)
    : undefined;
  const acquisition = resolveAuthorizedSource && options.youtubeMomentProvider && options.allowYouTubeSegmentOrigin
    ? createNodeYouTubeMomentSource({
      provider: options.youtubeMomentProvider, retryInterrupted: true,
      maxConcurrentRequests: options.maxMediaRequests,
      tempRoot: options.segmentTempRoot,
      shutdownSignal: options.shutdownSignal,
      allowOrigin: options.allowYouTubeSegmentOrigin,
      resolveAuthorizedSource
    })
    : undefined;
  const youtubeMoments: typeof acquisition = acquisition && (async input => {
    if (!options.recordYouTubeTransfer) return acquisition(input);
    const started = performance.now();
    const record = (outcome: string, mediaBytes: number, socketBytes: number) => {
      try { options.recordYouTubeTransfer?.({ resolution: input.desiredResolution ?? 1080,
        intervalSec: input.endSec - input.startSec, elapsedMs: Math.round(performance.now() - started),
        mediaBytes, socketBytes, outcome }); } catch { /* Metrics must not decide job state. */ }
    };
    try {
      const result = await acquisition(input);
      record("verified", result.incomingBytes, result.socketBytes);
      return result;
    } catch (error) {
      if (error instanceof SegmentError) record(error.code, error.incomingBytes, error.socketBytes);
      throw error;
    }
  });
  const sections: YouTubeSectionFetcher | undefined = options.youtubeSectionFetch && resolveAuthorizedSource
    ? async input => {
      const before = await resolveAuthorizedSource(input);
      if (before?.videoId !== input.videoId || input.endSec > before.durationSec) throw new Error("YouTube source access is unavailable.");
      const segment = await options.youtubeSectionFetch!(input);
      try {
        const after = await resolveAuthorizedSource(input);
        if (after?.videoId !== input.videoId) throw new Error("YouTube source access expired.");
        return segment;
      } catch (error) { await segment.dispose(); throw error; }
    } : youtubeMoments;
  const ffmpegThreads = nativeFfmpegThreads(options.ffmpegThreads?.toString());
  const scratchRoot = options.renderScratchRoot ?? options.segmentTempRoot ?? defaultRenderScratchRoot;
  const renderer = new NodeClipRenderAdapter({
    scratchRoot, ffmpegThreads, maxConcurrent4k: options.maxConcurrent4k, host4kRoot: options.host4kRoot,
    resolveSource, allow8k: options.allow8k, allow4kExport: options.allow4kExport, shutdownSignal: options.shutdownSignal,
    youtube: sections && resolveAuthorizedSource ? {
      authorize: async (access) => (await resolveAuthorizedSource(access))?.videoId === access.videoId,
      fetch: ({ resolution, ...input }) => sections({
        ...input, desiredResolution: resolution === "2160p" ? 2160 : resolution === "720p" ? 720 : 1080
      })
    } : undefined,
    maxConcurrent: lowConcurrency ? 1 : 2
  });
  const nativeBudget = lowConcurrency ? new NativeJobLimiter() : null;
  const previewBudget = nativeBudget ?? new NativeJobLimiter(4);
  const preview = sections ? makeNodeYouTubePreview({
    youtubeMoments: sections, timeoutMs: options.youtubeSectionFetch ? 90_000 : undefined, scratchRoot, ffmpegThreads, limiter: previewBudget,
    shutdownSignal: options.shutdownSignal
  }) : undefined;
  const transcribeExcerpt = options.speechToText?.transcribeExcerpt?.bind(options.speechToText);
  const audio = options.stagedYouTube && options.youtubeAudioProvider && transcribeExcerpt
    ? new NodeYouTubeAudioAdapter(options.youtubeAudioProvider, { transcribeExcerpt }, {
      tempRoot: options.audioTempRoot, shutdownSignal: options.shutdownSignal
    })
    : undefined;
  const overrides = {
    mediaGenerationAvailable: true,
    youtubeGenerationAvailable: options.youtubeMetadata ? undefined : false,
    youtubeMetadata: options.youtubeMetadata,
    stagedYouTube: options.stagedYouTube ? {
      ...options.stagedYouTube,
      audio: (audio ?? options.stagedYouTube.audio) && nativeBudget ? {
        transcribe: (input) => nativeBudget.run(() => (audio ?? options.stagedYouTube!.audio!).transcribe(input), input.signal)
      } : audio ?? options.stagedYouTube.audio
    } : undefined,
    allowFixtureIntegrations: false,
    mediaUpload,
    sourceFrame: makeNodeSourceReferenceFrame({
      resolveSource, youtubeMoments: sections, resolveAuthorizedSource, timeoutMs: options.youtubeSectionFetch ? 90_000 : undefined, scratchRoot, ffmpegThreads,
      limiter: previewBudget, shutdownSignal: options.shutdownSignal
    }),
    transcriptionScoring: nativeBudget ? {
      supportsYouTubeTranscripts: analysis.supportsYouTubeTranscripts,
      analyze: (input) => nativeBudget.run(() => analysis.analyze(input), input.signal)
    } : analysis,
    render: {
      previewYouTubeMoment: preview,
      previewStoredMoment: makeNodeStoredMomentPreview({ resolveSource, scratchRoot, ffmpegThreads, limiter: previewBudget,
        shutdownSignal: options.shutdownSignal }),
      supports4k: renderer.supports4k,
      authorizeYouTubeSource: renderer.authorizeYouTubeSource,
      renderClip: (input) => !nativeBudget || input.resolution === "2160p" ? renderer.renderClip(input)
        : nativeBudget.run(() => renderer.renderClip(input), input.signal).catch(() =>
          ({ ok: false, reason: "The native media worker is busy." } as const))
    }
  } satisfies AppOverrides;
  return { overrides, storage, youtubeMoments, reapRenderScratch: () => reapRenderScratch(scratchRoot) };
}

/** Eventual cleanup for expired objects, deleted Workspaces and failed ingests. */
export async function reconcileNodeSourceStorage(
  instance: AppInstance,
  pg: PgSql,
  storage: FileSourceMediaStorage,
  now: Date
): Promise<void> {
  await instance.services.trial.syncExpiry();
  await instance.services.source.purgeInactiveMedia();
  // Do not leave a real MP4 or its captions behind after its download deadline.
  await pg`
    WITH expired AS (
      SELECT id FROM clips WHERE retention_expires_at <= ${now.toISOString()}::timestamptz
        AND (media_bytes IS NOT NULL OR vtt_content IS NOT NULL)
      ORDER BY retention_expires_at, id LIMIT 100 FOR UPDATE SKIP LOCKED
    )
    UPDATE clips
    SET media_bytes = NULL, media_url = NULL, vtt_content = NULL, caption_cues = '[]'::jsonb,
        render_status = 'failed', render_error = 'Clip media expired.'
    WHERE id IN (SELECT id FROM expired)
  `;
  // Fresh uploads can be written before their source transaction commits.
  const candidates = await storage.listOlderThan(new Date(now.getTime() - 30 * 60_000));
  for (let offset = 0; offset < candidates.length; offset += 250) {
    const batch = candidates.slice(offset, offset + 250);
    const rows = await pg<Array<{ file_path: string }>>`
      SELECT file_path FROM sources WHERE file_path = ANY(${batch}::text[])
    `;
    const referenced = new Set(rows.map((row) => row.file_path));
    for (const key of batch) if (!referenced.has(key)) await storage.remove(key);
  }
}
