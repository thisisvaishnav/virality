# Media, Caption Parsing, & FFmpeg Internals

Technical specifics discovered and verified on this codebase and macOS host.

## 1. YouTube Innertube & `srv3` XML (`src/caption/providers/innertube-android.ts`)

- **Client Context:** Uses `INNERTUBE_ANDROID_CONFIG` (`ANDROID`, `20.10.38`, `timeoutMs: 8_000`) against `https://www.youtube.com/youtubei/v1/player?prettyPrint=false`. Web `watch` HTML scraping fails on PO-token-gated `timedtext` URLs; `ANDROID` returns direct `captionTracks`.
- **Track Selection:** Exact `languageCode` manual tracks take priority over `kind === "asr"` auto-generated tracks. Missing tracks throw `CaptionsDisabledError`; HTTP `429` or `LOGIN_REQUIRED` throws `RateLimitedError`; changed JSON structure throws `UpstreamSchemaChangedError`.
- **`srv3` Rolling Block Overlap:** YouTube auto-generated `srv3` XML wraps display windows in overlapping `<p t="ms" d="ms">` tags containing `<s t="offsetMs">word</s>` elements. One `<p>` often ends a sentence and starts the next.
  - Solution in `parseTimedtextXml` + `groupWordTokensToCues`: extract `<s>` tokens with absolute timestamps (`pStartMs + offsetMs`), strip non-speech markers (`[music]`, `[applause]`, `♪`, etc.), group into sentences on `[.!?]["')\]]*$` or `>= 900 ms` word pauses, clamp `endMs` so `startMs < endMs <= next.startMs` (`MIN_CUE_DURATION_MS = 50`), and simultaneously populate `timeline.words` for fine-grained `<=3`-word subtitles.
  - **Unpunctuated ASR safeguard:** Only when NO token ends with sentence punctuation (`!hasPunctuation`) does `groupWordTokensToCues` split at soft pauses (`>= 350 ms` after `>= 8` words), `18` words, or `10_000 ms`. Punctuated sentences stay whole regardless of word count.

## 2. `yt-dlp` Acquisition & Caching (`src/media/youtube-ytdlp.ts`)

- **Binary Resolution:** `resolveYtDlpCommand()` probes `yt-dlp --version`, then falls back to `uvx yt-dlp --version`, caching the resolved `Promise<YtDlpCommand>` per process (resetting the cache on error).
- **Format Selection:** Requests `bv*[height<=720][vcodec^=avc1][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv*[height<=720]+ba/b[height<=720]/b` with `--merge-output-format mp4 --concurrent-fragments 4`. This avoids slow AV1 software decoding and avoids adaptive HTTP 403 partial-range throttling seen on raw `googlevideo.com` URLs.
- **Atomicity & Coalescing:** Downloads go to `<cacheDir>/<videoId>.<pid>.<timestamp>.tmp.mp4`, get duration-verified via `ffprobe` (`probeDurationMs`), and atomically `rename()` to `<cacheDir>/<videoId>.mp4`. `inFlight` maps `VideoId -> Promise<MediaAsset>` so parallel requests share one download.

## 3. FFmpeg Capabilities, Escaping, & Portrait Encoding (`src/clip/cutter/ffmpeg.ts`)

- **Host `libass` Check:** `hasSubtitlesFilter()` runs `ffmpeg -hide_banner -filters` and matches `/^\s*[T.][S.][C.]?\s+subtitles\s+/m` (supporting both 2-column and 3-column capability flags like `TSC` or `T..` in FFmpeg 8.x).
  - `"auto"` resolves to `"burn"` if `subtitles` exists, otherwise `"soft"` (`mov_text` + `.srt`/`.vtt` sidecars).
  - Explicit `"burn"` throws `VideoCutError` immediately if `subtitles` is missing.
- **Two-Pass Filtergraph Escaping (`escapeSubtitlesFilterPath`):**
  1. `FfmpegVideoCutter.cut()` and `exportEditedClip()` call `resolve()` on `mediaPath` and `outDir` at entry so relative paths containing `:` (e.g. `rel:src/video.mp4`) never trigger `libavformat` protocol parsing errors.
  2. `escapeSubtitlesFilterPath` escapes `\`, `:`, `=`, `'`, and leading/trailing whitespace (`[ \t\n\r]`) for FFmpeg level-1 `av_get_token`, then wraps in single quotes escaping `'` as `'\''` for level-2 `avfilter_graph_parse`.
- **Portrait Framing Chains (`720x1280`, `yuv420p`, `libx264 -preset veryfast -crf 20`, `aac 128k`, `-movflags +faststart`):**
  - `crop`: `crop=min(iw\,ih*9/16):min(ih\,iw*16/9),scale=720:1280:flags=lanczos,setsar=1`
  - `blur-pad`: `-filter_complex` splitting `[0:v]` into `boxblur=20:5` background (`720x1280`) and aspect-preserved foreground overlaid centered via `overlay=(W-w)/2:(H-h)/2,setsar=1`.

## 4. Styled Canvas Overlay Burn (`src/clip/cutter/caption-burn.ts`)

Because macOS `ffmpeg` lacks `libass`/`drawtext` and users in `/dashboard` edit captions directly, `exportEditedClip` renders crisp rounded-pill subtitle PNGs with `@napi-rs/canvas`:
- **Normalization (`normalizeOverlayCues`):** Clamps cues to `[0, clipDurationMs]`, trims blank text, sorts by `(startMs, endMs)`, and forces monotonically non-overlapping intervals (`startMs = max(cue.startMs, prevEndMs)`).
- **Styles:** `"classic"` (`#f8f8f0` text on `rgba(23,25,20,0.84)`) and `"bold"` (`#c5fa52` text + 2px border on `rgba(23,25,20,0.92)`), max `4` wrapped lines with ellipsis overflow.
- **Compositing:** Emits `empty.png` + deduplicated `cue-N.png` files into `.overlay-<hex>/`, writes an `ffconcat version 1.0` timeline (with final trailing frame), and passes `-f concat -safe 0 -i overlay.ffconcat` to `overlay=0:H-h-<offset>:eof_action=pass`. Temp files are always removed in `finally`.

## 5. HTTP Range Streaming (`src/server.ts`)

- Clip media routes accept `/api/media/clips/:videoId/:runId/:filename`, validate `isVideoId`, `RUN_ID_REGEX` (`^[a-f0-9]{8,24}$`), `CLIP_FILENAME_REGEX` (`^[a-zA-Z0-9._-]+\.(mp4|vtt|srt)$`), and `resolve(clipsRoot, ...)` containment.
- Single `bytes=` ranges return `206 Partial Content` (or `416` when unsatisfiable), advertise `Accept-Ranges: bytes`, and destroy open `ReadStream` handles on `res.once("close")` to prevent descriptor leaks during browser seeks.
