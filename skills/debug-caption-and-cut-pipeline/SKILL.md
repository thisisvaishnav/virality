---
name: debug-caption-and-cut-pipeline
description: "Diagnose and fix failures across Virality's YouTube Innertube caption fetch, srv3 XML parsing, yt-dlp/uvx acquisition, ffmpeg filtergraphs, and Canvas subtitle overlays. Use when captions fail, cuts start mid-sentence, yt-dlp errors, or ffmpeg fails."
---

# Debug Caption & Cut Pipeline

Targeted triage procedure for `virality` media and caption bugs.

## 1. Identify the Failing Stage

Check `TelemetryCollector` `events` / `functionSummary` or the HTTP error status (`mapErrorStatus` in `src/server.ts`):

| Stage / Symptom | Owning File | First Check |
| :--- | :--- | :--- |
| `InvalidVideoUrlError` (`400`) | `src/caption/video-id.ts` | Check URL host/path (`watch`, `shorts`, `embed`, `live`, `youtu.be`) |
| `CaptionsDisabledError` (`422`), `RateLimitedError` (`429`), `UpstreamSchemaChangedError` (`502`) | `src/caption/providers/innertube-android.ts` | Inspect `INNERTUBE_ANDROID_CONFIG` (`clientVersion`, `endpoint`, `timeoutMs`) and `extractTracks` |
| Mid-sentence cuts or negative gaps | `src/caption/providers/innertube-android.ts` | Inspect `groupWordTokensToCues` (`SENTENCE_END_REGEX`, `hasPunctuation`, `MIN_CUE_DURATION_MS`) |
| Intro/outro clips or wrong duration | `src/clip/segmenter/viral-heuristic.ts` & `hybrid-viral.ts` | Check `groupIntoSentenceUnits`, `INTRO_GREETING_REGEX`, `OUTRO_CTA_REGEX`, and `parseHybridPicks` |
| `MediaAcquisitionError` (`502`) / missing `yt-dlp` | `src/media/youtube-ytdlp.ts` | Verify `yt-dlp --version` or `uvx yt-dlp --version` and `probeDurationMs` |
| `ffmpeg` filter/protocol error or `VideoCutError` (`500`) | `src/clip/cutter/ffmpeg.ts` | Check `resolve()`, `escapeSubtitlesFilterPath`, `hasSubtitlesFilter` (`[T.][S.][C.]?`), `buildBaseVideoChain` |
| Missing/misaligned burned captions in `/dashboard` export | `src/clip/cutter/caption-burn.ts` | Check `normalizeOverlayCues`, `computeBannerLayout`, `ffconcat` cue durations, `.overlay-*` cleanup |

## 2. Reproduce Locally Without Network First

Never guess on live YouTube URLs when a synthetic fixture reproduces it:
- For `srv3` XML bugs, add a fixture `<timedtext>` test in `test/caption.test.ts`.
- For FFmpeg path/filter/overlay bugs, reproduce against a `lavfi` generated clip in `test/clip-pipeline.test.ts` (note: on macOS without `libass`, use `movie=` only as a filter-escaping proxy and keep `subtitles=` explicitly labeled unexecuted without `libass`).
- For server/API bugs, reproduce via `createAppServer()` with isolated `mkdtemp` `cacheDir`, `clipsDir`, and `benchmarksPath`.

## 3. Fix at the Boundary & Escalate

1. Fix at the single owning module (`knowledge/architecture.md`) — never duplicate `resolveLlmConfigFromEnv`, URL regexes, or `escapeSubtitlesFilterPath`.
2. Finish with `skills/harden-from-lesson/SKILL.md` so the bug class cannot return.
