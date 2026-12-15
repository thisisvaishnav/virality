import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Socket } from "node:net";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { SourceContainer } from "./node-source-media.js";

const exec = promisify(execFile);
const MAX_HEADER_BYTES = 8 * 1024;
const MAX_WINDOW_SECONDS = 180;
const OUTPUT_OVERHEAD_BYTES = 1024 * 1024;
// Diagnostic allowance for up to two HTTP headers and one Node socket read
// already delivered when the client rejects a response. It is not a wire cap.
export const RANGE_READ_BUFFER_BYTES = 2 * MAX_HEADER_BYTES + 64 * 1024;

type Resolution = 720 | 1080 | 2160;

interface TrackRange {
  url: string;
  offset: number;
  length: number;
  objectLength: number;
  inputFormat: SourceContainer;
}

interface IndexedWindow {
  startSec: number;
  endSec: number;
  resolution: Resolution;
  video: TrackRange;
  audio: TrackRange;
}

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
  desiredResolution: Resolution;
  maxInputBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

interface DisposableSegment {
  path: string;
  inputFormat: "matroska";
  sourceTimeAtLocalZeroSec: number;
  incomingBytes: number;
  socketBytes: number;
  width: number;
  height: number;
  dispose(): Promise<void>;
}

type ErrorCode = "invalid_request" | "source_unavailable" | "window_unavailable" |
  "budget_exceeded" | "range_unsupported" | "transfer_failed" | "media_invalid" | "cancelled" | "timed_out";

type Meter = { incomingBytes: number; socketBytes: number };

class SegmentError extends Error {
  constructor(readonly code: ErrorCode, message: string, meter: Meter) {
    super(message);
    this.incomingBytes = meter.incomingBytes;
    this.socketBytes = meter.socketBytes;
  }
  readonly incomingBytes: number;
  readonly socketBytes: number;
}

interface Options {
  tempRoot: string;
  // Enforce account/workspace/expiry/provider permission before returning trusted
  // URLs and index metadata, without downloading media. No redirects are followed.
  lookupAuthorizedSource(access: SourceAccess, signal: AbortSignal): Promise<AuthorizedSegmentSource | null>;
}

function positiveInteger(n: number) {
  return Number.isSafeInteger(n) && n > 0;
}

function validatedUrl(track: TrackRange): URL | null {
  const { offset, length, objectLength, inputFormat } = track;
  if (!Number.isSafeInteger(offset) || offset < 0 || !positiveInteger(length) ||
      !positiveInteger(objectLength) || offset > objectLength - length ||
      (inputFormat !== "mov" && inputFormat !== "matroska")) return null;
  try {
    const url = new URL(track.url);
    if (url.username || url.password || url.hash) return null;
    if (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")) return url;
  } catch { /* malformed provider URL */ }
  return null;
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
  track: TrackRange, url: URL, path: string, meter: Meter, maxInputBytes: number, signal: AbortSignal
) {
  const { offset, length, objectLength } = track;
  const end = offset + length - 1;
  let socket: Socket | undefined;
  let socketClosed: Promise<void> | undefined;
  let request: ReturnType<typeof httpRequest> | undefined;
  let readingBody = false;
  let transportLimitHit = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const open = url.protocol === "https:" ? httpsRequest : httpRequest;
      request = open(url, {
        signal, agent: false, maxHeaderSize: MAX_HEADER_BYTES,
        headers: { Range: `bytes=${offset}-${end}`, "Accept-Encoding": "identity", Connection: "close" }
      }, response => {
        const { headers } = response;
        // No redirects, compressed bodies, unknown lengths, 200 fallbacks or partial mismatches.
        if (response.statusCode !== 206 || headers["content-range"] !== `bytes ${offset}-${end}/${objectLength}` ||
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
        void pipeline(response, limit, createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal })
          .then(() => read === length ? resolve() : reject("transfer_failed"), reject);
      });
      request.once("socket", current => {
        socket = current;
        socketClosed = new Promise(resolveClose => current.once("close", () => resolveClose()));
        // Stop on the first read past the combined body budget plus header allowance.
        // A peer may have already sent one extra read into the transport; no further
        // requests are made on any such failure.
        current.prependListener("data", () => {
          if (current.bytesRead + meter.socketBytes > maxInputBytes + 2 * MAX_HEADER_BYTES) {
            transportLimitHit = true;
            request?.destroy();
          }
        });
      });
      request.on("error", failure => { if (!readingBody) reject(failure); });
      request.on("close", () => { if (!readingBody) reject("transfer_failed"); });
      request.end();
    });
  } catch (error) {
    if (transportLimitHit) throw "budget_exceeded";
    if (error === "range_unsupported" || error === "transfer_failed") throw error;
    throw "transfer_failed";
  } finally {
    request?.destroy();
    await socketClosed;
    // Include response headers and body bytes read into Node before rejection.
    // This is socket-level accounting, not TCP/TLS wire or peer-side byte accounting.
    if (socket) meter.socketBytes += socket.bytesRead;
  }
}

interface ProbeResult {
  streams?: Array<{ codec_type?: string; width?: number; height?: number; start_time?: string }>;
  format?: { duration?: string };
  packets?: Array<{ flags?: string }>;
}

async function muxAndProbe(window: IndexedWindow, directory: string, path: string, signal: AbortSignal) {
  const local = (track: TrackRange, name: string) => ["-protocol_whitelist", "file", "-f", track.inputFormat, "-i", join(directory, name)];
  async function probe(args: string[]) {
    return JSON.parse((await exec("ffprobe", [
      "-v", "error", ...args, "-of", "json"
    ], { signal, killSignal: "SIGKILL", maxBuffer: 64 * 1024 })).stdout) as ProbeResult;
  }
  const length = window.endSec - window.startSec;
  const nearZero = (value: string | undefined) => Math.abs(Number(value)) <= 0.075;
  const hasExpectedDuration = (value: string | undefined) => Math.abs(Number(value) - length) <= 0.15;
  for (const [kind, track] of [["video", window.video], ["audio", window.audio]] as const) {
    const media = await probe([...local(track, kind), "-show_entries", "stream=codec_type,start_time:format=duration"]);
    if (media.streams?.length !== 1 || media.streams[0]?.codec_type !== kind ||
        !nearZero(media.streams[0].start_time) || !hasExpectedDuration(media.format?.duration)) {
      throw new Error("Unexpected track duration or timeline");
    }
  }
  await exec("ffmpeg", [
    "-nostdin", "-v", "error", "-xerror",
    ...local(window.video, "video"), ...local(window.audio, "audio"),
    "-map", "0:v:0", "-map", "1:a:0", "-c", "copy",
    "-fs", String(window.video.length + window.audio.length + OUTPUT_OVERHEAD_BYTES),
    "-f", "matroska", path
  ], { signal, killSignal: "SIGKILL", maxBuffer: 64 * 1024 });
  const output = ["-protocol_whitelist", "file", "-f", "matroska", "-i", path];
  const media = await probe([...output, "-show_entries", "stream=codec_type,width,height,start_time:format=duration"]);
  const video = media.streams?.find(stream => stream.codec_type === "video");
  const audio = media.streams?.find(stream => stream.codec_type === "audio");
  if (!video?.width || !video.height || !nearZero(video.start_time) || !nearZero(audio?.start_time) ||
      !hasExpectedDuration(media.format?.duration) ||
      Math.min(video.width, video.height) < window.resolution ||
      (await stat(path)).size >= window.video.length + window.audio.length + OUTPUT_OVERHEAD_BYTES) {
    throw new Error("Unexpected segment timeline, size, or streams");
  }
  const first = await probe([...output, "-select_streams", "v:0", "-read_intervals", "%+#1", "-show_entries", "packet=flags"]);
  if (!first.packets?.[0]?.flags?.startsWith("K")) throw new Error("Segment does not begin at a keyframe");
  return { width: video.width, height: video.height };
}

/** Offline prototype for one indexed window; never fetches a whole-source fallback. */
export function createYouTubeSegmentFetcher(options: Options) {
  return async (input: SegmentRequest): Promise<DisposableSegment> => {
    const meter = { incomingBytes: 0, socketBytes: 0 };
    const error = (code: ErrorCode, message: string) => new SegmentError(code, message, meter);
    const { accountId, workspaceId, videoId, startSec, endSec, desiredResolution, maxInputBytes, timeoutMs } = input;
    if (!accountId || !workspaceId || !/^[\w-]{11}$/u.test(videoId) ||
        !Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec ||
        ![720, 1080, 2160].includes(desiredResolution) || !positiveInteger(maxInputBytes) ||
        !positiveInteger(timeoutMs) || timeoutMs > 2_147_483_647) {
      throw error("invalid_request", "Invalid segment request.");
    }
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    let directory: string | undefined;
    let complete = false;
    try {
      const source = await withAbort(() => options.lookupAuthorizedSource({ accountId, workspaceId, videoId }, signal), signal);
      if (!source || source.videoId !== videoId) throw error("source_unavailable", "Authorized source is unavailable.");
      const window = source.windows.find(w => Number.isFinite(source.durationSec) &&
        w.resolution === desiredResolution && w.startSec >= 0 && w.startSec <= startSec &&
        w.endSec >= endSec && w.endSec <= source.durationSec &&
        (w.startSec > 0 || w.endSec < source.durationSec) && w.endSec - w.startSec <= MAX_WINDOW_SECONDS);
      const videoUrl = window && validatedUrl(window.video);
      const audioUrl = window && validatedUrl(window.audio);
      if (!window || !videoUrl || !audioUrl) {
        throw error("window_unavailable", "No single verified window covers this selection; choose another window or upload the source.");
      }
      if (window.video.length > maxInputBytes - window.audio.length) {
        throw error("budget_exceeded", "Selected window exceeds the total transfer budget.");
      }
      signal.throwIfAborted();
      const work = directory = await mkdtemp(join(options.tempRoot, "youtube-segment-"));
      const path = join(work, "segment.mkv");
      try {
        await readRange(window.video, videoUrl, join(work, "video"), meter, maxInputBytes, signal);
        await readRange(window.audio, audioUrl, join(work, "audio"), meter, maxInputBytes, signal);
      } catch (failure) {
        if (failure === "range_unsupported") {
          throw error("range_unsupported", "Origin did not honor the exact range; upload the source instead.");
        }
        if (failure === "budget_exceeded") throw error("budget_exceeded", "Segment transfer exceeded the byte budget.");
        throw error("transfer_failed", "Segment transfer was interrupted.");
      }
      let dimensions: { width: number; height: number };
      try {
        dimensions = await muxAndProbe(window, work, path, signal);
      } catch {
        throw error("media_invalid", "The interval could not be verified as playable, aligned media.");
      }
      await Promise.all([rm(join(work, "video")), rm(join(work, "audio"))]);
      signal.throwIfAborted();
      complete = true;
      return {
        path, inputFormat: "matroska", sourceTimeAtLocalZeroSec: window.startSec,
        ...meter, ...dimensions, dispose: () => rm(work, { force: true, recursive: true })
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
