import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, open, rm, stat } from "node:fs/promises";
import { Agent as HttpAgent, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import type { Socket } from "node:net";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { verifyMp4Initialization } from "./iso-bmff-sidx.js";
import { createRenderScratch, defaultRenderScratchRoot, runLockedMediaCommand } from "./native-render-files.js";
import type { SourceContainer } from "./node-source-media.js";

const MAX_HEADER_BYTES = 8 * 1024;
export const MAX_WINDOW_SECONDS = 180;
const OUTPUT_OVERHEAD_BYTES = 1024 * 1024;
// Diagnostic allowance for up to two HTTP headers and one Node socket read
// already delivered when the client rejects a response. It is not a wire cap.
export const RANGE_READ_BUFFER_BYTES = 2 * MAX_HEADER_BYTES + 64 * 1024;

export type SegmentResolution = 480 | 720 | 1080 | 2160;

export interface MediaPart {
  url: string;
  offset: number;
  length: number;
  objectLength: number;
  etag?: string;
  /** Whole, pre-sized fragment only. Single-object ranges must always return 206. */
  wholeSegment?: true;
}

export interface TrackRange extends MediaPart {
  inputFormat: SourceContainer;
  expectedCodec?: "av1" | "vp9" | "h264" | "aac" | "opus";
  /** Nonzero source origin of independently decodable fMP4 media. */
  timelineStartSec?: number;
  verifyFragmentedInitialization?: true;
  /** Ordered init/media pieces that assemble one independently timed local track. */
  parts?: readonly MediaPart[];
}

export type IndexedWindow = {
  startSec: number;
  endSec: number;
  resolution: SegmentResolution;
  dimensions?: { width: number; height: number };
  selection?: { videoFormatId: string; audioFormatId: string } | { combinedFormatId: string };
} & ({ video: TrackRange; audio: TrackRange } | { combined: TrackRange });

/** A server-owned index. Each window contains independent, zero-based video and audio
 * assets with matching source intervals; byte offsets and timeline anchors are not user input. */
export interface AuthorizedSegmentSource {
  videoId: string;
  durationSec: number;
  windows: readonly IndexedWindow[];
}

type SourceAccess = { accountId: string; workspaceId: string; videoId: string };

interface SegmentRequest extends SourceAccess {
  startSec: number;
  endSec: number;
  desiredResolution: SegmentResolution;
  language?: string;
  maxInputBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
  lockFds?: readonly number[];
}

interface DisposableSegment {
  path: string;
  inputFormat: "matroska";
  sourceTimeAtLocalZeroSec: number;
  durationSec: number;
  incomingBytes: number;
  socketBytes: number;
  width: number;
  height: number;
  selection?: IndexedWindow["selection"];
  dispose(): Promise<void>;
}

type ErrorCode = "invalid_request" | "source_unavailable" | "window_unavailable" |
  "formats_unavailable" | "resolution_unavailable" | "audio_unavailable" |
  "budget_exceeded" | "range_unsupported" | "transfer_failed" | "media_invalid" | "cancelled" | "timed_out";

type Meter = { incomingBytes: number; socketBytes: number };

export class SegmentError extends Error {
  readonly fallbackOptions: readonly ("lower_quality" | "manual_upload")[];
  constructor(readonly code: ErrorCode, message: string, meter: Meter = { incomingBytes: 0, socketBytes: 0 }) {
    super(message);
    this.incomingBytes = meter.incomingBytes;
    this.socketBytes = meter.socketBytes;
    this.fallbackOptions = ["invalid_request", "cancelled"].includes(code) ? []
      : ["resolution_unavailable", "window_unavailable", "budget_exceeded", "range_unsupported", "media_invalid"].includes(code)
        ? ["lower_quality", "manual_upload"] : ["manual_upload"];
  }
  readonly incomingBytes: number;
  readonly socketBytes: number;
}

interface Options {
  tempRoot: string;
  /** Opt in to a per-acquisition keep-alive pool and parallel audio/video. */
  maxConcurrentRequests?: 1 | 2;
  // Enforce account/workspace/expiry/provider permission before returning trusted
  // URLs and index metadata, without downloading media. No redirects are followed.
  lookupAuthorizedSource(access: Pick<SegmentRequest, "startSec" | "endSec" | "desiredResolution" | "language"> & SourceAccess,
    signal: AbortSignal): Promise<AuthorizedSegmentSource | null>;
  allowOrigin?(url: URL): boolean;
}

function positiveInteger(n: number) {
  return Number.isSafeInteger(n) && n > 0;
}

function validatedUrl(track: MediaPart): URL | null {
  const { offset, length, objectLength } = track;
  if (!Number.isSafeInteger(offset) || offset < 0 || !positiveInteger(length) ||
      !positiveInteger(objectLength) || offset > objectLength - length ||
      (track.etag !== undefined && !/^"[^"\r\n]+"$/u.test(track.etag)) ||
      (track.wholeSegment === true && (offset !== 0 || length !== objectLength))) return null;
  try {
    const url = new URL(track.url);
    if (url.username || url.password || url.hash) return null;
    if (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")) return url;
  } catch { /* malformed provider URL */ }
  return null;
}

function safeTrackParts(track: TrackRange, allow?: (url: URL) => boolean) {
  const physical = track.parts ?? [track];
  if (!["mov", "matroska"].includes(track.inputFormat) || track.wholeSegment ||
      (track.parts && (physical.length < 2 || physical.length > 24)) ||
      physical.reduce((bytes, part) => bytes + part.length, 0) !== track.length) return null;
  const parts: Array<{ part: MediaPart; url: URL }> = [];
  for (const part of physical) {
    const url = validatedUrl(part);
    if (!url || (allow && !allow(url))) return null;
    parts.push({ part, url });
  }
  return parts;
}

function withAbort<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve().then(() => {
      signal.throwIfAborted();
      return work();
    }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function readRange(
  track: MediaPart, url: URL, path: string, meter: Meter, maxInputBytes: number, signal: AbortSignal, append = false,
  agent?: HttpAgent | HttpsAgent
) {
  const { offset, length, objectLength } = track;
  const end = offset + length - 1;
  let socket: Socket | undefined;
  let socketClosed: Promise<void> | undefined;
  let request: ReturnType<typeof httpRequest> | undefined;
  let observeSocket: (() => void) | undefined;
  let readingBody = false;
  let completed = false;
  let transportLimitHit = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const open = url.protocol === "https:" ? httpsRequest : httpRequest;
      request = open(url, {
        signal, agent: agent ?? false, maxHeaderSize: MAX_HEADER_BYTES,
        headers: { ...(track.wholeSegment ? {} : { Range: `bytes=${offset}-${end}` }),
          ...(track.etag ? { "If-Match": track.etag } : {}), "Accept-Encoding": "identity", ...(agent ? {} : { Connection: "close" }) }
      }, response => {
        const { headers } = response;
        // No redirects, compressed bodies, unknown lengths, 200 fallbacks or partial mismatches.
        const correctRange = track.wholeSegment
          ? response.statusCode === 200 && headers["content-range"] === undefined
          : response.statusCode === 206 && headers["content-range"] === `bytes ${offset}-${end}/${objectLength}`;
        if (!correctRange || (track.etag && headers.etag !== track.etag) ||
            headers["content-length"] !== String(length) || headers["transfer-encoding"] ||
            (headers["content-encoding"] !== undefined && headers["content-encoding"] !== "identity")) {
          request?.destroy();
          reject("range_unsupported");
          return;
        }
        readingBody = true;
        let read = 0;
        const limit = new Transform({
          transform(chunk: Buffer, _encoding, done) {
            read += chunk.length;
            meter.incomingBytes += chunk.length;
            if (read > length || meter.incomingBytes > maxInputBytes) {
              transportLimitHit = true;
              done(new Error("Range body exceeds budget"));
            }
            else done(null, chunk);
          }
        });
        void pipeline(response, limit, createWriteStream(path, { flags: append ? "a" : "wx", mode: 0o600 }), { signal })
          .then(() => read === length ? resolve() : reject("transfer_failed"), reject);
      });
      request.once("socket", current => {
        socket = current;
        if (!agent) socketClosed = new Promise(resolveClose => current.once("close", () => resolveClose()));
        let measured = agent ? current.bytesRead : 0;
        observeSocket = () => {
          const delta = current.bytesRead - measured;
          if (delta > 0) meter.socketBytes += delta;
          measured = current.bytesRead;
          // Count deltas on both active sockets before parsing any received body.
          // One delivered read can overshoot; do not issue another request after failure.
          if (meter.socketBytes > maxInputBytes + 2 * MAX_HEADER_BYTES) {
            transportLimitHit = true;
            request?.destroy();
          }
        };
        current.prependListener("data", observeSocket);
        // On pooled sockets Node can release the connection before the file writer finishes.
        // Detach at response end so a later request cannot be attributed to this one.
        if (agent) request?.once("response", response => response.once("end", () => {
          observeSocket?.();
          if (observeSocket) current.removeListener("data", observeSocket);
          observeSocket = undefined;
        }));
      });
      request.on("error", failure => { if (!readingBody) reject(failure); });
      request.on("close", () => { if (!readingBody) reject("transfer_failed"); });
      request.end();
    });
    if (transportLimitHit) throw "budget_exceeded";
    completed = true;
  } catch (error) {
    if (transportLimitHit) throw "budget_exceeded";
    if (error === "range_unsupported" || error === "transfer_failed") throw error;
    throw "transfer_failed";
  } finally {
    if (!agent || (!completed && observeSocket)) {
      if (agent && socket && !socket.closed) socketClosed = new Promise(resolve => socket?.once("close", () => resolve()));
      request?.destroy();
    }
    await socketClosed;
    observeSocket?.();
    if (socket && observeSocket) socket.removeListener("data", observeSocket);
  }
}

interface ProbeStream {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  start_time?: string;
  side_data_list?: Array<{ rotation?: number }>;
}

interface ProbeResult {
  streams?: ProbeStream[];
  format?: { duration?: string };
  packets?: Array<{ flags?: string; pts_time?: string }>;
}

function displayDimensions(video: ProbeStream | undefined) {
  if (!video?.width || !video.height) throw new Error("Missing video dimensions");
  const rotation = video.side_data_list?.find(side => side.rotation !== undefined)?.rotation ?? 0;
  if (!Number.isFinite(rotation) || rotation % 90 !== 0) throw new Error("Unverified display orientation");
  return Math.abs(rotation % 180) === 90
    ? { width: video.height, height: video.width } : { width: video.width, height: video.height };
}

export function matchesResolution(width: number, height: number, desired: SegmentResolution): boolean {
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  return [width, height].every(value => Number.isSafeInteger(value) && value > 0) &&
    (desired === 2160 ? short >= 2160 && long >= 3840 :
      desired === 1080 ? short >= 1080 && short < 2160 :
      desired === 720 ? short >= 720 && short < 1080 : short >= 360 && short <= 480 && long <= 854);
}

function tracksFor(window: IndexedWindow) {
  return "combined" in window
    ? [{ kind: "combined" as const, track: window.combined }]
    : [{ kind: "video" as const, track: window.video }, { kind: "audio" as const, track: window.audio }];
}

async function muxAndProbe(window: IndexedWindow, directory: string, path: string, signal: AbortSignal, lockFds?: readonly number[]) {
  const local = (track: TrackRange, name: string) => [
    "-protocol_whitelist", "file", "-f", track.inputFormat,
    ...(track.inputFormat === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
    "-i", join(directory, name)
  ];
  async function probe(args: string[]) {
    return JSON.parse((await runLockedMediaCommand("ffprobe", [
      "-v", "error", ...args, "-of", "json"
    ], { signal, lockFds, maxBuffer: 64 * 1024 })).stdout) as ProbeResult;
  }
  const length = window.endSec - window.startSec;
  const nearZero = (value: string | undefined) => typeof value === "string" && Math.abs(Number(value)) <= 0.075;
  const hasExpectedDuration = (value: string | undefined) => typeof value === "string" && Math.abs(Number(value) - length) <= 0.15;
  const entries = "stream=index,codec_type,codec_name,width,height,start_time:stream_side_data=rotation:format=duration";
  const tracks = tracksFor(window);
  const maxOutputBytes = tracks.reduce((size, { track }) => size + track.length, OUTPUT_OVERHEAD_BYTES);

  function verifyOrientation(video: ProbeStream | undefined) {
    const dimensions = displayDimensions(video);
    if (!matchesResolution(dimensions.width, dimensions.height, window.resolution) ||
        (window.dimensions && (dimensions.width !== window.dimensions.width ||
          dimensions.height !== window.dimensions.height))) throw new Error("Unexpected resolution or orientation");
    return dimensions;
  }

  for (const { kind, track } of tracks) {
    if (track.verifyFragmentedInitialization) {
      const length = track.parts?.[0]?.length ?? 0;
      if (track.inputFormat !== "mov" || !positiveInteger(length) || length > 256 * 1024) {
        throw new Error("Invalid fragmented MP4 initialization.");
      }
      const file = await open(join(directory, kind), "r");
      try {
        const bytes = Buffer.alloc(length);
        if ((await file.read(bytes, 0, length, 0)).bytesRead !== length || !verifyMp4Initialization(bytes)) {
          throw new Error("Unverified fragmented MP4 initialization.");
        }
      } finally { await file.close(); }
    }
    const media = await probe([...local(track, kind), "-show_entries", entries]);
    const expected = kind === "combined" ? "audio,video" : kind;
    if (media.streams?.map(stream => stream.codec_type).sort().join(",") !== expected ||
        !(hasExpectedDuration(media.format?.duration) ||
          (track.timelineStartSec !== undefined && hasExpectedDuration(String(Number(media.format?.duration) - track.timelineStartSec)))) ||
        (track.expectedCodec && !media.streams?.some(stream => stream.codec_name === track.expectedCodec))) {
      throw new Error("Unexpected track duration, streams, or codec");
    }
    for (const stream of media.streams) {
      // Some valid low-frame-rate containers omit stream.start_time. Prove
      // the initial timestamp from the first packet instead of assuming zero.
      const first = stream.start_time === undefined ? await probe([
        ...local(track, kind), "-select_streams", stream.codec_type === "video" ? "v:0" : "a:0",
        "-read_intervals", "%+#1", "-show_entries", "packet=pts_time"
      ]) : undefined;
      const actualStart = stream.start_time ?? first?.packets?.[0]?.pts_time;
      const indexedOrigin = track.timelineStartSec ?? 0;
      if ((track.timelineStartSec !== undefined && indexedOrigin !== window.startSec) ||
          actualStart === undefined || !nearZero(String(Number(actualStart) - indexedOrigin))) {
        throw new Error("Unexpected track timeline");
      }
    }
    if (kind !== "audio") verifyOrientation(media.streams.find(stream => stream.codec_type === "video"));
  }

  await runLockedMediaCommand("ffmpeg", [
    "-nostdin", "-v", "error", "-xerror",
    ...tracks.flatMap(({ kind, track }) => local(track, kind)),
    "-map", "0:v:0", "-map", tracks.length === 1 ? "0:a:0" : "1:a:0", "-c", "copy",
    "-fs", String(maxOutputBytes), "-f", "matroska", path
  ], { signal, lockFds, maxBuffer: 64 * 1024 });
  const output = ["-protocol_whitelist", "file", "-f", "matroska", "-i", path];
  const media = await probe([...output, "-show_entries", entries]);
  const video = media.streams?.find(stream => stream.codec_type === "video");
  const audio = media.streams?.find(stream => stream.codec_type === "audio");
  if (!nearZero(video?.start_time) || !nearZero(audio?.start_time) ||
      !hasExpectedDuration(media.format?.duration) || (await stat(path)).size >= maxOutputBytes) {
    throw new Error("Unexpected segment timeline, size, or streams");
  }
  // Container duration follows the longest stream. Measure packet ends for
  // *both* tracks so a silent/blank tail cannot masquerade as aligned media.
  const { stdout: packets } = await runLockedMediaCommand("ffprobe", [
    "-v", "error", ...output, "-show_entries", "packet=stream_index,pts_time,duration_time", "-of", "csv=p=0"
  ], { signal, lockFds, maxBuffer: 4 * 1024 * 1024 });
  const tails = new Map<number, number>();
  for (const line of packets.split("\n")) {
    const [id, pts, packetDuration] = line.split(",", 3);
    const index = id?.trim() ? Number(id) : Number.NaN;
    const start = pts?.trim() ? Number(pts) : Number.NaN;
    const duration = packetDuration?.trim() ? Number(packetDuration) : Number.NaN;
    if (Number.isSafeInteger(index) && Number.isFinite(start)) {
      const end = start + (Number.isFinite(duration) && duration > 0 ? duration : 0);
      tails.set(index, Math.max(tails.get(index) ?? -Infinity, end));
    }
  }
  if ([video?.index, audio?.index].some(index =>
    index === undefined || Math.abs((tails.get(index) ?? -Infinity) - length) > 0.15
  )) throw new Error("Both tracks must cover the full interval");
  const first = await probe([...output, "-select_streams", "v:0", "-read_intervals", "%+#1", "-show_entries", "packet=flags"]);
  if (!first.packets?.[0]?.flags?.startsWith("K")) throw new Error("Segment does not begin at a keyframe");
  return { ...verifyOrientation(video), durationSec: Number(media.format?.duration) };
}

/** Bounded acquisition for one verified indexed window; never fetches a whole-source fallback. */
export function createYouTubeSegmentFetcher(options: Options) {
  return async (input: SegmentRequest): Promise<DisposableSegment> => {
    const meter = { incomingBytes: 0, socketBytes: 0 };
    const error = (code: ErrorCode, message: string) => new SegmentError(code, message, meter);
    const { accountId, workspaceId, videoId, startSec, endSec, desiredResolution, maxInputBytes, timeoutMs } = input;
    if (!accountId || !workspaceId || !/^[\w-]{11}$/u.test(videoId) ||
        !Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec ||
        ![480, 720, 1080, 2160].includes(desiredResolution) || !positiveInteger(maxInputBytes) ||
        !positiveInteger(timeoutMs) || timeoutMs > 2_147_483_647) {
      throw error("invalid_request", "Invalid segment request.");
    }
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    let directory: string | undefined;
    let complete = false;
    try {
      const source = await withAbort(() => options.lookupAuthorizedSource({
        accountId, workspaceId, videoId, startSec, endSec, desiredResolution, language: input.language
      }, signal), signal);
      if (!source || source.videoId !== videoId) throw error("source_unavailable", "Authorized source is unavailable.");
      const window = source.windows.find(w => Number.isFinite(source.durationSec) &&
        w.resolution === desiredResolution && w.startSec >= 0 && w.startSec <= startSec &&
        w.endSec >= endSec && w.endSec <= source.durationSec &&
        (w.startSec > 0 || w.endSec < source.durationSec) && w.endSec - w.startSec <= MAX_WINDOW_SECONDS);
      if (!window) throw error("window_unavailable", "No single verified window covers this selection; choose another window or upload the source.");
      const tracks = tracksFor(window).map(({ kind, track }) => {
        const parts = safeTrackParts(track, options.allowOrigin);
        if (!parts) throw error("window_unavailable", "The selected window does not have a verified origin or bounded index. Use manual upload instead.");
        return { kind, track, parts };
      });
      if (tracks.reduce((bytes, { track }) => bytes + track.length, 0) > maxInputBytes) {
        throw error("budget_exceeded", "Selected window exceeds the total transfer budget. Try a lower quality or upload the source.");
      }
      signal.throwIfAborted();
      const work = directory = await mkdtemp(join(options.tempRoot, "youtube-segment-"));
      const path = join(work, "segment.mkv");
      try {
        if (options.maxConcurrentRequests === 2) {
          const httpAgent = new HttpAgent({ keepAlive: true, maxSockets: 2, maxTotalSockets: 2 });
          const httpsAgent = new HttpsAgent({ keepAlive: true, maxSockets: 2, maxTotalSockets: 2 });
          const controller = new AbortController();
          const batchSignal = AbortSignal.any([signal, controller.signal]);
          try {
            const jobs = tracks.map(async ({ kind, parts }) => {
              try {
                for (const [index, { part, url }] of parts.entries()) {
                  batchSignal.throwIfAborted();
                  await readRange(part, url, join(work, kind), meter, maxInputBytes, batchSignal, index > 0,
                    url.protocol === "https:" ? httpsAgent : httpAgent);
                }
              } catch (failure) {
                controller.abort(failure);
                throw failure;
              }
            });
            await Promise.allSettled(jobs);
            batchSignal.throwIfAborted();
          } finally {
            httpAgent.destroy();
            httpsAgent.destroy();
          }
        } else {
          for (const { kind, parts } of tracks) {
            for (const [index, { part, url }] of parts.entries()) {
              await readRange(part, url, join(work, kind), meter, maxInputBytes, signal, index > 0);
            }
          }
        }
      } catch (failure) {
        if (failure === "range_unsupported") {
          throw error("range_unsupported", "Origin did not honor the exact range; upload the source instead.");
        }
        if (failure === "budget_exceeded") throw error("budget_exceeded", "Segment transfer exceeded the byte budget.");
        throw error("transfer_failed", "Segment transfer was interrupted.");
      }
      let verified: { width: number; height: number; durationSec: number };
      try {
        verified = await muxAndProbe(window, work, path, signal, input.lockFds);
      } catch {
        throw error("media_invalid", "The interval could not be verified as playable, aligned media.");
      }
      await Promise.all(tracks.map(({ kind }) => rm(join(work, kind))));
      signal.throwIfAborted();
      complete = true;
      return {
        path, inputFormat: "matroska", sourceTimeAtLocalZeroSec: window.startSec,
        ...meter, ...verified, selection: window.selection, dispose: () => rm(work, { force: true, recursive: true })
      };
    } catch (failure) {
      if (signal.aborted) {
        throw deadline.aborted && signal.reason === deadline.reason
          ? error("timed_out", "Segment deadline exceeded.")
          : error("cancelled", "Segment request cancelled.");
      }
      if (failure instanceof SegmentError) throw failure;
      throw error("transfer_failed", "Segment acquisition failed.");
    } finally {
      if (directory && !complete) await rm(directory, { force: true, recursive: true });
    }
  };
}

/** Meter a normalized audio-only excerpt with the same strict ranged/segmented reader. */
export async function openIndexedAudio(
  track: TrackRange, maxBytes: number, signal: AbortSignal, allowOrigin: (url: URL) => boolean
) {
  const parts = safeTrackParts(track, allowOrigin);
  if (!parts || !positiveInteger(maxBytes) || track.length > maxBytes) {
    throw new SegmentError("budget_exceeded", "No verified audio window within the byte budget.");
  }
  const meter = { incomingBytes: 0, socketBytes: 0 };
  const scratch = await createRenderScratch(defaultRenderScratchRoot);
  const path = join(scratch.path, "audio");
  try {
    for (const [index, { part, url }] of parts.entries()) {
      await readRange(part, url, path, meter, maxBytes, signal, index > 0);
    }
    signal.throwIfAborted();
    const stream = createReadStream(path, { signal });
    stream.once("close", () => { void scratch.dispose().catch(() => {}); });
    return { body: Readable.toWeb(stream) as ReadableStream<Uint8Array>, ...meter };
  } catch (failure) {
    await scratch.dispose();
    throw new SegmentError(failure === "budget_exceeded" ? failure : "transfer_failed", "Bounded audio acquisition failed.", meter);
  }
}
