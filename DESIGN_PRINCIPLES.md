# Virality design principles and architecture

This document defines the architectural decisions, module boundaries, data contracts, and reliability rules for `virality`. The system turns a YouTube URL or video ID into 9:16 portrait MP4 clips, `.srt` and `.vtt` subtitle sidecars, and per-function timing telemetry. Measured benchmarks and reproduction data live in [benchmark notes in `notes/README.md`](notes/README.md) and [raw benchmark output in `notes/benchmarks.json`](notes/benchmarks.json).

## Confirmed stack decisions

### Caption extraction

- **Chosen approach.** `InHouseInnertubeProvider` calls YouTube Innertube with the `ANDROID` client context and parses `timedtext` XML directly.
- **Step 1.** Send `POST https://www.youtube.com/youtubei/v1/player?prettyPrint=false` with `ANDROID` client metadata to resolve `captionTracks`.
- **Step 2.** Download the selected track `baseUrl` (`timedtext` XML) and parse cues into integer milliseconds.
- **Rationale.** Cold extraction takes roughly 0.3 to 0.9 seconds at zero API fee and keeps full control over timeouts, headers, and XML parsing.
- **Rejected YouTube Data API v3.** The `captions.download` endpoint requires video-owner OAuth and cannot read arbitrary public videos.
- **Rejected `watch` HTML scraping.** YouTube returns empty 0-byte `timedtext` responses for web `baseUrl` links without PO tokens.
- **Trade-off.** Innertube `ANDROID` requests depend on YouTube payload fields and can hit IP rate limits (`429`) at high volume. The codebase mitigates this through the `CaptionProvider` interface, `(videoId, language)` caching in `CaptionService`, and explicit `RateLimitedError` and `UpstreamSchemaChangedError` errors.

### Full portrait pipeline

- **Media acquisition.** `YouTubeYtDlpMediaProvider` probes `yt-dlp` and falls back to `uvx yt-dlp` to cache one 720p H.264 MP4 per `VideoId` instead of running `yt-dlp --download-sections` per clip.
- **Viral clip selection.** `ViralHeuristicSegmenter` scores candidate spans with precomputed `Int32Array` prefix sums and 100-bucket selection, and `HybridViralSegmenter` adds a bounded top-K LLM rerank instead of sending whole transcripts to an LLM.
- **Boundary refinement.** `FfmpegSilenceBoundaryRefiner` runs `ffmpeg` `silencedetect` on 2-second edge windows and snaps clip boundaries to silence midpoints with 20 ms audio fades.
- **Portrait encoding.** `FfmpegVideoCutter` defaults to `720x1280` 9:16 H.264 (`libx264` `-preset veryfast`, `yuv420p`, `aac` `128k`, `-movflags +faststart`) across up to 3 parallel `ffmpeg` workers instead of single-threaded `1080x1920` encoding.
- **Telemetry and playback.** `TelemetryCollector` records 0.001 ms timings per function, and `src/server.ts` serves a dual-section UI (`src/ui/index.html`) backed by HTTP `206` byte-range streaming and `.vtt` `<track>` captions.

## Core architectural principles

### Single owner per state

Each mutable state store and external integration has one owning module.

- **Caption state.** `CaptionService` (`src/caption/service.ts`) is the only owner of in-memory `(videoId, language)` caching and `CaptionProvider` orchestration. `InHouseInnertubeProvider` (`src/caption/providers/innertube-android.ts`) is the only module that knows about `INNERTUBE_ANDROID_CONFIG`, `clientVersion`, `timedtext` XML, and entity decoding. Callers invoke `captionService.getCaptions(urlOrId, opts)` instead of importing XML parsers or YouTube URL regexes.
- **Media cache and download coalescing.** `YouTubeYtDlpMediaProvider` (`src/media/youtube-ytdlp.ts`) is the only owner of `<cacheDir>/<videoId>.mp4` downloads and its `inFlight` map. Concurrent `acquire(videoId, telemetry)` calls for the same `VideoId` share one pending `Promise<MediaAsset>` so parallel requests never write the same MP4 twice. `resolveYtDlpCommand` caches the detected `yt-dlp` or `uvx yt-dlp` executable once per process.
- **Pipeline coordination.** `ClipService` (`src/clip/service.ts`) coordinates `planClips` and `createClips` across `CaptionService`, `ClipSegmenter`, `MediaProvider`, `BoundaryRefiner`, `VideoCutter`, and `TelemetryCollector`.
- **Segmenter and LLM configuration.** `src/clip/segmenter/factory.ts` (`createSegmenter` and `resolveLlmConfigFromEnv`) is the single owner of segmenter mode routing and API key resolution (`LLM_API_KEY`, then `GEMINI_API_KEY`, then `OPENAI_API_KEY`) for `src/cli.ts`, `src/server.ts`, and `src/benchmark/runner.ts`.
- **Per-run clip isolation.** For every `POST /api/clips` request, `src/server.ts` generates a 12-hex-character `runId` (`randomBytes(6).toString("hex")`) and isolates outputs under `<clipsDir>/<videoId>/<runId>/`. Concurrent requests for the same `VideoId` never overwrite MP4, VTT, or SRT files mid-stream.
- **Run telemetry.** `ClipService` creates one `TelemetryCollector` (`src/telemetry/collector.ts`) per run and passes its `TelemetryScope` through every stage. Components executed outside `ClipService` default to `NOOP_TELEMETRY_SCOPE`.

### Normalize at the boundary

External inputs enter through typed boundary parsers so internal modules never convert units or re-parse URLs.

- **Video identifier parsing.** `parseVideoId` (`src/caption/video-id.ts`) parses `youtube.com` (`/watch`, `/shorts/`, `/embed/`, `/live/`), `m.youtube.com`, `music.youtube.com`, `youtu.be` links, and raw 11-character IDs into the branded `VideoId` type.
- **Integer millisecond timelines.** `parseTimedtextXml` (`src/caption/providers/innertube-android.ts`) normalizes both `srv3` `<p t="ms" d="ms">` (with word-level `<s t="offsetMs">` tokens) and `<text start="sec" dur="sec">` XML into non-overlapping `CaptionCue` entries using integer `startMs` and `endMs`.
- **Sentence cue grouping.** When `srv3` word tokens are present, `groupWordTokensToCues` merges words into sentence cues, clamps overlapping end times to the next token start (with `MIN_CUE_DURATION_MS = 50`), strips non-speech tags such as `[music]`, and caps unpunctuated streams at 18 words or 10 seconds.

### Keep dependencies behind ports

Pipeline stages depend on interfaces rather than concrete implementations:

- `CaptionProvider` (`src/caption/providers/port.ts`) isolates Innertube behind `fetch(videoId, language, telemetry)`.
- `ClipSegmenter`, `BoundaryRefiner`, and `VideoCutter` (`src/clip/ports.ts`) isolate segmentation, `ffmpeg` silence detection, and video encoding behind stable async contracts.
- `MediaProvider` (`src/media/port.ts`) isolates `yt-dlp` acquisition behind `acquire(videoId, telemetry)`.
- `TelemetrySink` (`src/telemetry/types.ts`) decouples metric emission (`NoopTelemetrySink`, `InMemoryTelemetrySink`, `JsonLineTelemetrySink`) from collection.

### Explicit typed failure modes

Adapters never return silent empty results on upstream failures. `src/server.ts` (`mapErrorStatus`) maps each typed error to an explicit HTTP status code:

- `InvalidVideoUrlError` (`InvalidVideoUrl`) and `BadRequestError` map to HTTP `400`.
- `CaptionsDisabledError` (`CaptionsDisabled`) maps to HTTP `422`.
- `RateLimitedError` (`RateLimited`) maps to HTTP `429`.
- `UpstreamSchemaChangedError` (`UpstreamSchemaChanged`), `LlmSegmentationError`, and `MediaAcquisitionError` map to HTTP `502`.
- `VideoCutError` maps to HTTP `500`.

## Viral selection strategy

`createSegmenter` (`src/clip/segmenter/factory.ts`) routes across five `SegmenterMode` values (`"auto"`, `"hybrid"`, `"viral"`, `"llm"`, `"pause"`).

1. **Sentence grouping and prefix sums.** `ViralHeuristicSegmenter` (`src/clip/segmenter/viral-heuristic.ts`) groups cues in `groupIntoSentenceUnits` on sentence punctuation, `pauseThresholdMs` (default `350` ms), or `maxMergedWords` (`35`). `analyzeUnit` flags question hooks, topic shifts, explicit numbers and metrics, payoff terms, dangling endings, unresolved openers, filler noise, intro greetings, and outro calls to action. `buildPrefixSums` stores cumulative `Int32Array` counts so `evaluateSpan` scores each `[minDurationMs, maxDurationMs]` window in `O(1)` time.
2. **Weighted scoring and 100-bucket selection.** `evaluateSpan` weights `hookScore` (`0.30`), `payoffScore` (`0.22`), `densityScore` (`0.18`), `boundaryScore` (`0.20`), and `durationScore` (`0.10`), minus `introOutroPenalty` (`0.55`). `selectTopNonOverlapping` partitions spans into 100 score buckets (`SCORE_BUCKETS`). Standalone `propose` uses `"strict"` mode to emit non-overlapping chronological `ClipProposal` items.
3. **Top-K hybrid funnel.** When `"auto"` detects an API key (or when `"hybrid"` is requested), `HybridViralSegmenter` (`src/clip/segmenter/hybrid-viral.ts`) runs a two-stage funnel:
   - **Stage 1.** `ViralHeuristicSegmenter.proposeCandidates` uses `"iou"` mode to select up to `Math.max(opts.maxClips * 3, 10)` candidates. It seeds strictly non-overlapping top spans up to `opts.maxClips` first, then fills remaining slots while keeping candidate `IoU <= 0.35`.
   - **Stage 2.** `HybridViralSegmenter` truncates each candidate digest to `MAX_SNIPPET_CHARS` (`900`) characters and prompts `LlmClient.completeJson` (`segment.hybridLlmRerank`) to pick from `C0..C(k-1)`. Prompt size stays constant even on multi-hour transcripts, and the model cannot return invalid timestamps.
4. **Fallback and clean backfill chain.**
   - If `resolveLlmConfigFromEnv` finds no key, `"auto"` returns `ViralHeuristicSegmenter` directly (`"hybrid"` and `"llm"` throw `LlmSegmentationError`).
   - If `proposeCandidates` produces at most 1 candidate, `HybridViralSegmenter` skips the remote LLM call.
   - If the LLM request errors or `parseHybridPicks` yields zero valid picks, `HybridViralSegmenter` falls back to strict non-overlapping `ViralHeuristicSegmenter` picks.
   - If the LLM returns fewer than `opts.maxClips` valid picks, `HybridViralSegmenter` fills remaining non-overlapping slots from clean heuristic candidates (`introOutroPenalty === 0` preferred).

## Module tree and canonical data contracts

### Repository layout

```text
src/
  caption/
    types.ts                  # VideoId, CaptionCue, CaptionTimeline, caption domain errors
    video-id.ts               # Pure URL and 11-char ID parser (isVideoId, parseVideoId)
    service.ts                # CaptionService (in-memory cache, provider orchestration)
    providers/
      port.ts                 # CaptionProvider interface
      innertube-android.ts    # InHouseInnertubeProvider, INNERTUBE_ANDROID_CONFIG, parseTimedtextXml
  clip/
    types.ts                  # ClipId, ClipOptions, ClipProposal, RefinedClip, RenderedClip
    ports.ts                  # ClipSegmenter, BoundaryRefiner, CutExecutionOptions, VideoCutter
    service.ts                # ClipService (planClips and createClips orchestration)
    segmenter/
      factory.ts              # SegmenterMode, resolveLlmConfigFromEnv, createSegmenter
      viral-heuristic.ts      # ViralHeuristicSegmenter (prefix sums + 100-bucket selection)
      hybrid-viral.ts         # HybridViralSegmenter (top-K Stage 1 + LLM Stage 2 + backfill)
      llm-semantic.ts         # OpenAiCompatibleLlmClient, LlmSemanticSegmenter
      pause-semantic.ts       # PauseSemanticSegmenter baseline
    refiner/
      ffmpeg-silence.ts       # FfmpegSilenceBoundaryRefiner (2s silencedetect windows + fades)
    cutter/
      ffmpeg.ts               # FfmpegVideoCutter (720x1280 portrait default, bounded parallel ffmpeg)
      srt.ts                  # sliceClipCues, buildClipSrt, buildClipVtt
  media/
    port.ts                   # MediaAsset, MediaProvider, MediaAcquisitionError
    ffprobe.ts                # probeDurationMs, probeVideoStream
    youtube-ytdlp.ts          # YouTubeYtDlpMediaProvider, resolveYtDlpCommand
  telemetry/
    types.ts                  # TelemetryStage, FunctionTimingSummary, PipelineTelemetry
    collector.ts              # TelemetryCollector, roundMs, TelemetryScope, sinks
  benchmark/
    types.ts                  # BenchmarkReport, SegmenterBenchmarkRow, EncoderBenchmarkRow
    corpus.ts                 # DEFAULT_VIRAL_CORPUS, buildScaleTimeline, evaluateProposals
    runner.ts                 # runBenchmarks, benchmarkSegmenters, load/save report JSON
    cli.ts                    # pnpm benchmark CLI entrypoint
  ui/
    index.html                # Dual-section UI (Viral Portrait Clips + Telemetry & Benchmarks)
  server.ts                   # createAppServer (REST API, runId isolation, HTTP 206 range streaming)
  cli.ts                      # virality CLI entrypoint
  shared.ts                   # isRecord, extractTranscriptForSpan
```

### Canonical data contracts

Caption contracts in `src/caption/types.ts` and `src/caption/providers/port.ts`:

```ts
export type VideoId = string & { readonly __brand: "VideoId" };

export interface CaptionCue {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
}

export interface CaptionTimeline {
  readonly videoId: VideoId;
  readonly language: string;
  readonly isAutoGenerated: boolean;
  readonly cues: readonly CaptionCue[];
}

export interface CaptionProvider {
  readonly name: string;
  fetch(videoId: VideoId, language: string, telemetry?: TelemetryScope): Promise<CaptionTimeline>;
}
```

Clip pipeline contracts in `src/clip/types.ts` (`aspect` defaults to `"portrait"` at `720x1280`, and `framing` defaults to `"crop"`):

```ts
export type ClipId = string & { readonly __brand: "ClipId" };
export type CaptionRenderMode = "auto" | "burn" | "soft" | "sidecar";
export type VideoAspectMode = "portrait" | "landscape";
export type PortraitFraming = "crop" | "blur-pad";

export interface ClipProposal {
  readonly id: ClipId;
  readonly startMs: number;
  readonly endMs: number;
  readonly score: number;
  readonly reason: string;
}

export interface RefinedClip {
  readonly id: ClipId;
  readonly startMs: number;
  readonly endMs: number;
  readonly preRollFadeMs: number;
  readonly postRollFadeMs: number;
}

export interface RenderedClip {
  readonly id: ClipId;
  readonly filePath: string;
  readonly captionFilePath: string;
  readonly vttFilePath?: string;
  readonly captionModeApplied: Exclude<CaptionRenderMode, "auto">;
  readonly aspect?: VideoAspectMode;
  readonly width?: number;
  readonly height?: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly score?: number;
  readonly reason?: string;
  readonly transcript?: string;
}
```

Telemetry contracts in `src/telemetry/types.ts`:

```ts
export type TelemetryStage =
  | "caption.fetch"
  | "clip.segment"
  | "media.acquire"
  | "clip.refine"
  | "clip.cut"
  | "pipeline.total";

export interface FunctionTimingSummary {
  readonly fn: string;
  readonly stage: TelemetryStage;
  readonly calls: number;
  readonly totalMs: number;
  readonly avgMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly pctOfTotal: number;
}

export interface PipelineTelemetry {
  readonly videoId: string;
  readonly captionFetchMs: number;
  readonly segmentationMs: number;
  readonly mediaAcquisitionMs: number;
  readonly boundaryRefinementMs: number;
  readonly videoCutAndCaptionMs: number;
  readonly totalMs: number;
  readonly perClip: readonly ClipCutMetric[];
  readonly events: readonly TelemetryEvent[];
  readonly functions: readonly FunctionTimingMetric[];
  readonly functionSummary: readonly FunctionTimingSummary[];
}
```

## Dual-section web UI and CLI entrypoints

- **CLI (`src/cli.ts`).** `parseCliArgs` exposes `--out`, `--cache`, `--min-sec`, `--max-sec`, `--max-clips`, `--lang`, `--caption-mode`, `--segmenter`, `--aspect`, and `--framing`. Defaults target `portrait` (`720x1280`), `crop`, `"auto"` captions, and `"auto"` segmentation.
- **HTTP server (`src/server.ts`).** `createAppServer` serves `GET /` (`src/ui/index.html`), `POST /api/plan`, `POST /api/clips`, `GET` and `HEAD` `/api/media/clips/:videoId/:runId/:filename`, `GET /api/benchmarks`, and `POST /api/benchmarks/run`.
- **Dual-section web UI (`src/ui/index.html`).** Top navigation tabs switch between **All Views**, **Viral Portrait Clips**, and **Telemetry & Benchmarks**.
  - **Viral Portrait Clips (`#clips-section`).** The clip form submits `POST /api/clips` and renders 9:16 `<video controls playsinline preload="auto">` cards with WebVTT `<track kind="subtitles">` captions, score badges, reason, transcript, and MP4, VTT, and SRT downloads.
  - **Telemetry & Benchmarks (`#telemetry-section`).** This section switches across **Live Run**, **Saved Live YouTube**, and **Saved Synthetic Pipeline** snapshots. It displays stage KPIs, a proportional waterfall bar, `functionSummary` timings, `perClip` encode throughput, and benchmark comparison tables populated from `/api/benchmarks` and `/api/benchmarks/run`.

## Performance and reliability rules

- **Innertube track selection, decoding, and timeouts.** Keep `clientName`, `clientVersion`, `endpoint`, `userAgent`, and `timeoutMs` (`8_000` ms) in `INNERTUBE_ANDROID_CONFIG` inside `src/caption/providers/innertube-android.ts`. `selectTrack` prefers exact `languageCode` manual tracks before `asr` auto-generated tracks, and `AbortSignal.timeout` prevents hung sockets across player and timedtext HTTP calls.
- **H.264 720p caching and atomic writes.** `YouTubeYtDlpMediaProvider` checks `<cacheDir>/<videoId>.mp4` before invoking `yt-dlp`. It selects `height<=720` `avc1` MP4 video plus `m4a` audio with `--concurrent-fragments 4`, downloads into `<videoId>.<pid>.<timestamp>.tmp.mp4`, validates duration via `probeDurationMs`, and atomically renames the file into the cache.
- **Non-overlapping silence snapping.** `FfmpegSilenceBoundaryRefiner` queries `silencedetect=noise=-35dB:d=0.12` across 2-second windows at start and end edges concurrently. It falls back to `120` ms pre-roll and `150` ms post-roll padding when no silence interval matches, applies `20` ms audio fades, and clamps `minAllowedStartMs` against the prior refined clip so non-overlapping proposals stay disjoint.
- **Bounded parallel `ffmpeg` encoding.** `FfmpegVideoCutter` bounds worker concurrency to `DEFAULT_CUT_CONCURRENCY = 3` (`Math.max(1, Math.min(opts.concurrency ?? 3, clips.length))`). Portrait clips encode to `720x1280` (`yuv420p`, `libx264` `-preset veryfast` `-crf 20`, `aac` `128k`, `-movflags +faststart`) via center `crop` or `blur-pad` filter graphs.
- **Boundary resolution, two-level escaping, and explicit `burn` guard.** `FfmpegVideoCutter` (`FfmpegVideoCutterOptions` with optional `hasSubtitlesFilter` and `runFfmpeg`) resolves `mediaPath` and `opts.outDir` once at entry via `resolve()` so relative colon or spaced directories cannot trigger `libavformat` protocol errors, and writes `.srt` and `.vtt` sidecars (`buildClipSrt`, `buildClipVtt`) on every clip. `resolveCaptionMode` checks `ffmpeg -filters` for the `subtitles` filter (`libass`) once per process: `"auto"` selects `"soft"` (`mov_text` muxed when subtitles exist) when `libass` is absent, while explicit `"burn"` fails fast with `VideoCutError`. `escapeSubtitlesFilterPath` applies two-level escaping (`\`, `:`, `=`, `'`, and leading or trailing `[ \t\n\r]`, then single-quoted escaping) before passing paths to `subtitles=`, while `src/ui/index.html` attaches the `.vtt` `<track>` element whenever `captionModeApplied !== "burn"`.
- **HTTP `206` byte-range streaming and path containment.** `src/server.ts` validates `isVideoId`, `RUN_ID_REGEX`, `CLIP_FILENAME_REGEX`, and resolved directory containment before serving clip files. Single-range `bytes=` headers return HTTP `206` (`416` when unsatisfiable) with `Accept-Ranges: bytes`, and `streamFileToResponse` destroys open file streams on early client disconnect.
- **Sub-millisecond timing resolution.** `TelemetryCollector` computes elapsed durations with `performance.now()` and `roundMs` (0.001 ms granularity) so sub-millisecond parsing and heuristic stages remain measurable alongside multi-second `ffmpeg` and network operations.

## Measured benchmarks

Full benchmark methodology, corpus definitions, and host metrics live in [benchmark notes in `notes/README.md`](notes/README.md) and [raw benchmark output in `notes/benchmarks.json`](notes/benchmarks.json).

- **Segmentation speed and accuracy.** On `youtube-systems-podcast-v1`, `ViralHeuristicSegmenter` ran in `1.094 ms` median (`4.908 ms` at 1,500 cues, 4.56x faster than `PauseSemanticSegmenter` at `22.373 ms`) with 100% clean boundaries, 100% intro and outro avoidance, and 100% viral hit rate.
- **Media cache impact.** On live runs of `3FGRgi9QxwY`, caching the 720p H.264 MP4 replaced a `18,027.863 ms` cold `media.ytdlpDownload` step with a `48.952 ms` cached `media.acquire` stage (`48.282 ms` in `media.probeDuration` and `0.132 ms` in `media.cacheCheck`).
- **Portrait encoding concurrency.** Running 3 parallel `ffmpeg` workers (`concurrency: 3`) reduced synthetic 3-clip `720x1280` median encode time from `553.067 ms` (`portrait-seq-1`) to `443.295 ms` (`portrait-par-3`), and finished `18,842.486 ms` of cumulative `cut.ffmpegEncode` work in `7,449.826 ms` wall-clock time on live clips.
- **Reproduce benchmarks.** Run `pnpm benchmark` for offline segmentation and `ffmpeg` portrait checks, or run `pnpm benchmark -- --iterations 5 --live --cache ./.cache/media --out notes/benchmarks.json` to include live YouTube and LLM telemetry.

