import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_BENCHMARKS_PATH,
  loadSavedBenchmarkReport,
  runBenchmarks,
  saveBenchmarkReport,
} from "./benchmark/runner.ts";
import { InHouseInnertubeProvider } from "./caption/providers/innertube-android.ts";
import type { CaptionProvider } from "./caption/providers/port.ts";
import { CaptionService } from "./caption/service.ts";
import {
  CaptionsDisabledError,
  InvalidVideoUrlError,
  RateLimitedError,
  UpstreamSchemaChangedError,
  type VideoId,
} from "./caption/types.ts";
import { isVideoId, parseVideoId } from "./caption/video-id.ts";
import type { EditableCue, SubtitleStyle } from "./clip/cutter/caption-burn.ts";
import { FfmpegVideoCutter, VideoCutError } from "./clip/cutter/ffmpeg.ts";
import { sliceClipCues } from "./clip/cutter/srt.ts";
import { FfmpegSilenceBoundaryRefiner } from "./clip/refiner/ffmpeg-silence.ts";
import {
  createSegmenter,
  parseSegmenterMode,
  type SegmenterMode,
} from "./clip/segmenter/factory.ts";
import { LlmSegmentationError } from "./clip/segmenter/llm-semantic.ts";
import { ClipService } from "./clip/service.ts";
import {
  createClipId,
  type CaptionRenderMode,
  type PortraitFraming,
  type RenderedClip,
  type VideoAspectMode,
} from "./clip/types.ts";
import { MediaAcquisitionError, type MediaProvider } from "./media/port.ts";
import { YouTubeYtDlpMediaProvider } from "./media/youtube-ytdlp.ts";
import { extractTranscriptForSpan, isRecord } from "./shared.ts";
import { JsonLineTelemetrySink } from "./telemetry/collector.ts";
import type { PipelineTelemetry, TelemetrySink } from "./telemetry/types.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLIP_FILENAME_REGEX = /^[a-zA-Z0-9._-]+\.(mp4|vtt|srt)$/;
const RUN_ID_REGEX = /^[a-f0-9]{8,24}$/;
const MAX_EXPORT_DURATION_MS = 300_000;
const MAX_EXPORT_CUES = 500;
const MAX_CUE_TEXT_LENGTH = 1000;
const WAITLIST_BASE_COUNT = 417;
const WAITLIST_ROLES = ["YouTube", "Podcast", "Agency"] as const;
type WaitlistRole = (typeof WAITLIST_ROLES)[number];
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface WaitlistEntry {
  readonly email: string;
  readonly role: WaitlistRole;
  readonly position: number;
  readonly createdAt: string;
}

export interface ServerDependencies {
  readonly captionProvider?: CaptionProvider;
  readonly mediaProvider?: MediaProvider;
  readonly telemetrySink?: TelemetrySink;
  readonly cacheDir?: string;
  readonly clipsDir?: string;
  readonly benchmarksPath?: string;
}

class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadRequestError";
  }
}

interface ParsedCommonRequest {
  readonly videoId: VideoId;
  readonly minDurationMs: number;
  readonly maxDurationMs: number;
  readonly maxClips: number;
  readonly language: string;
  readonly segmenterMode: SegmenterMode;
}

interface ParsedClipsRequest extends ParsedCommonRequest {
  readonly aspect: VideoAspectMode;
  readonly framing: PortraitFraming;
  readonly captionMode: CaptionRenderMode;
}

interface ParsedExportRequest {
  readonly videoId: VideoId;
  readonly startMs: number;
  readonly endMs: number;
  readonly aspect: VideoAspectMode;
  readonly framing: PortraitFraming;
  readonly style: SubtitleStyle;
  readonly cues: readonly EditableCue[];
}

interface ParsedBenchmarkRunRequest {
  readonly iterations: number;
  readonly includeEncoding: boolean;
  readonly includeLive: boolean;
}

type ByteRangeResult =
  | { readonly kind: "none" }
  | { readonly kind: "satisfiable"; readonly start: number; readonly end: number }
  | { readonly kind: "unsatisfiable" };

function formatMs(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const millis = ms % 1000;
  const mmss = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
  return hours > 0 ? `${hours}:${mmss}` : mmss;
}

function parsePositiveNumber(
  value: unknown,
  field: string,
  defaultValue: number,
): number {
  if (value === undefined) return defaultValue;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new BadRequestError(`Field '${field}' must be a positive number`);
  }
  return value;
}

function parseOptionalBoolean(value: unknown, field: string, defaultValue: boolean): boolean {
  if (value === undefined) return defaultValue;
  if (typeof value !== "boolean") {
    throw new BadRequestError(`Field '${field}' must be a boolean`);
  }
  return value;
}

function parseSegmenterField(value: unknown): SegmenterMode {
  if (value === undefined) return "auto";
  if (typeof value !== "string") {
    throw new BadRequestError("Field 'segmenter' must be a string");
  }
  try {
    return parseSegmenterMode(value);
  } catch {
    throw new BadRequestError(`Invalid segmenter '${value}'`);
  }
}

function parseEnumField<T extends string>(
  value: unknown,
  field: string,
  allowed: readonly T[],
  defaultValue: T,
): T {
  if (value === undefined) return defaultValue;
  if (typeof value !== "string") {
    throw new BadRequestError(`Field '${field}' must be a string`);
  }
  for (const candidate of allowed) {
    if (value === candidate) return candidate;
  }
  throw new BadRequestError(`Invalid ${field} '${value}'`);
}

function parseLanguageField(value: unknown): string {
  if (value === undefined) return "en";
  if (typeof value !== "string") {
    throw new BadRequestError("Field 'language' must be a string");
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : "en";
}

function parseCommonClipRequest(
  body: unknown,
  defaults: { readonly maxSec: number; readonly maxClipsCap: number },
): { readonly parsed: ParsedCommonRequest; readonly record: Record<string, unknown> } {
  if (!isRecord(body) || typeof body["youtubeUrl"] !== "string" || body["youtubeUrl"].trim() === "") {
    throw new BadRequestError("Missing required 'youtubeUrl' string");
  }

  const videoId = parseVideoId(body["youtubeUrl"]);
  const minSec = parsePositiveNumber(body["minSec"], "minSec", 20);
  const maxSec = parsePositiveNumber(body["maxSec"], "maxSec", defaults.maxSec);
  if (maxSec < minSec) {
    throw new BadRequestError("Field 'maxSec' must be greater than or equal to 'minSec'");
  }

  const rawMaxClips = parsePositiveNumber(body["maxClips"], "maxClips", 5);
  const maxClips = Math.max(1, Math.min(defaults.maxClipsCap, Math.floor(rawMaxClips)));
  const language = parseLanguageField(body["language"]);

  return {
    parsed: {
      videoId,
      minDurationMs: Math.round(minSec * 1000),
      maxDurationMs: Math.round(maxSec * 1000),
      maxClips,
      language,
      segmenterMode: parseSegmenterField(body["segmenter"]),
    },
    record: body,
  };
}

function parseClipsRequest(body: unknown): ParsedClipsRequest {
  const { parsed, record } = parseCommonClipRequest(body, { maxSec: 75, maxClipsCap: 12 });

  return {
    ...parsed,
    aspect: parseEnumField(record["aspect"], "aspect", ["portrait", "landscape"] as const, "portrait"),
    framing: parseEnumField(record["framing"], "framing", ["crop", "blur-pad"] as const, "crop"),
    captionMode: parseEnumField(
      record["captionMode"],
      "captionMode",
      ["auto", "soft", "burn", "sidecar"] as const,
      "auto",
    ),
  };
}

function parseExportSourceVideoId(body: Record<string, unknown>): VideoId {
  const rawVideoId = body["videoId"];
  const rawUrl = body["youtubeUrl"];
  if (rawVideoId !== undefined && typeof rawVideoId !== "string") {
    throw new BadRequestError("Field 'videoId' must be a string");
  }
  if (rawUrl !== undefined && typeof rawUrl !== "string") {
    throw new BadRequestError("Field 'youtubeUrl' must be a string");
  }
  const candidate =
    typeof rawVideoId === "string" && rawVideoId.trim().length > 0
      ? rawVideoId
      : typeof rawUrl === "string" && rawUrl.trim().length > 0
        ? rawUrl
        : null;
  if (candidate === null) {
    throw new BadRequestError("Missing required 'videoId' or 'youtubeUrl' string");
  }
  return parseVideoId(candidate);
}

function parseExportCues(rawCues: unknown): EditableCue[] {
  if (rawCues === undefined) {
    return [];
  }
  if (!Array.isArray(rawCues)) {
    throw new BadRequestError("Field 'cues' must be an array");
  }
  if (rawCues.length > MAX_EXPORT_CUES) {
    throw new BadRequestError(`Field 'cues' cannot exceed ${MAX_EXPORT_CUES} items`);
  }

  const cues: EditableCue[] = [];
  for (let i = 0; i < rawCues.length; i += 1) {
    const rawCue = rawCues[i];
    if (!isRecord(rawCue)) {
      throw new BadRequestError(`Cue at index ${i} must be an object`);
    }
    const startMs = rawCue["startMs"];
    const endMs = rawCue["endMs"];
    const text = rawCue["text"];
    if (typeof startMs !== "number" || !Number.isFinite(startMs) || startMs < 0) {
      throw new BadRequestError(`Cue at index ${i} must have a non-negative finite 'startMs'`);
    }
    if (typeof endMs !== "number" || !Number.isFinite(endMs) || endMs <= startMs) {
      throw new BadRequestError(
        `Cue at index ${i} must have a finite 'endMs' greater than 'startMs'`,
      );
    }
    if (typeof text !== "string" || text.length > MAX_CUE_TEXT_LENGTH) {
      throw new BadRequestError(
        `Cue at index ${i} must have a string 'text' with length <= ${MAX_CUE_TEXT_LENGTH}`,
      );
    }
    cues.push({ startMs, endMs, text });
  }
  return cues;
}

function parseExportRequest(body: unknown): ParsedExportRequest {
  if (!isRecord(body)) {
    throw new BadRequestError("Export request body must be a JSON object");
  }
  if (body["uploadId"] !== undefined || body["filePath"] !== undefined) {
    throw new BadRequestError(
      "Direct video uploads are not supported; provide a YouTube link or videoId",
    );
  }

  const videoId = parseExportSourceVideoId(body);

  const startMs = body["startMs"];
  if (typeof startMs !== "number" || !Number.isFinite(startMs) || startMs < 0) {
    throw new BadRequestError("Field 'startMs' must be a non-negative finite number");
  }

  const endMs = body["endMs"];
  if (typeof endMs !== "number" || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new BadRequestError("Field 'endMs' must be a finite number greater than 'startMs'");
  }
  if (endMs - startMs > MAX_EXPORT_DURATION_MS) {
    throw new BadRequestError(`Clip duration cannot exceed ${MAX_EXPORT_DURATION_MS}ms`);
  }

  return {
    videoId,
    startMs,
    endMs,
    aspect: parseEnumField(body["aspect"], "aspect", ["portrait", "landscape"] as const, "portrait"),
    framing: parseEnumField(body["framing"], "framing", ["crop", "blur-pad"] as const, "crop"),
    style: parseEnumField(body["style"], "style", ["classic", "bold"] as const, "classic"),
    cues: parseExportCues(body["cues"]),
  };
}

function parseBenchmarkRunRequest(body: unknown): ParsedBenchmarkRunRequest {
  if (!isRecord(body)) {
    throw new BadRequestError("Benchmark run body must be a JSON object");
  }

  const rawIterations = parsePositiveNumber(body["iterations"], "iterations", 3);
  const iterations = Math.max(1, Math.min(7, Math.round(rawIterations)));
  const includeEncoding = parseOptionalBoolean(body["includeEncoding"], "includeEncoding", true);
  const includeLive = parseOptionalBoolean(body["includeLive"], "includeLive", false);

  return { iterations, includeEncoding, includeLive };
}

function clipMediaUrl(videoId: VideoId, runId: string, filePath: string): string {
  return `/api/media/clips/${videoId}/${runId}/${basename(filePath)}`;
}

function serializeRenderedClip(
  clip: RenderedClip,
  videoId: VideoId,
  runId: string,
  defaultAspect: VideoAspectMode,
) {
  return {
    id: clip.id,
    startMs: clip.startMs,
    endMs: clip.endMs,
    startFormatted: formatMs(clip.startMs),
    endFormatted: formatMs(clip.endMs),
    durationSec: Number((clip.durationMs / 1000).toFixed(1)),
    score: clip.score ?? 0,
    reason: clip.reason ?? "",
    transcript: clip.transcript ?? "",
    aspect: clip.aspect ?? defaultAspect,
    width: clip.width ?? null,
    height: clip.height ?? null,
    captionModeApplied: clip.captionModeApplied,
    videoUrl: clipMediaUrl(videoId, runId, clip.filePath),
    vttUrl: clip.vttFilePath ? clipMediaUrl(videoId, runId, clip.vttFilePath) : null,
    srtUrl: clipMediaUrl(videoId, runId, clip.captionFilePath),
  };
}

function getClipMediaContentType(filename: string): string {
  const ext = extname(filename).toLowerCase();
  switch (ext) {
    case ".mp4":
      return "video/mp4";
    case ".vtt":
      return "text/vtt; charset=utf-8";
    case ".srt":
      return "text/plain; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

function parseByteRange(rangeHeader: string | undefined, totalSize: number): ByteRangeResult {
  if (!rangeHeader) return { kind: "none" };
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) {
    return { kind: "none" };
  }
  const spec = trimmed.slice("bytes=".length).trim();
  if (spec.includes(",")) {
    return { kind: "none" };
  }
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) {
    return { kind: "none" };
  }
  const startStr = match[1] ?? "";
  const endStr = match[2] ?? "";
  if (startStr === "" && endStr === "") {
    return { kind: "unsatisfiable" };
  }
  if (totalSize <= 0) {
    return { kind: "unsatisfiable" };
  }

  if (startStr === "") {
    const suffixLen = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
      return { kind: "unsatisfiable" };
    }
    return {
      kind: "satisfiable",
      start: Math.max(0, totalSize - suffixLen),
      end: totalSize - 1,
    };
  }

  const start = Number.parseInt(startStr, 10);
  if (!Number.isFinite(start) || start < 0 || start >= totalSize) {
    return { kind: "unsatisfiable" };
  }

  if (endStr === "") {
    return {
      kind: "satisfiable",
      start,
      end: totalSize - 1,
    };
  }

  const requestedEnd = Number.parseInt(endStr, 10);
  if (!Number.isFinite(requestedEnd) || requestedEnd < start) {
    return { kind: "unsatisfiable" };
  }

  return {
    kind: "satisfiable",
    start,
    end: Math.min(requestedEnd, totalSize - 1),
  };
}

function streamFileToResponse(
  filePath: string,
  range: { readonly start: number; readonly end: number } | undefined,
  res: ServerResponse,
): Promise<void> {
  return new Promise((resolvePromise) => {
    const stream = createReadStream(filePath, range);
    const onClose = (): void => {
      if (!stream.destroyed) {
        stream.destroy();
      }
      resolvePromise();
    };
    res.once("close", onClose);
    stream.once("error", () => {
      res.off("close", onClose);
      if (!res.destroyed) {
        res.destroy();
      }
      resolvePromise();
    });
    stream.once("end", () => {
      res.off("close", onClose);
      resolvePromise();
    });
    stream.pipe(res);
  });
}

async function readJsonBody(req: IncomingMessage, allowEmptyObject = false): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw.length === 0) {
    if (allowEmptyObject) {
      return {};
    }
    throw new BadRequestError("Request body must be valid JSON");
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new BadRequestError("Invalid JSON request body");
  }
}

async function sendHtmlFile(res: ServerResponse, filePath: string): Promise<void> {
  const html = await readFile(filePath, "utf8");
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(json),
  });
  res.end(json);
}

function mapErrorStatus(err: unknown): { status: number; message: string } {
  if (
    err instanceof BadRequestError ||
    err instanceof InvalidVideoUrlError ||
    isErrnoCode(err, ["ERR_INVALID_URL"])
  ) {
    return { status: 400, message: err instanceof Error ? err.message : "Invalid request" };
  }
  if (err instanceof CaptionsDisabledError) {
    return { status: 422, message: err.message };
  }
  if (err instanceof RateLimitedError) {
    return { status: 429, message: err.message };
  }
  if (
    err instanceof UpstreamSchemaChangedError ||
    err instanceof LlmSegmentationError ||
    err instanceof MediaAcquisitionError
  ) {
    return { status: 502, message: err.message };
  }
  if (err instanceof VideoCutError) {
    return { status: 500, message: err.message };
  }
  return {
    status: 500,
    message: err instanceof Error ? err.message : String(err),
  };
}

function parseWaitlistRequest(body: unknown): { readonly email: string; readonly role: WaitlistRole } {
  if (!isRecord(body)) {
    throw new BadRequestError("Request body must be a JSON object");
  }
  const rawEmail = body["email"];
  if (typeof rawEmail !== "string") {
    throw new BadRequestError("Field 'email' must be a string");
  }
  const email = rawEmail.trim();
  if (email.length === 0 || email.length > 254 || !EMAIL_REGEX.test(email)) {
    throw new BadRequestError("Please enter a valid email address");
  }
  const role = parseEnumField(body["role"], "role", WAITLIST_ROLES, "YouTube");
  return { email, role };
}

function isErrnoCode(err: unknown, codes: readonly string[]): boolean {
  return isRecord(err) && typeof err["code"] === "string" && codes.includes(err["code"]);
}

export function createAppServer(deps: ServerDependencies = {}): Server {
  const cacheDir = deps.cacheDir ?? "./.cache/media";
  const clipsDir = deps.clipsDir ?? "./.cache/clips";
  const benchmarksPath = deps.benchmarksPath ?? DEFAULT_BENCHMARKS_PATH;

  const captionService = new CaptionService(deps.captionProvider ?? new InHouseInnertubeProvider());
  const mediaProvider = deps.mediaProvider ?? new YouTubeYtDlpMediaProvider({ cacheDir });
  const refiner = new FfmpegSilenceBoundaryRefiner();
  const cutter = new FfmpegVideoCutter();
  const telemetrySink = deps.telemetrySink ?? new JsonLineTelemetrySink(process.stderr);

  let lastRunTelemetry: PipelineTelemetry | null = null;
  const waitlistPath = join(cacheDir, "waitlist.jsonl");
  const waitlistEntries = new Map<string, WaitlistEntry>();
  let waitlistLoaded = false;

  async function ensureWaitlistLoaded(): Promise<void> {
    if (waitlistLoaded) return;
    waitlistLoaded = true;
    try {
      const raw = await readFile(waitlistPath, "utf8");
      for (const line of raw.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as Partial<WaitlistEntry>;
          if (
            typeof parsed.email === "string" &&
            typeof parsed.position === "number" &&
            typeof parsed.role === "string" &&
            (WAITLIST_ROLES as readonly string[]).includes(parsed.role)
          ) {
            waitlistEntries.set(parsed.email.toLowerCase(), {
              email: parsed.email,
              role: parsed.role as WaitlistRole,
              position: parsed.position,
              createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
            });
          }
        } catch {
          // Ignore malformed persisted lines
        }
      }
    } catch (err) {
      if (!isErrnoCode(err, ["ENOENT"])) {
        throw err;
      }
    }
  }

  return createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = parsedUrl.pathname;

      if (method === "GET" && pathname === "/") {
        await sendHtmlFile(res, join(__dirname, "ui", "home.html"));
        return;
      }

      if (method === "GET" && pathname === "/dashboard") {
        await sendHtmlFile(res, join(__dirname, "ui", "dashboard.html"));
        return;
      }

      if (method === "GET" && pathname === "/waitlist") {
        await sendHtmlFile(res, join(__dirname, "ui", "waitlist.html"));
        return;
      }

      if (method === "GET" && pathname === "/api/waitlist") {
        await ensureWaitlistLoaded();
        sendJson(res, 200, {
          totalCount: WAITLIST_BASE_COUNT + waitlistEntries.size,
        });
        return;
      }

      if (method === "POST" && pathname === "/api/waitlist") {
        const body = await readJsonBody(req);
        const parsed = parseWaitlistRequest(body);
        await ensureWaitlistLoaded();

        const key = parsed.email.toLowerCase();
        const existing = waitlistEntries.get(key);
        if (existing) {
          sendJson(res, 200, {
            ok: true,
            position: existing.position,
            totalCount: WAITLIST_BASE_COUNT + waitlistEntries.size,
            email: existing.email,
            role: existing.role,
            inviteUrl: `/waitlist?ref=${existing.position}`,
          });
          return;
        }

        const position = WAITLIST_BASE_COUNT + waitlistEntries.size + 1;
        const entry: WaitlistEntry = {
          email: parsed.email,
          role: parsed.role,
          position,
          createdAt: new Date().toISOString(),
        };
        waitlistEntries.set(key, entry);

        try {
          await mkdir(cacheDir, { recursive: true });
          await appendFile(waitlistPath, JSON.stringify(entry) + "\n", "utf8");
        } catch (persistErr) {
          if (!isErrnoCode(persistErr, ["EACCES", "EROFS", "EPERM"])) {
            throw persistErr;
          }
        }

        sendJson(res, 201, {
          ok: true,
          position,
          totalCount: WAITLIST_BASE_COUNT + waitlistEntries.size,
          email: entry.email,
          role: entry.role,
          inviteUrl: `/waitlist?ref=${position}`,
        });
        return;
      }

      if (method === "GET" && pathname.startsWith("/assets/")) {
        const assetsRoot = resolve(__dirname, "ui", "assets");
        let relPath: string;
        try {
          relPath = decodeURIComponent(pathname.slice("/assets/".length));
        } catch {
          sendJson(res, 400, { error: "Malformed URL encoding in asset path" });
          return;
        }
        const filePath = resolve(assetsRoot, relPath);
        if (!filePath.startsWith(assetsRoot + sep)) {
          sendJson(res, 400, { error: "Invalid asset path" });
          return;
        }
        const ext = extname(filePath).toLowerCase();
        const mimeTypes: Record<string, string> = {
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".png": "image/png",
          ".svg": "image/svg+xml",
          ".webp": "image/webp",
        };
        const contentType = mimeTypes[ext];
        if (!contentType) {
          sendJson(res, 404, { error: "Not found" });
          return;
        }
        try {
          const data = await readFile(filePath);
          res.writeHead(200, {
            "Content-Type": contentType,
            "Content-Length": data.byteLength,
            "Cache-Control": "public, max-age=3600",
          });
          res.end(data);
        } catch (err) {
          if (isErrnoCode(err, ["ENOENT"])) {
            sendJson(res, 404, { error: "Not found" });
            return;
          }
          throw err;
        }
        return;
      }

      if (method === "POST" && pathname === "/api/plan") {
        const body = await readJsonBody(req);
        const { parsed } = parseCommonClipRequest(body, { maxSec: 90, maxClipsCap: 20 });

        const service = new ClipService({
          captionService,
          mediaProvider,
          segmenter: createSegmenter(parsed.segmenterMode),
          refiner,
          cutter,
          telemetrySink,
        });

        const plan = await service.planClips(parsed.videoId, {
          minDurationMs: parsed.minDurationMs,
          maxDurationMs: parsed.maxDurationMs,
          maxClips: parsed.maxClips,
          language: parsed.language,
        });

        const subtitleOptions =
          plan.timeline.words && plan.timeline.words.length > 0
            ? { wordCues: plan.timeline.words, maxWordsPerCue: 6 }
            : { maxWordsPerCue: 6 };

        sendJson(res, 200, {
          videoId: plan.videoId,
          language: plan.timeline.language,
          isAutoGenerated: plan.timeline.isAutoGenerated,
          cueCount: plan.timeline.cues.length,
          proposals: plan.proposals.map((p) => ({
            id: p.id,
            startMs: p.startMs,
            endMs: p.endMs,
            startFormatted: formatMs(p.startMs),
            endFormatted: formatMs(p.endMs),
            durationSec: Number(((p.endMs - p.startMs) / 1000).toFixed(1)),
            score: p.score,
            reason: p.reason,
            transcript: extractTranscriptForSpan(plan.timeline, p.startMs, p.endMs),
            cues: sliceClipCues(plan.timeline.cues, p.startMs, p.endMs, subtitleOptions).map(
              (cue) => ({
                startMs: cue.startMs,
                endMs: cue.endMs,
                text: cue.text,
              }),
            ),
          })),
          telemetry: plan.telemetry,
        });
        return;
      }

      if (method === "POST" && pathname === "/api/export") {
        const body = await readJsonBody(req);
        const parsed = parseExportRequest(body);
        const media = await mediaProvider.acquire(parsed.videoId);

        if (parsed.startMs >= media.durationMs) {
          throw new BadRequestError(
            `Field 'startMs' (${parsed.startMs}) must be less than media duration (${media.durationMs}ms)`,
          );
        }

        const clampedEndMs = Math.min(parsed.endMs, media.durationMs);
        const runId = randomBytes(6).toString("hex");
        const outDir = join(clipsDir, parsed.videoId, runId);
        const clipId = createClipId(parsed.videoId, 0);

        const rendered = await cutter.exportEditedClip({
          mediaPath: media.filePath,
          outDir,
          clipId,
          startMs: parsed.startMs,
          endMs: clampedEndMs,
          aspect: parsed.aspect,
          framing: parsed.framing,
          style: parsed.style,
          cues: parsed.cues,
        });

        sendJson(res, 200, {
          runId,
          videoId: parsed.videoId,
          url: clipMediaUrl(parsed.videoId, runId, rendered.filePath),
          vttUrl: rendered.vttFilePath
            ? clipMediaUrl(parsed.videoId, runId, rendered.vttFilePath)
            : null,
          srtUrl: clipMediaUrl(parsed.videoId, runId, rendered.captionFilePath),
          width: rendered.width ?? null,
          height: rendered.height ?? null,
          aspect: parsed.aspect,
          framing: parsed.framing,
          style: parsed.style,
          durationSec: Number((rendered.durationMs / 1000).toFixed(1)),
          captionModeApplied: rendered.captionModeApplied,
        });
        return;
      }

      if (method === "POST" && pathname === "/api/clips") {
        const body = await readJsonBody(req);
        const parsed = parseClipsRequest(body);
        const runId = randomBytes(6).toString("hex");

        const service = new ClipService({
          captionService,
          mediaProvider,
          segmenter: createSegmenter(parsed.segmenterMode),
          refiner,
          cutter,
          telemetrySink,
        });

        const result = await service.createClips({
          urlOrId: parsed.videoId,
          outDir: join(clipsDir, parsed.videoId, runId),
          options: {
            minDurationMs: parsed.minDurationMs,
            maxDurationMs: parsed.maxDurationMs,
            maxClips: parsed.maxClips,
            language: parsed.language,
            aspect: parsed.aspect,
            framing: parsed.framing,
            captionMode: parsed.captionMode,
          },
        });

        lastRunTelemetry = result.telemetry;

        sendJson(res, 200, {
          videoId: result.videoId,
          language: result.timeline.language,
          isAutoGenerated: result.timeline.isAutoGenerated,
          cueCount: result.timeline.cues.length,
          clips: result.clips.map((clip) =>
            serializeRenderedClip(clip, result.videoId, runId, parsed.aspect),
          ),
          telemetry: result.telemetry,
        });
        return;
      }

      if ((method === "GET" || method === "HEAD") && pathname.startsWith("/api/media/clips/")) {
        const rest = pathname.slice("/api/media/clips/".length);
        const parts = rest.split("/");
        if (parts.length !== 3) {
          sendJson(res, 400, { error: "Invalid clip media path" });
          return;
        }

        let rawVideoId: string;
        let rawRunId: string;
        let rawFilename: string;
        try {
          rawVideoId = decodeURIComponent(parts[0]!);
          rawRunId = decodeURIComponent(parts[1]!);
          rawFilename = decodeURIComponent(parts[2]!);
        } catch {
          sendJson(res, 400, { error: "Malformed URL encoding in clip path" });
          return;
        }

        if (
          !isVideoId(rawVideoId) ||
          !RUN_ID_REGEX.test(rawRunId) ||
          !CLIP_FILENAME_REGEX.test(rawFilename)
        ) {
          sendJson(res, 400, { error: "Invalid clip identifier or filename" });
          return;
        }

        const clipsRoot = resolve(clipsDir);
        const filePath = resolve(clipsRoot, rawVideoId, rawRunId, rawFilename);
        if (!filePath.startsWith(`${clipsRoot}${sep}`)) {
          sendJson(res, 400, { error: "Invalid clip path" });
          return;
        }

        let fileStat;
        try {
          fileStat = await stat(filePath);
        } catch (err) {
          if (isErrnoCode(err, ["ENOENT", "ENOTDIR"])) {
            sendJson(res, 404, { error: "Clip file not found" });
            return;
          }
          throw err;
        }

        if (!fileStat.isFile()) {
          sendJson(res, 404, { error: "Clip file not found" });
          return;
        }

        const totalSize = fileStat.size;
        const contentType = getClipMediaContentType(rawFilename);
        const byteRange = parseByteRange(req.headers.range, totalSize);

        if (byteRange.kind === "unsatisfiable") {
          res.writeHead(416, {
            "Content-Range": `bytes */${totalSize}`,
            "Accept-Ranges": "bytes",
          });
          res.end();
          return;
        }

        if (byteRange.kind === "satisfiable") {
          const chunkLength = byteRange.end - byteRange.start + 1;
          res.writeHead(206, {
            "Content-Type": contentType,
            "Content-Range": `bytes ${byteRange.start}-${byteRange.end}/${totalSize}`,
            "Accept-Ranges": "bytes",
            "Content-Length": chunkLength,
          });
          if (method === "HEAD") {
            res.end();
            return;
          }
          await streamFileToResponse(filePath, { start: byteRange.start, end: byteRange.end }, res);
          return;
        }

        res.writeHead(200, {
          "Content-Type": contentType,
          "Accept-Ranges": "bytes",
          "Content-Length": totalSize,
        });
        if (method === "HEAD" || totalSize === 0) {
          res.end();
          return;
        }
        await streamFileToResponse(filePath, undefined, res);
        return;
      }

      if (method === "GET" && pathname === "/api/benchmarks") {
        const report = await loadSavedBenchmarkReport(benchmarksPath);
        sendJson(res, 200, { report, lastTelemetry: lastRunTelemetry });
        return;
      }

      if (method === "POST" && pathname === "/api/benchmarks/run") {
        const body = await readJsonBody(req, true);
        const parsed = parseBenchmarkRunRequest(body);
        const report = await runBenchmarks({
          iterations: parsed.iterations,
          includeEncoding: parsed.includeEncoding,
          includeLive: parsed.includeLive,
          cacheDir,
        });

        if (benchmarksPath.trim().length > 0) {
          try {
            await saveBenchmarkReport(report, benchmarksPath);
          } catch (persistErr) {
            if (!isErrnoCode(persistErr, ["EACCES", "EROFS", "EPERM"])) {
              throw persistErr;
            }
          }
        }

        sendJson(res, 200, { report });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (!res.headersSent) {
        const mapped = mapErrorStatus(err);
        sendJson(res, mapped.status, { error: mapped.message });
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  });
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const port = Number.parseInt(process.env["PORT"] ?? "3000", 10);
  const server = createAppServer();
  server.listen(port, "127.0.0.1", () => {
    process.stdout.write(`Virality UI listening on http://127.0.0.1:${port}\n`);
  });
}
