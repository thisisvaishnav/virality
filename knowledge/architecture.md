# Virality Architecture & Surface Map

This reference describes the verified runtime structure of `virality` as implemented under `src/`.

## 1. End-to-End Pipelines

`virality` executes two closely related flows backed by the same core services:

### A. Automatic Multi-Clip Pipeline (`CLI` & `POST /api/clips`)

1. **Boundary Validation (`src/caption/video-id.ts`)**: `parseVideoId` validates YouTube URLs (`youtube.com/watch`, `/shorts/`, `/embed/`, `/live/`, `m.youtube.com`, `music.youtube.com`, `youtu.be`) or raw 11-char IDs into a branded `VideoId`.
2. **Caption Acquisition (`src/caption/service.ts` + `src/caption/providers/innertube-android.ts`)**: `CaptionService` checks an in-memory `(videoId, language)` cache and delegates misses to `InHouseInnertubeProvider` (`/youtubei/v1/player` with `ANDROID` client context -> `timedtext` XML -> non-overlapping `CaptionCue`s and optional `words` tokens in integer ms).
3. **Segmentation (`src/clip/segmenter/factory.ts`)**: `createSegmenter(mode)` constructs `"auto"`, `"hybrid"`, `"viral"`, `"llm"`, or `"pause"` and produces non-overlapping `ClipProposal[]` within `[minDurationMs, maxDurationMs]`.
4. **Media Acquisition (`src/media/youtube-ytdlp.ts`)**: `YouTubeYtDlpMediaProvider.acquire` deduplicates concurrent requests per `VideoId` (`inFlight` map), reuses `<cacheDir>/<videoId>.mp4`, or downloads 720p H.264 MP4 atomically via `yt-dlp` / `uvx yt-dlp` and probes duration via `probeDurationMs` (`src/media/ffprobe.ts`).
5. **Silence Boundary Refinement (`src/clip/refiner/ffmpeg-silence.ts`)**: `FfmpegSilenceBoundaryRefiner` runs `ffmpeg` `silencedetect=noise=-35dB:d=0.12` on 2s windows around start/end edges concurrently, snaps to nearest silence midpoints, adds 20 ms fades, and enforces non-overlap against the prior refined clip.
6. **Portrait Cutting & Sidecars (`src/clip/cutter/ffmpeg.ts` + `src/clip/cutter/srt.ts`)**: `FfmpegVideoCutter.cut` writes `<=3`-word `.srt` and `.vtt` sidecars (preferring `timeline.words` when present) and encodes up to `DEFAULT_CUT_CONCURRENCY = 3` workers concurrently (`720x1280` H.264 `libx264 -preset veryfast -crf 20` + `aac 128k` + `+faststart`).

### B. Interactive Link-Only Studio Flow (`GET /dashboard` -> `POST /api/plan` -> `POST /api/export`)

1. **Plan (`POST /api/plan`)**: Runs `ClipService.planClips` (captions + segmentation only — zero video download!) and returns proposals with `cues` formatted for caption editing (`maxWordsPerCue: 6`).
2. **Export (`POST /api/export`)**: Validates YouTube `videoId`/`youtubeUrl` (explicitly rejecting `uploadId` and `filePath`), acquires cached source media, clamps `endMs` to `media.durationMs` (rejecting `startMs >= media.durationMs` with HTTP `400`), generates a 12-hex `runId`, and calls `FfmpegVideoCutter.exportEditedClip`.
3. **Styled Burn (`src/clip/cutter/caption-burn.ts`)**: Renders edited cues into transparent PNG banners via `@napi-rs/canvas` (`"classic"` cream-on-charcoal or `"bold"` `#c5fa52` lime-on-charcoal), writes an `overlay.ffconcat` timeline, composites with `ffmpeg` `overlay=...:eof_action=pass`, emits `.srt`/`.vtt` sidecars, and cleans up `.overlay-*` temp dirs in `finally`.

## 2. Module Ownership Boundaries

| Concern | Owning File | Notes |
| :--- | :--- | :--- |
| URL / VideoId validation | `src/caption/video-id.ts` | Single regex & host parser (`isVideoId`, `parseVideoId`) |
| Innertube protocol & XML | `src/caption/providers/innertube-android.ts` | `INNERTUBE_ANDROID_CONFIG`, `parseTimedtextXml` |
| Caption memory cache | `src/caption/service.ts` | Keyed by `${videoId}:${language}` |
| Segmenter routing & env keys | `src/clip/segmenter/factory.ts` | `resolveLlmConfigFromEnv` (`LLM_API_KEY` -> `GEMINI_API_KEY` -> `OPENAI_API_KEY`) |
| Pipeline orchestration | `src/clip/service.ts` | `planClips`, `createClips`, clip metadata enrichment |
| Subtitle chunking & formatting | `src/clip/cutter/srt.ts` | `sliceClipCues`, `buildClipSrt`, `buildClipVtt` |
| PNG caption overlay layout | `src/clip/cutter/caption-burn.ts` | `normalizeOverlayCues`, `renderCaptionOverlayPlan` |
| FFmpeg encoding & escaping | `src/clip/cutter/ffmpeg.ts` | `FfmpegVideoCutter` (`cut`, `exportEditedClip`) |
| Source MP4 cache & coalescing | `src/media/youtube-ytdlp.ts` | `resolveYtDlpCommand`, `YouTubeYtDlpMediaProvider` |
| Sub-ms timing telemetry | `src/telemetry/collector.ts` | `TelemetryCollector` (`roundMs` at 0.001 ms), `NOOP_TELEMETRY_SCOPE` |
| HTTP server & waitlist | `src/server.ts` | `createAppServer`, `RUN_ID_REGEX`, HTTP `206` range streaming, JSONL waitlist |

## 3. HTTP API & UI Routes (`src/server.ts`)

| Method & Path | Response / Handler | Validation & Notes |
| :--- | :--- | :--- |
| `GET /` | `src/ui/home.html` | Marketing homepage, CTA links to `/dashboard` & `/waitlist`, zero `<input type="file">` |
| `GET /dashboard` | `src/ui/dashboard.html` | Link-only clip studio (`#c5fa52` / `#f8f8f0` / `#171914`, Geist + Space Grotesk/Mono) |
| `GET /waitlist` | `src/ui/waitlist.html` | Dark-mode (`#161815`) early-access waitlist form |
| `GET /assets/*` | `src/ui/assets/*` | Traversal-checked static `.jpg`/`.jpeg`/`.png`/`.svg`/`.webp` |
| `GET /api/waitlist` | JSON `{ totalCount }` | Base count `417` + unique lowercased emails in `<cacheDir>/waitlist.jsonl` |
| `POST /api/waitlist` | JSON `{ ok, position, totalCount, email, role, inviteUrl }` | `201` new, `200` existing email, `400` invalid email/role |
| `POST /api/plan` | JSON proposals + `cues` + `telemetry` | `maxSec` default `90`, `maxClips` cap `20` |
| `POST /api/clips` | JSON rendered clips + `telemetry` | Writes to `<clipsDir>/<videoId>/<runId>/`, sets `lastRunTelemetry` |
| `POST /api/export` | JSON exported clip URLs + metadata | Rejects `uploadId`/`filePath` (`400`), clamps `endMs` to `media.durationMs` |
| `GET`/`HEAD /api/media/clips/:videoId/:runId/:filename` | Binary MP4 / VTT / SRT | `isVideoId`, `RUN_ID_REGEX`, `CLIP_FILENAME_REGEX`, path containment, HTTP `206`/`416` |
| `GET /api/benchmarks` | JSON `{ report, lastTelemetry }` | Reads `benchmarksPath` (default `notes/benchmarks.json`) |
| `POST /api/benchmarks/run` | JSON `{ report }` | Runs `runBenchmarks`, persists if `benchmarksPath` writable |

## 4. Error-to-HTTP Mapping (`mapErrorStatus`)

- `400`: `BadRequestError`, `InvalidVideoUrlError`, `ERR_INVALID_URL`
- `422`: `CaptionsDisabledError`
- `429`: `RateLimitedError`
- `502`: `UpstreamSchemaChangedError`, `LlmSegmentationError`, `MediaAcquisitionError`
- `500`: `VideoCutError` and unexpected errors
