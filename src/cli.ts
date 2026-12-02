import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { InHouseInnertubeProvider } from "./caption/providers/innertube-android.ts";
import { CaptionService } from "./caption/service.ts";
import { FfmpegVideoCutter } from "./clip/cutter/ffmpeg.ts";
import { FfmpegSilenceBoundaryRefiner } from "./clip/refiner/ffmpeg-silence.ts";
import {
  createSegmenter,
  parseSegmenterMode,
  type SegmenterMode,
} from "./clip/segmenter/factory.ts";
import { ClipService } from "./clip/service.ts";
import type { CaptionRenderMode, PortraitFraming, VideoAspectMode } from "./clip/types.ts";
import { YouTubeYtDlpMediaProvider } from "./media/youtube-ytdlp.ts";
import { JsonLineTelemetrySink } from "./telemetry/collector.ts";

export interface CliArgs {
  readonly youtubeUrl: string;
  readonly outDir: string;
  readonly cacheDir: string;
  readonly minDurationMs: number;
  readonly maxDurationMs: number;
  readonly maxClips: number;
  readonly language: string;
  readonly captionMode: CaptionRenderMode;
  readonly segmenterMode: SegmenterMode;
  readonly aspect: VideoAspectMode;
  readonly framing: PortraitFraming;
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

function parseAspectMode(value: string | undefined): VideoAspectMode {
  if (value === "portrait" || value === "landscape") {
    return value;
  }
  throw new Error(`Invalid --aspect: ${value ?? "<missing>"}`);
}

function parseFramingMode(value: string | undefined): PortraitFraming {
  if (value === "crop" || value === "blur-pad") {
    return value;
  }
  throw new Error(`Invalid --framing: ${value ?? "<missing>"}`);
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
  let segmenterMode: SegmenterMode = "auto";
  let aspect: VideoAspectMode = "portrait";
  let framing: PortraitFraming = "crop";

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
      case "--aspect":
        aspect = parseAspectMode(next);
        break;
      case "--framing":
        framing = parseFramingMode(next);
        break;
      default:
        throw new Error(`Unknown flag: ${arg}`);
    }
  }

  if (!youtubeUrl) {
    throw new Error(
      "Usage: virality <youtube-url> [--out ./clips] [--min-sec 20] [--max-sec 90] [--max-clips 5] [--lang en] [--caption-mode auto|burn|soft|sidecar] [--segmenter auto|hybrid|viral|llm|pause] [--aspect portrait|landscape] [--framing crop|blur-pad]",
    );
  }

  if (maxSec < minSec) {
    throw new Error(`--max-sec (${maxSec}) must be >= --min-sec (${minSec})`);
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
    aspect,
    framing,
  };
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));

  const service = new ClipService({
    captionService: new CaptionService(new InHouseInnertubeProvider()),
    mediaProvider: new YouTubeYtDlpMediaProvider({ cacheDir: args.cacheDir }),
    segmenter: createSegmenter(args.segmenterMode),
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
      aspect: args.aspect,
      framing: args.framing,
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
