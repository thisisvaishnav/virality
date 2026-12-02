import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { InHouseInnertubeProvider } from "./caption/providers/innertube-android.ts";
import type { CaptionProvider } from "./caption/providers/port.ts";
import { CaptionService } from "./caption/service.ts";
import {
  CaptionsDisabledError,
  InvalidVideoUrlError,
  RateLimitedError,
  UpstreamSchemaChangedError,
  type CaptionTimeline,
} from "./caption/types.ts";
import { FfmpegVideoCutter } from "./clip/cutter/ffmpeg.ts";
import type { ClipSegmenter } from "./clip/ports.ts";
import { FfmpegSilenceBoundaryRefiner } from "./clip/refiner/ffmpeg-silence.ts";
import {
  LlmSegmentationError,
  LlmSemanticSegmenter,
  OpenAiCompatibleLlmClient,
} from "./clip/segmenter/llm-semantic.ts";
import { PauseSemanticSegmenter } from "./clip/segmenter/pause-semantic.ts";
import { ClipService } from "./clip/service.ts";
import { YouTubeYtDlpMediaProvider } from "./media/youtube-ytdlp.ts";
import { JsonLineTelemetrySink } from "./telemetry/collector.ts";
import type { TelemetrySink } from "./telemetry/types.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_PATH = join(__dirname, "ui", "index.html");

export interface ServerDependencies {
  readonly captionProvider?: CaptionProvider;
  readonly telemetrySink?: TelemetrySink;
  readonly cacheDir?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function formatMs(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const millis = ms % 1000;
  const mmss = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
  return hours > 0 ? `${hours}:${mmss}` : mmss;
}

function extractSpanTranscript(timeline: CaptionTimeline, startMs: number, endMs: number): string {
  return timeline.cues
    .filter((cue) => cue.endMs > startMs && cue.startMs < endMs)
    .map((cue) => cue.text)
    .join(" ")
    .trim();
}

function selectSegmenter(mode: string): ClipSegmenter {
  const pause = new PauseSemanticSegmenter();
  if (mode === "pause") return pause;

  const apiKey = process.env["LLM_API_KEY"] ?? process.env["OPENAI_API_KEY"];
  if (!apiKey) {
    if (mode === "llm") {
      throw new LlmSegmentationError("LLM segmenter requires LLM_API_KEY or OPENAI_API_KEY");
    }
    return pause;
  }

  const baseUrl = process.env["LLM_BASE_URL"];
  const model = process.env["LLM_MODEL"];
  const client = new OpenAiCompatibleLlmClient({
    apiKey,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(model !== undefined ? { model } : {}),
  });

  return new LlmSemanticSegmenter(client, mode === "auto" ? pause : undefined);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(raw) as unknown;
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
  if (err instanceof InvalidVideoUrlError) {
    return { status: 400, message: err.message };
  }
  if (err instanceof CaptionsDisabledError) {
    return { status: 422, message: err.message };
  }
  if (err instanceof RateLimitedError) {
    return { status: 429, message: err.message };
  }
  if (err instanceof UpstreamSchemaChangedError || err instanceof LlmSegmentationError) {
    return { status: 502, message: err.message };
  }
  return {
    status: 500,
    message: err instanceof Error ? err.message : String(err),
  };
}

export function createAppServer(deps: ServerDependencies = {}): Server {
  const captionService = new CaptionService(deps.captionProvider ?? new InHouseInnertubeProvider());
  const mediaProvider = new YouTubeYtDlpMediaProvider({
    cacheDir: deps.cacheDir ?? "./.cache/media",
  });
  const refiner = new FfmpegSilenceBoundaryRefiner();
  const cutter = new FfmpegVideoCutter();
  const telemetrySink = deps.telemetrySink ?? new JsonLineTelemetrySink(process.stderr);

  return createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const url = req.url ?? "/";

    if (method === "GET" && url === "/") {
      const html = await readFile(INDEX_HTML_PATH, "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (method === "POST" && url === "/api/plan") {
      try {
        const body = await readJsonBody(req);
        if (!isRecord(body) || typeof body["youtubeUrl"] !== "string") {
          sendJson(res, 400, { error: "Missing required 'youtubeUrl' string" });
          return;
        }

        const minSec = typeof body["minSec"] === "number" && body["minSec"] > 0 ? body["minSec"] : 20;
        const maxSec = typeof body["maxSec"] === "number" && body["maxSec"] > minSec ? body["maxSec"] : 90;
        const maxClips =
          typeof body["maxClips"] === "number" && body["maxClips"] > 0 ? Math.min(20, body["maxClips"]) : 5;
        const language = typeof body["language"] === "string" && body["language"].trim() ? body["language"].trim() : "en";
        const segmenterMode = typeof body["segmenter"] === "string" ? body["segmenter"] : "auto";

        const service = new ClipService({
          captionService,
          mediaProvider,
          segmenter: selectSegmenter(segmenterMode),
          refiner,
          cutter,
          telemetrySink,
        });

        const plan = await service.planClips(body["youtubeUrl"], {
          minDurationMs: Math.round(minSec * 1000),
          maxDurationMs: Math.round(maxSec * 1000),
          maxClips,
          language,
        });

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
            transcript: extractSpanTranscript(plan.timeline, p.startMs, p.endMs),
          })),
          telemetry: plan.telemetry,
        });
      } catch (err) {
        const mapped = mapErrorStatus(err);
        sendJson(res, mapped.status, { error: mapped.message });
      }
      return;
    }

    sendJson(res, 404, { error: "Not found" });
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
