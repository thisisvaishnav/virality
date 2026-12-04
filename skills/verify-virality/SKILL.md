---
name: verify-virality
description: "Verify Virality HTTP routes, link-only dashboard export, Range MP4 streaming, waitlist persistence, CLI, and benchmark APIs in an isolated environment without polluting repo caches. Use before claiming any UI, API, FFmpeg, or CLI change works."
---

# Verify Virality

Model-independent runtime verification guide for `/Users/bombermac/opensource/virality`.

## 1. Launch (Isolated Instance)

Never point verification runs at `./.cache/media`, `./.cache/clips`, or `notes/benchmarks.json` unless you explicitly intend to update the committed benchmark report.

- **Automated isolated HTTP + FFmpeg smoke driver:**
  ```sh
  pnpm verify:smoke
  ```
  `verification/smoke-server.ts` allocates an ephemeral `mkdtemp` root (`cacheDir`, `clipsDir`, `benchmarksPath`), synthesizes a real `1280x720` H.264+AAC test video via `ffmpeg`, boots `createAppServer()` (`src/server.ts`) on `127.0.0.1:0`, exercises all user surfaces, verifies `720x1280` MP4 output via `ffprobe` + HTTP `206` range bytes, and removes its temp workspace in `finally`.

- **Manual server inspection on a dedicated isolated port:**
  ```sh
  PORT=3199 pnpm ui
  ```
  Wait for stdout: `Virality UI listening on http://127.0.0.1:3199`. Only use `PORT=3199` when driving manually; use a temp dir if testing `/api/waitlist` or `/api/benchmarks/run` writes.

- **CLI verification (synthetic or live URL):**
  ```sh
  pnpm start -- "https://www.youtube.com/watch?v=3FGRgi9QxwY" --out /tmp/virality-cli-out --cache ./.cache/media --segmenter viral --max-clips 2
  ```

## 2. Doctor

Before debugging an empty response or server failure, run this read-only check:

```sh
node -v && pnpm -v && ffmpeg -version | head -n 1 && ffprobe -version | head -n 1 && (command -v yt-dlp || uvx yt-dlp --version)
```

Expected:
- Node `>= 22`, `ffmpeg` & `ffprobe` present (note: macOS `8.0.1` lacks `libass`, which is normal — `cut()` auto-selects `"soft"` while `exportEditedClip()` uses `@napi-rs/canvas` burn).
- Either `yt-dlp` or `uvx yt-dlp` exits `0`.

## 3. Drive (Feature Map)

Read [`features/README.md`](features/README.md) and drive every feature touched by your change:
- [`features/marketing-and-waitlist.md`](features/marketing-and-waitlist.md)
- [`features/link-only-studio.md`](features/link-only-studio.md)
- [`features/batch-clip-cli-and-api.md`](features/batch-clip-cli-and-api.md)
- [`features/benchmarks-and-telemetry.md`](features/benchmarks-and-telemetry.md)

## 4. Evidence

Proof requires checking **actual outputs and side effects**, not just HTTP `200`:
- Rendered `.mp4` files pass `ffprobe` stream inspection (`width === 720`, `height === 1280` for portrait, valid `h264` codec, non-zero byte size) and `Range: bytes=0-31` returns `206` with `ftyp` header.
- `.vtt` starts with `WEBVTT` and `.srt` contains valid non-overlapping timestamps.
- `POST /api/export` with `"classic"` or `"bold"` cues produces burned-in overlay pixels (and leaves zero leftover `.overlay-*` temp directories).
- `POST /api/waitlist` writes to the isolated `<cacheDir>/waitlist.jsonl` without altering `./.cache/media/waitlist.jsonl`.

## 5. Cleanup

- `verification/smoke-server.ts` closes its own `Server` handle and removes its `mkdtemp` folder in `finally`.
- For manual servers, terminate only the PID you spawned (`kill <pid>`), never `pkill node`.
- Delete any temporary CLI output directories under `/tmp/` after inspecting results; preserve summary JSON logs or screenshots in your verification notes if requested.
