# Feature: Batch Clip Pipeline (`POST /api/clips` & CLI)

## Sub-features
- `POST /api/clips` (`src/server.ts`) executing full `ClipService.createClips` pipeline into `<clipsDir>/<videoId>/<runId>/`.
- `src/cli.ts` (`pnpm start`) with `--out`, `--cache`, `--min-sec`, `--max-sec`, `--max-clips`, `--lang`, `--caption-mode`, `--segmenter`, `--aspect`, `--framing`.

## How to get to it (user POV)
Run the CLI on a YouTube URL/ID or `POST /api/clips` with framing/segmenter options, then download or stream generated MP4, VTT, and SRT files.

## Driving it with HTTP / CLI
1. `POST /api/clips` with `{ youtubeUrl, minSec, maxSec, maxClips, segmenter, aspect: "portrait", framing: "crop" }` -> `200`, each clip carries `videoUrl`, `vttUrl`, `srtUrl`, `width: 720`, `height: 1280`, and `telemetry.functionSummary`.
2. Verify `GET` and `HEAD` on `videoUrl`, `vttUrl`, `srtUrl` plus traversal rejection (`..`, non-hex `runId`, invalid filename -> `400`).
3. Verify `parseCliArgs` rejects invalid aspect, framing, segmenter, `--max-sec < --min-sec`, or missing URL.

## Gotchas
- On macOS `ffmpeg 8.0.1` (no `libass`), `captionMode: "auto"` resolves to `"soft"` (`mov_text` + `.vtt`/`.srt` sidecars) while explicit `captionMode: "burn"` fails with HTTP `500` (`VideoCutError`).
- Live YouTube runs require network access and either `yt-dlp` or `uvx yt-dlp`.
