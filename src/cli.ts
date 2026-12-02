import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { InHouseInnertubeProvider } from "./caption/providers/innertube-android.ts";
import { CaptionService } from "./caption/service.ts";
import { FfmpegVideoCutter } from "./clip/cutter/ffmpeg.ts";
import type { ClipSegmenter } from "./clip/ports.ts";
import { FfmpegSilenceBoundaryRefiner } from "./clip/refiner/ffmpeg-silence.ts";
import {
  LlmSemanticSegmenter,
  OpenAiCompatibleLlmClient,
} from "./clip/segmenter/llm-semantic.ts";
import { PauseSemanticSegmenter } from "./clip/segmenter/pause-semantic.ts";
import { ClipService } from "./clip/service.ts";
import type { CaptionRenderMode } from "./clip/types.ts";
import { YouTubeYtDlpMediaProvider } from "./media/youtube-ytdlp.ts";
import { JsonLineTelemetrySink } from "./telemetry/collector.ts";

interface CliArgs {
  readonly youtubeUrl: string;
  readonly outDir: string;
  readonly cacheDir: string;
  readonly minDurationMs: number;
  readonly maxDurationMs: number;
  readonly maxClips: number;
  readonly language: string;
  readonly captionMode: CaptionRenderMode;
  readonly segmenterMode: "auto" | "llm" | "pause";
}

function parsePositiveInt(flag: string, value: string | undefined): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid integer for ${flag}: ${value ?? "<missing>"}`);
  }
  return parsed;
}

function parseCaptionMode(value: string | undefined): CaptionRenderMode {
  if (value === "auto" || value === "burn" || value === "soft" || value === "sidecar") {
    return value;
  }
  throw new Error(`Invalid --caption-mode: ${value ?? "<missing>"}`);
}

function parseSegmenterMode(value: string | undefined): "auto" | "llm" | "pause" {
  if (value === "auto" || value === "llm" || value === "pause") {
    return value;
  }
  throw new Error(`Invalid --segmenter: ${value ?? "<missing>"}`);
}

export function parseCliArgs(argv: readonly string[]): CliArgs {
  let youtubeUrl: string | null = null;
  let outDir = "./clips";
  let cacheDir = "./.cache/media";
  let minSec = 20;
  let maxSec = 90;
  let maxClips = 5;
  let language = "en";
  let captionMode: CaptionRenderMode = "auto";
  let segmenterMode: "auto" | "llm" | "pause" = "auto";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) {
      if (youtubeUrl !== null) {
        throw new Error(`Unexpected positional argument: ${arg}`);
      }
      youtubeUrl = arg;
      continue;
    }

    const next = argv[++i];
    switch (arg) {
      case "--out":
        if (!next) throw new Error("Missing value for --out");
        outDir = next;
        break;
      case "--cache":
        if (!next) throw new Error("Missing value for --cache");
        cacheDir = next;
        break;
      case "--min-sec":
        minSec = parsePositiveInt(arg, next);
        break;
      case "--max-sec":
        maxSec = parsePositiveInt(arg, next);
        break;
      case "--max-clips":
        maxClips = parsePositiveInt(arg, next);
        break;
      case "--lang":
        if (!next) throw new Error("Missing value for --lang");
        language = next;
        break;
      case "--caption-mode":
        captionMode = parseCaptionMode(next);
        break;
      case "--segmenter":
        segmenterMode = parseSegmenterMode(next);
        break;
      default:
        throw new Error(`Unknown flag: ${arg}`);
    }
  }

  if (!youtubeUrl) {
    throw new Error(
      "Usage: virality <youtube-url> [--out ./clips] [--min-sec 20] [--max-sec 90] [--max-clips 5] [--lang en] [--caption-mode auto|burn|soft|sidecar] [--segmenter auto|llm|pause]",
    );
  }

  return {
    youtubeUrl,
    outDir,
    cacheDir,
    minDurationMs: minSec * 1000,
    maxDurationMs: maxSec * 1000,
    maxClips,
    language,
    captionMode,
    segmenterMode,
  };
}

function buildSegmenter(mode: "auto" | "llm" | "pause"): ClipSegmenter {
  const pauseSegmenter = new PauseSemanticSegmenter();
  if (mode === "pause") {
    return pauseSegmenter;
  }

  const apiKey = process.env["LLM_API_KEY"] ?? process.env["OPENAI_API_KEY"];
  if (!apiKey) {
    if (mode === "llm") {
      throw new Error("--segmenter llm requires LLM_API_KEY or OPENAI_API_KEY to be set");
    }
    return pauseSegmenter;
  }

  const baseUrl = process.env["LLM_BASE_URL"];
  const model = process.env["LLM_MODEL"];
  const client = new OpenAiCompatibleLlmClient({
    apiKey,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(model !== undefined ? { model } : {}),
  });

  return new LlmSemanticSegmenter(client, mode === "auto" ? pauseSegmenter : undefined);
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));

  const service = new ClipService({
    captionService: new CaptionService(new InHouseInnertubeProvider()),
    mediaProvider: new YouTubeYtDlpMediaProvider({ cacheDir: args.cacheDir }),
    segmenter: buildSegmenter(args.segmenterMode),
    refiner: new FfmpegSilenceBoundaryRefiner(),
    cutter: new FfmpegVideoCutter(),
    telemetrySink: new JsonLineTelemetrySink(process.stderr),
  });

  const result = await service.createClips({
    urlOrId: args.youtubeUrl,
    outDir: args.outDir,
    options: {
      minDurationMs: args.minDurationMs,
      maxDurationMs: args.maxDurationMs,
      maxClips: args.maxClips,
      language: args.language,
      captionMode: args.captionMode,
    },
  });

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${JSON.stringify({ level: "error", message })}\n`);
    process.exitCode = 1;
  });
}
