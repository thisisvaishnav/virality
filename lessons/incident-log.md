# Incident & Lesson Log

Grounded in commits, `.audit/decisions.tsv`, `notes/README.md`, and live verification runs on `virality`.

---

## L-01: Rolling `srv3` XML Overlapping Blocks & Unpunctuated ASR Streams

- **Symptom:** Clips started mid-sentence (`"speed. To give all of these models..."`), cues had negative gaps (`-1715ms`), and continuous unpunctuated ASR streams collapsed into one giant cue that produced zero proposals.
- **Root Cause:** YouTube auto-generated `srv3` XML nests word `<s t="offsetMs">` tokens inside overlapping rolling `<p t="ms" d="ms">` display blocks that cross sentence boundaries. An earlier unconditional 18-word cap also broke real 29-word punctuated sentences mid-clause.
- **Structural Fix:** `parseTimedtextXml` + `groupWordTokensToCues` (`src/caption/providers/innertube-android.ts`) parses `<s>` tokens into absolute timestamps, clamps overlaps (`MIN_CUE_DURATION_MS = 50`), strips non-speech tags (`[music]`), populates `timeline.words` for `<=3`-word subtitle rendering, and gates the 18-word / 10s / soft-pause cap behind `!hasPunctuation`.
- **Enforced By:** `test/caption.test.ts` (`parseTimedtextXml`, `parseTimedtextWithWords`).

---

## L-02: FFmpeg Two-Level `subtitles=` Escaping, Relative Colon Paths, & 3-Col Filter Flags

- **Symptom:** `ffmpeg` stripped apostrophes inside `subtitles='...'` paths, failed with `Protocol not found` on relative directories containing `:` (`rel:src/source.mp4`), trimmed leading/trailing whitespace in directory names, and failed to detect `subtitles` support on 3-column capability flags (`TSC` / `T..`).
- **Root Cause:** FFmpeg parses filtergraph strings in two passes (`avfilter_graph_parse` single-quote unescaping + `av_opt_set`/`av_get_token` edge-whitespace trimming and `:` / `=` / `\` / `'` escaping). FFmpeg `8.0.1` also formats `-filters` capability flags across 2 or 3 columns (`[T.][S.][C.]?`).
- **Structural Fix:** Commits `09c2754`, `271816e`, and `ef1f176` in `src/clip/cutter/ffmpeg.ts`: `resolve()` `mediaPath` and `outDir` at entry, two-level escaping in `escapeSubtitlesFilterPath`, `/^\s*[T.][S.][C.]?\s+subtitles\s+/m` regex in `hasSubtitlesFilter`, and explicit fast failure when `captionMode: "burn"` is requested without `libass`.
- **Enforced By:** `test/clip-pipeline.test.ts` (`FfmpegVideoCutter subtitle filter escaping and burn guard`).

---

## L-03: macOS FFmpeg Lacks `libass` & `drawtext` — Canvas PNG Overlay Solution

- **Symptom:** Local macOS `ffmpeg` (`8.0.1`) has no `subtitles` (`libass`) or `drawtext` filter, preventing burned-in styled captions in `cut()`.
- **Root Cause:** Upstream Homebrew `ffmpeg` build omits `libass`/`libfreetype` filter support.
- **Structural Fix:**
  - `FfmpegVideoCutter.cut()` (`"auto"`) falls back cleanly to `"soft"` (`mov_text` + `.srt`/`.vtt` sidecars).
  - For `/dashboard` (`POST /api/export`), commit `6e5b7f0` added `src/clip/cutter/caption-burn.ts` using `@napi-rs/canvas` to render rounded-pill `"classic"`/`"bold"` PNG overlays plus `ffconcat` timing fed to `ffmpeg`'s built-in `overlay` filter, with `.overlay-*` cleanup in `finally`.
- **Enforced By:** `test/clip-pipeline.test.ts` (`exportEditedClip styled caption burn`), `test/server.test.ts`, and `verification/smoke-server.ts`.
- **Known Gap:** End-to-end `subtitles=` burn path in `FfmpegVideoCutter.cut()` remains unexecuted on hosts without `libass` (only filtergraph arg construction and `movie=` proxy unescaping were proven).

---

## L-04: Concurrent Clip & Export Output Races + Duplicate `yt-dlp` Downloads

- **Symptom:** Parallel `/api/clips` requests for the same `VideoId` risked overwriting MP4/VTT/SRT files mid-stream and launching redundant `yt-dlp` downloads.
- **Root Cause:** Early output paths wrote directly under `clipsDir/<videoId>/`, and `YouTubeYtDlpMediaProvider` lacked per-`VideoId` in-flight deduplication.
- **Structural Fix:** `src/server.ts` isolates every `/api/clips` and `/api/export` run under `clipsDir/<videoId>/<runId>/` (12-hex `randomBytes(6)`); `YouTubeYtDlpMediaProvider` (`src/media/youtube-ytdlp.ts`) coalesces concurrent `acquire(videoId)` promises via `inFlight` and uses atomic `.tmp.mp4` -> `rename()`.
- **Enforced By:** `test/clip-pipeline.test.ts`, `test/server.test.ts`.

---

## L-05: Split LLM Env Resolution & `yt-dlp` Binary Assumptions

- **Symptom:** `cli.ts`, `server.ts`, and `runner.ts` risked divergent env logic (for example, `OPENAI_BASE_URL` OpenRouter 402 vs working `GEMINI_API_KEY` Gemini Flash Lite 200), and macOS hosts without `yt-dlp` on `PATH` failed with `ENOENT` even when `uvx yt-dlp` worked.
- **Root Cause:** Missing single owner for LLM credential resolution and binary fallback.
- **Structural Fix:** `src/clip/segmenter/factory.ts` (`resolveLlmConfigFromEnv` & `createSegmenter`) owns env resolution (`LLM_API_KEY` -> `GEMINI_API_KEY` -> `OPENAI_API_KEY`). `resolveYtDlpCommand` (`src/media/youtube-ytdlp.ts`) probes `yt-dlp` then `uvx yt-dlp`, selects `avc1` 720p H.264 (`--concurrent-fragments 4`), and caches the command per process.
- **Enforced By:** `test/llm-and-cli.test.ts`, `test/clip-pipeline.test.ts`, and `verification/check-invariants.ts` (bans duplicate `LLM_API_KEY`/`GEMINI_API_KEY`/`OPENAI_API_KEY` reads outside `factory.ts`).

---

## L-06: Shared `./.cache/media/waitlist.jsonl` Broke Repeat `pnpm test` Runs (`418 !== 417`)

- **Symptom:** After commit `f2ec309`, running `pnpm test` passed once and then failed every subsequent run at `test/server.test.ts:160` (`418 !== 417`).
- **Root Cause:** `test/server.test.ts` passed `clipsDir` and `benchmarksPath` under `tempDir` to `createAppServer()`, but omitted `cacheDir`. That caused `src/server.ts` to default `cacheDir` to `./.cache/media` and persist `creator@virality.studio` into `./.cache/media/waitlist.jsonl`.
- **Structural Fix:** Passed `cacheDir: join(tempDir, "cache")` (and `cacheDir` to `errorServer`) in `test/server.test.ts` so every server test suite is hermetically isolated.
- **Enforced By:** `verification/check-invariants.ts` checks every `createAppServer(...)` call in `test/` passes `cacheDir`, `clipsDir`, and `benchmarksPath`, and `pnpm test` (`60/60`).

---

## L-07: Documentation & Legacy UI Drift

- **Symptom:** Docs and telemetry specs drifted when UI routes moved from `src/ui/index.html` to `home.html` (`/`) + `dashboard.html` (`/dashboard`) + `waitlist.html` (`/waitlist`), and early docs misstated OpenRouter notes, keep-alive headers, and summed clip durations (caught in `5e849e1`, `cb0ade7`, `7a9174d`).
- **Root Cause:** Prose descriptions were updated separately from routes, symbols, and benchmark JSON.
- **Structural Fix:** Added automated contract verification in `evals/run-evals.ts` and `verification/check-invariants.ts` that parse live `src/` routes/symbols and verify every markdown link and documented route/symbol resolves against current code.
- **Enforced By:** `pnpm verify` and `pnpm evals`.

---

## L-08: Uncaught `decodeURIComponent` `URIError` on `/assets/*`

- **Symptom:** Malformed percent-encoded paths like `GET /assets/%ZZ` threw an uncaught `URIError`, returning HTTP `500` instead of `400`, unlike `/api/media/clips/*`.
- **Root Cause:** `/assets/*` in `src/server.ts` called `decodeURIComponent` outside a `try/catch` boundary.
- **Structural Fix:** Wrapped `decodeURIComponent` in `src/server.ts` `/assets/` handler with `try/catch` returning HTTP `400`.
- **Enforced By:** `verification/smoke-server.ts` (`GET /assets/%ZZ` -> `400`, `GET /assets/..%2fserver.ts` -> `400`).

