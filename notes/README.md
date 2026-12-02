# Virality pipeline notes, decisions, and benchmarks

This document records the corpus investigation, design decisions, per-function telemetry, and benchmark results for the `virality` short-clip pipeline. All raw benchmark output lives in [benchmarks.json](benchmarks.json).

## Corpus flow and pipeline outputs

The system turns a YouTube URL into playable 9:16 vertical MP4 clips (`720x1280` H.264 + AAC), matching `.srt` and `.vtt` subtitle sidecars, and per-function timing telemetry.

1. `CaptionService` normalizes the YouTube URL or 11-character ID into a branded `VideoId`, checks an in-memory `(videoId, language)` cache, and calls `InHouseInnertubeProvider`.
2. `InHouseInnertubeProvider` calls YouTube Innertube `/youtubei/v1/player` with the `ANDROID` client, selects a manual or auto-generated (`asr`) track, downloads `timedtext` XML, and parses it into non-overlapping `CaptionCue` entries in integer milliseconds.
3. A `ClipSegmenter` selects up to `maxClips` non-overlapping segments within `[minDurationMs, maxDurationMs]` and scores each segment on viral potential.
4. For video cutting, `YouTubeYtDlpMediaProvider` acquires a local H.264 720p MP4 cached under `.cache/media/<videoId>.mp4`.
5. `FfmpegSilenceBoundaryRefiner` inspects 2-second windows around each proposal start and end via `ffmpeg` `silencedetect` and snaps boundaries to silence midpoints without introducing overlaps.
6. `FfmpegVideoCutter` writes `.srt` and `.vtt` sidecars and runs bounded parallel `ffmpeg` encodes (default concurrency 3) to produce 9:16 portrait MP4 clips (`720x1280`, `yuv420p`, `+faststart`).
7. `server.ts` serves the web UI (`/`), clip generation (`POST /api/clips`), byte-range MP4 and VTT streaming (`/api/media/clips/:videoId/:runId/:filename`), and benchmarks (`GET /api/benchmarks`, `POST /api/benchmarks/run`).

## Investigation findings and root causes

Live probes against `https://www.youtube.com/watch?v=3FGRgi9QxwY` and the macOS host exposed five concrete bottlenecks and bugs in the initial codebase.

1. Rolling `srv3` captions broke sentence boundaries. Real YouTube auto-generated `srv3` XML uses overlapping `<p t="ms" d="ms">` display blocks that end one sentence and start the next inside the same element while carrying word-level `<s t="offsetMs">word</s>` offsets. Stripping `<s>` tags caused `PauseSemanticSegmenter` to start clips mid-sentence (for example, `"speed. To give all of these models..."` and `"credentials. Under the hood..."`) and created negative inter-cue gaps (`-1715ms`).
2. `PauseSemanticSegmenter` lacked virality signals. It scored spans only by midpoint duration proximity, end punctuation, words per second, and `?` in the opening unit. It frequently selected podcast greetings and outro calls to action.
3. Full-transcript `LlmSemanticSegmenter` was slow on long transcripts and dropped clips. Sending all raw cues failed when `OPENAI_BASE_URL` or `GEMINI_API_KEY` was set instead of `LLM_BASE_URL` (the environment's OpenRouter key via `OPENAI_BASE_URL` returned HTTP 402, while `GEMINI_API_KEY` with `gemini-3.5-flash-lite` succeeded). On `3FGRgi9QxwY`, raw full-transcript LLM prompting took `2.30s` and returned only 2 of 5 requested clips because out-of-range durations were filtered out after generation.
4. `yt-dlp` binary lookup failed on hosts where only `uvx` was installed, and direct `googlevideo.com` adaptive streams returned HTTP 403 after the first 1 MB without PO tokens. Default `yt-dlp` selectors also pulled slow AV1 streams instead of H.264 720p.
5. `ffmpeg` on this host (`8.0.1`) lacks `libass` (`subtitles` filter) and `drawtext`. Because `"auto"` caption mode fell back to `mov_text` soft subtitles, HTML5 `<video>` tags in the browser needed matching WebVTT `<track>` sidecars to display captions on screen.

## Design decisions

| Area | Decision | Rejected alternative | Reason |
| :--- | :--- | :--- | :--- |
| Caption parsing | Parse `srv3` `<s>` word tokens into sentence cues, clamping overlap; cap cue length only when punctuation is absent | Split every cue at 18 words unconditionally | Unconditional splitting broke 29-word punctuated sentences mid-clause; punctuation-aware capping fixes unpunctuated streams while keeping real sentences intact |
| Viral selection | `ViralHeuristicSegmenter` (prefix sums + 100-bucket selection + hook/payoff/metric/boundary weights) plus `HybridViralSegmenter` top-K LLM rerank with clean heuristic backfill | Full-transcript LLM prompt as primary path | Heuristic scoring runs in `1.09ms` (`4.91ms` at 1,500 cues) with 100% accuracy on the labeled corpus; top-K hybrid keeps prompt size constant across video lengths |
| LLM env config | Resolve `LLM_API_KEY`, then `GEMINI_API_KEY`, then `OPENAI_API_KEY` (honoring `OPENAI_BASE_URL` and `OPENAI_MODEL`) in `src/clip/segmenter/factory.ts` | Duplicate selection logic in `cli.ts` and `server.ts` | Single config path prevents split behavior and connects working Gemini credentials when OpenRouter lacks credits |
| Media acquisition | Probe `yt-dlp`, then fall back to `uvx yt-dlp`; prefer `height<=720` `avc1` H.264 with `--concurrent-fragments 4`; coalesce concurrent `acquire` calls per `VideoId` | `yt-dlp --download-sections` per clip | Parallel 3-section downloads took `39.35s` with no reusable cache, while one cached 720p H.264 download took `35.78s` once (18.03s in the live benchmark) and cut repeat runs to `49ms` |
| Video format | Default to 9:16 portrait (`720x1280`, `yuv420p`) with `crop` default and optional `blur-pad`, running up to 3 `ffmpeg` workers concurrently | Hardware `h264_videotoolbox` or `1080x1920` default | `libx264` `-preset veryfast` at `720x1280` encoded in `1.48s` (`3.9 MB`) vs `h264_videotoolbox` (`1.23s`, `6.0 MB`) and `1080x1920` (`2.31s`, `9.3 MB`), keeping cross-platform compatibility and fast browser buffering |
| Telemetry | Sub-millisecond `TelemetryScope` (`roundMs` at 0.001ms) aggregating `functions` and `functionSummary` across every stage | Coarse integer-ms stage totals only | Exposes exact sub-millisecond bottlenecks (`clip.parseVideoId`, `segment.scoreCandidates`) and parallel vs wall-clock encode share |
| Concurrency safety | Isolate each `POST /api/clips` run under `clipsDir/<videoId>/<runId>/` and stream via HTTP `206` byte ranges | Write directly to `clipsDir/<videoId>/` | Prevents concurrent requests for the same `VideoId` from overwriting MP4 and VTT files mid-stream |

## Benchmark results

All saved benchmark measurements in [benchmarks.json](benchmarks.json) ran on branch `feat/viral-portrait-pipeline` (prior to post-review hardening commits `09c2754`, `271816e`, and `ef1f176`) on macOS (`darwin` `arm64`, 8 CPU cores, Node `v22.14.0`, host 1-minute load average `6.59` during the live benchmark run). Reproduce offline and real-`ffmpeg` checks with `pnpm benchmark` or include YouTube and LLM calls with `pnpm benchmark -- --iterations 5 --live --cache ./.cache/media --out notes/benchmarks.json`.

### Segmentation speed and accuracy

Corpus: `youtube-systems-podcast-v1` (labeled viral hooks, intro greeting trap, mid-sentence unresolved fragment trap, outro CTA trap) plus a 1,500-cue scale transcript. Rounds ran interleaved.

| Segmenter | Mode | Rounds | Median (ms) | Range (ms) | 1,500-Cue Median (ms) | Clean Boundary | Intro/Outro Free | Viral Hit Rate | Errors | Limiter |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `pause` | `local` | 5 | 0.792 | 0.535 to 1.503 | 22.373 | 100% | 33.3% | 66.7% | 0 | Single-thread JS `O(N^2)` span loop and per-span word splitting |
| `viral` | `local` | 5 | 1.094 | 0.638 to 2.655 | 4.908 | 100% | 100% | 100% | 0 | Single-thread regex cue analysis, prefix sums, 100-bucket top-K |
| `llm` | `live-llm` | 3 | 1181.787 | 949.389 to 1855.594 | skipped | 100% | 100% | 100% | 0 | HTTPS round-trip to `gemini-3.5-flash-lite` |
| `hybrid` | `live-llm` | 3 | 1269.300 | 1253.697 to 1668.636 | 843.945 | 100% | 100% | 100% | 0 | Stage 1 local pre-filter plus Stage 2 `gemini-3.5-flash-lite` top-K rerank |

At 1,500 cues, `ViralHeuristicSegmenter` ran `4.56x` faster than `PauseSemanticSegmenter` (`4.908ms` vs `22.373ms`) while raising intro/outro avoidance from `33.3%` to `100%` and viral hit rate from `66.7%` to `100%`. Earlier multi-round live probes observed occasional transient single-round remote Gemini API failures, confirming why local `ViralHeuristicSegmenter` fallback in `HybridViralSegmenter` and `"auto"` mode is required for reliability.

### Portrait encoding concurrency (`720x1280` H.264)

Target: 3 clips cut from a synthetic `1280x720` H.264 source video, interleaved over 5 rounds per configuration, every output verified at `720x1280` via `ffprobe` (`463,855` total bytes per 3-clip run, `0` errors).

| Config | Concurrency | Aspect & Framing | Median (ms) | Range (ms) | Speedup | Limiter |
| :--- | :---: | :--- | :---: | :---: | :---: | :--- |
| `portrait-seq-1` | 1 | `portrait` (`crop`, `720x1280`) | 553.067 | 549.695 to 555.603 | 1.00x | Serialized `ffmpeg` spawn, filter, `libx264`, and `aac` mux |
| `portrait-par-3` | 3 | `portrait` (`crop`, `720x1280`) | 443.295 | 438.832 to 450.198 | 1.25x | 3 concurrent `ffmpeg` workers sharing 8 CPU cores with multi-threaded `libx264` |

On longer real YouTube clips (`3FGRgi9QxwY`, 3 clips totaling `146.6s` of video: `25.6s`, `64.5s`, and `56.5s`), cumulative `cut.ffmpegEncode` CPU/wall work across 3 clips was `18,842.486ms` while bounded-concurrency wall-clock `clip.cut` time was `7,449.826ms` (`2.53x` concurrency throughput gain).

### Per-function pipeline telemetry (`3FGRgi9QxwY`, cached source MP4)

Total wall-clock pipeline time for 3 portrait `720x1280` clips using `auto` (`HybridViralSegmenter` + `gemini-3.5-flash-lite`) with cached source MP4 was `10,164.504ms` (`caption.fetch`: `993.059ms`, `clip.segment`: `1,561.444ms`, `media.acquire`: `48.952ms`, `clip.refine`: `110.998ms`, `clip.cut`: `7,449.826ms`). On a cold run without cached `.cache/media/3FGRgi9QxwY.mp4`, `media.ytdlpDownload` added `18,027.863ms` (`media.resolveDownloader`: `417.010ms`) for the `28.80 MB` 720p H.264 download.

| Function | Stage | Calls | Total (ms) | Avg (ms) | Min / Max (ms) | Share of Wall Clock |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| `cut.ffmpegEncode` | `clip.cut` | 3 | 18842.486 | 6280.829 | 4467.084 / 7449.317 | 185.38% (parallel sum) |
| `segment.hybridLlmRerank` | `clip.segment` | 1 | 1560.166 | 1560.166 | 1560.166 / 1560.166 | 15.35% |
| `innertube.timedtextDownload` | `caption.fetch` | 1 | 550.506 | 550.506 | 550.506 / 550.506 | 5.42% |
| `innertube.playerRequest` | `caption.fetch` | 1 | 434.199 | 434.199 | 434.199 / 434.199 | 4.27% |
| `refine.detectSilenceWindow` | `clip.refine` | 6 | 211.474 | 35.246 | 32.231 / 37.402 | 2.08% |
| `media.probeDuration` | `media.acquire` | 1 | 48.282 | 48.282 | 48.282 / 48.282 | 0.48% |
| `innertube.parseTimedtextXml` | `caption.fetch` | 1 | 8.078 | 8.078 | 8.078 / 8.078 | 0.08% |
| `cut.buildSubtitles` | `clip.cut` | 3 | 4.697 | 1.566 | 0.338 / 2.856 | 0.05% |

## Verification results

1. TypeScript strict checks (`npx tsc --noEmit --noUnusedLocals --noUnusedParameters` and `pnpm typecheck`): exited `0`.
2. Automated tests (`pnpm test`): `47/47` passed across `20` suites (`0` failed, `0` skipped, verified at code commit `ef1f176` and re-verified on `HEAD` after this docs update), covering URL and XML parsing, unpunctuated `srv3` cue splitting, sub-ms telemetry aggregation, viral heuristic and hybrid segmentation, `yt-dlp` and `uvx` fallback and coalescing, real `ffmpeg` `720x1280` `crop`, `blur-pad`, and video-only portrait encoding, boundary `resolve()` and two-level `escapeSubtitlesFilterPath` verification via `FfmpegVideoCutter.cut()` and real `ffmpeg` filtergraphs across `'`, `:`, `,`, `[`, `]`, `;`, space, `=`, `\`, spaced directory names (`"  lead-and-trail  "`, `" spaced-rel it's:ok "`), and bare relative colon paths (`"rel:src/source.mp4"`, `"rel:out it's;x"`), 2-/3-column `ffmpeg -filters` detection, explicit `"burn"` guard without `libass`, HTTP `206` byte-range streaming, path traversal checks, and malformed raw TCP requests.
3. Live headless Chrome browser check against `createAppServer()` at commit `5e849e1` (post `271816e` and `2ce5cfc`): verified the initial empty-state `"Run Benchmark"` prompt, switched workspace tabs (`all`, `clips`, `telemetry`), clicked **Run Benchmark** (`POST /api/benchmarks/run` with `2` segmentation rows, `2` encoder rows, and `12` function rows), ran **Use Example** + **Cut Viral Portrait Clips** on `https://www.youtube.com/watch?v=3FGRgi9QxwY` (`auto` hybrid segmenter, `blur-pad` framing, `maxClips=3`, `17,843.4ms` total) producing 3 vertical `720x1280` (`268x478`) `<video>` cards (`readyState === 4`), verified active WebVTT `<track>` subtitle cues rendered during seeked playback, switched telemetry pills between `Live Run` (`18` function rows, `3` per-clip rows) and `Saved Synthetic Pipeline` (`12` rows), and visually inspected screenshots.
4. Host `ffmpeg` (`8.0.1`) lacks `libass`, so `"auto"` caption mode resolves to `"soft"` (`mov_text` plus `.vtt` and `.srt` tracks), explicit `"burn"` fails fast with `VideoCutError`, and end-to-end `subtitles=` burn rendering remains unexecuted on a `libass` build.
