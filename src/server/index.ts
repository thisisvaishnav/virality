import { serve } from "@hono/node-server";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { assertLocalNodeMediaEnvironment, makeNodeMediaAdapters, reconcileNodeSourceStorage } from "./adapters/node-real-media.js";
import { nativeOriginalUploadBytes, ORIGINAL_UPLOAD_TIMEOUT_MS } from "./adapters/node-source-media.js";
import { createLocalSpeechToText, LocalWhisperAdapter } from "./adapters/node-whisper.js";
import { createApp } from "./app.js";
import { createPublisherCanaryScope, getHostedPublisherCanary } from "./adapters/hosted-publisher-canary.js";
import { createTrustedPublisher } from "./adapters/trusted-publisher.js";
import { loadAuthorizedYouTubeProvider } from "./adapters/authorized-youtube-provider.js";
import { AuthenticatedYouTubeSections } from "./adapters/node-youtube-sections.js";
import type { YouTubeMetadataPort } from "./adapters/ports.js";
import { NodeYouTubeMetadataAdapter } from "./adapters/node-youtube-import.js";
import { FileSourceMediaStorage } from "./adapters/node-source-media.js";
import { isAbsolute } from "node:path";
import { nativeFfmpegThreads } from "./adapters/node-clip-render.js";
import { getHostedNativeConfig } from "./adapters/hosted-native-config.js";
import { native4kConcurrency } from "./adapters/native-render-files.js";
import { acquireNativeWorkerLease } from "./adapters/native-worker-lease.js";
import { getAppUrl, getDatabaseUrl, getDatabaseSchema, getSupabasePublicConfig, loadDotEnv } from "./db/env.js";
import { createPgClient } from "./db/pg-client.js";

loadDotEnv();

const port = Number(process.env.PORT ?? "3000");
const mode = process.env.VIRALITY_MEDIA_MODE ?? "stub";
if (mode !== "stub" && mode !== "node" && mode !== "hosted" && mode !== "staging") {
  throw new Error("VIRALITY_MEDIA_MODE must be stub, node, staging or hosted in the Node app.");
}
if ((mode === "node" || mode === "staging") && process.env.NODE_ENV === "production") {
  throw new Error("Node staging modes cannot be enabled in production.");
}
if (mode === "staging" && process.env.NODE_ENV !== "staging") {
  throw new Error("Hosted staging requires NODE_ENV=staging.");
}
const databaseUrl = getDatabaseUrl();
const hostedEnv = mode === "staging" ? { ...process.env, NODE_ENV: "production" } : process.env;
const hosted = mode === "hosted" || mode === "staging" ? await getHostedNativeConfig(hostedEnv, databaseUrl) : undefined;
const lifetime = new AbortController();
let speechToText: LocalWhisperAdapter | undefined;
if (mode !== "stub") {
  if (!hosted) assertLocalNodeMediaEnvironment(databaseUrl, getSupabasePublicConfig().url, getAppUrl());
  const adapter = await createLocalSpeechToText(process.env, console.info, lifetime.signal);
  if (!(adapter instanceof LocalWhisperAdapter)) throw new Error("Local Node media mode requires Whisper and a readable model.");
  const exec = promisify(execFile);
  try {
    await Promise.all(["ffmpeg", "ffprobe", ...(process.platform === "linux" ? ["flock"] : [])].map((name) => exec(name, [name === "flock" ? "--version" : "-version"], {
      timeout: 5_000, maxBuffer: 64 * 1024
    })));
  } catch {
    throw new Error("Native media mode needs FFmpeg, ffprobe, and Linux flock on PATH.");
  }
  speechToText = adapter;
}
const originalUploadMaxBytes = speechToText
  ? nativeOriginalUploadBytes(process.env.VIRALITY_ORIGINAL_UPLOAD_MAX_BYTES)
  : undefined;
const catalog = process.env.VIRALITY_AUTHORIZED_YOUTUBE_CATALOG;
const publisherBase = process.env.VIRALITY_PUBLISHER_DESCRIPTOR_BASE;
const canary = getHostedPublisherCanary(mode, process.env);
if (catalog && publisherBase) throw new Error("Select one authorized source provider per worker.");
if ((catalog || publisherBase) && !canary && mode !== "staging" && mode !== "node") {
  throw new Error("The authorized YouTube catalog is limited to native staging.");
}
const authorizedYouTube = catalog ? await loadAuthorizedYouTubeProvider(
  catalog, process.env.VIRALITY_YTDLP_BIN ?? "", process.env.VIRALITY_DENO_BIN ?? "", lifetime.signal
) : publisherBase ? createTrustedPublisher({ descriptorBase: publisherBase, shutdownSignal: lifetime.signal }) : undefined;
const youtubeBinary = process.env.VIRALITY_YTDLP_BIN;
const youtubeDeno = process.env.VIRALITY_DENO_BIN;
const mediaRoot = hosted?.mediaDirectory ?? resolve(process.env.VIRALITY_MEDIA_ROOT ?? "tmp/source-media");
const youtubeCookieFile = process.env.VIRALITY_YOUTUBE_COOKIE_FILE;
if (youtubeCookieFile && authorizedYouTube) throw new Error("Select one YouTube acquisition provider.");
if (youtubeCookieFile && (!speechToText || !youtubeBinary || !youtubeDeno)) throw new Error("Authenticated sections require the complete native toolchain.");
const youtubeSections = youtubeCookieFile && youtubeBinary ? new AuthenticatedYouTubeSections({
  binary: youtubeBinary, denoPath: youtubeDeno, cookieFile: youtubeCookieFile, speech: speechToText, shutdownSignal: lifetime.signal
}) : undefined;
if (youtubeSections) await youtubeSections.verifySessionFile();
let youtubeMetadata: YouTubeMetadataPort | undefined = youtubeSections;
if (speechToText && !authorizedYouTube && youtubeBinary && !youtubeSections) {
  if (!isAbsolute(youtubeBinary) || !youtubeDeno || !isAbsolute(youtubeDeno)) {
    throw new Error("YouTube imports require absolute VIRALITY_YTDLP_BIN and VIRALITY_DENO_BIN paths.");
  }
  const exec = promisify(execFile);
  await Promise.all([youtubeBinary, youtubeDeno].map(bin => exec(bin, ["--version"], { timeout: 5000, maxBuffer: 4096 })));
  youtubeMetadata = new NodeYouTubeMetadataAdapter({ binary: youtubeBinary, denoPath: youtubeDeno,
    storage: new FileSourceMediaStorage(mediaRoot), shutdownSignal: lifetime.signal });
}
const mediaRequests = process.env.VIRALITY_MEDIA_FETCH_CONCURRENCY ?? "1";
if (mediaRequests !== "1" && mediaRequests !== "2") throw new Error("VIRALITY_MEDIA_FETCH_CONCURRENCY must be 1 or 2.");
const pg = createPgClient(databaseUrl, { schema: getDatabaseSchema() });
const publisherCanary = canary ? createPublisherCanaryScope(pg, canary) : undefined;
const nodeMedia = speechToText ? makeNodeMediaAdapters(pg, {
  speechToText,
  ...authorizedYouTube,
  youtubeMetadata,
  ...(youtubeSections ? {
    stagedYouTube: { publicSections: true as const, metadata: youtubeSections, permission: youtubeSections, audio: youtubeSections },
    youtubeSectionFetch: (input: Parameters<import("./adapters/ports.js").YouTubeSectionFetcher>[0]) => youtubeSections.fetchSection({
      ...input, quality: input.desiredResolution ?? 1080
    })
  } : {}),
  publisherCanary,
  recordYouTubeTransfer: authorizedYouTube ? event => console.info(JSON.stringify({ type: "authorized_media_transfer", ...event })) : undefined,
  allow8k: process.env.VIRALITY_ENABLE_8K === "1",
  allow4kExport: process.env.VIRALITY_ENABLE_4K_EXPORTS === "1",
  ffmpegThreads: nativeFfmpegThreads(process.env.VIRALITY_FFMPEG_THREADS),
  maxMediaRequests: mediaRequests === "2" ? 2 : 1,
  maxConcurrent4k: native4kConcurrency(process.env.VIRALITY_4K_MAX_CONCURRENT),
  host4kRoot: hosted ? "/run/lock/virality-host-4k-v1" : undefined,
  originalUploadMaxBytes,
  shutdownSignal: lifetime.signal,
  rootDir: mediaRoot
}) : undefined;

const instance = createApp({
  pg, ...nodeMedia?.overrides, publisherCanary, ...(hosted ? { enableDevOutbox: false } : {})
});
const lease = mode !== "stub" ? await acquireNativeWorkerLease(pg).catch(async (error: unknown) => {
  await pg.end({ timeout: 5 });
  throw error;
}) : undefined;
try {
  if (lease) {
    await lease.verify();
    await nodeMedia?.reapRenderScratch();
    await instance.services.queue.recoverInterruptedJobs();
    await instance.services.renderService.recoverInterruptedRenders(lease.verify);
    await lease.verify();
  }
} catch (error) {
  await lease?.release();
  await pg.end({ timeout: 5 });
  throw error;
}

const httpServer = serve({
  fetch: instance.app.fetch,
  port,
  hostname: "127.0.0.1",
  // Node's default five-minute request timeout would terminate valid large uploads
  // before the authenticated streaming deadline. The reverse proxy owns idle limits.
  ...(originalUploadMaxBytes !== undefined
    ? { serverOptions: { requestTimeout: ORIGINAL_UPLOAD_TIMEOUT_MS + 60_000, headersTimeout: 60_000 } }
    : {})
});

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  if (leaseTimer) clearInterval(leaseTimer);
  const deadline = setTimeout(() => process.exit(1), 20_000);
  deadline.unref();
  lifetime.abort();
  instance.close();
  try {
    await Promise.all([
      new Promise<void>((resolve, reject) => httpServer.close((error) => error ? reject(error) : resolve())),
      instance.waitForBackgroundTasks()
    ]);
    await lease?.release();
    await pg.end({ timeout: 5 });
    clearTimeout(deadline);
  } catch {
    console.warn("Local shutdown did not finish cleanly.");
    process.exitCode = 1;
  }
}
let checkingLease = false;
const leaseTimer = lease ? setInterval(() => {
  if (checkingLease || shuttingDown) return;
  checkingLease = true;
  void lease.verify().catch(() => {
    console.error("Native media worker lost its database lease.");
    process.exitCode = 1;
    void shutdown();
  }).finally(() => { checkingLease = false; });
}, 3_000) : undefined;
leaseTimer?.unref();
if (lease) instance.services.queue.startBackgroundProcessing();

process.once("SIGINT", () => { void shutdown(); });
process.once("SIGTERM", () => { void shutdown(); });

if (nodeMedia) {
  let cleaning = false;
  const clean = async () => {
    if (cleaning || shuttingDown) return;
    cleaning = true;
    try {
      await nodeMedia.reapRenderScratch();
      await reconcileNodeSourceStorage(instance, pg, nodeMedia.storage, instance.services.clock.now());
    } catch {
      console.warn("Source media reconciliation failed. The next interval will retry.");
    } finally {
      cleaning = false;
    }
  };
  const timer = setInterval(() => { void clean(); }, 60_000);
  timer.unref();
}
