# Feature: Link-Only Clip Studio (`/dashboard`)

## Sub-features
- `GET /dashboard` (`src/ui/dashboard.html`) accepting YouTube URLs only (zero file upload inputs).
- `POST /api/plan` returning `ClipProposal[]` + editable `cues` + `telemetry` without downloading source video.
- `POST /api/export` acquiring YouTube video, rendering styled Canvas caption overlay (`classic` | `bold`), encoding portrait/landscape MP4, and returning `/api/media/clips/:videoId/:runId/:filename` URLs.
- `GET` / `HEAD` `/api/media/clips/:videoId/:runId/:filename` supporting HTTP `206` byte ranges.

## How to get to it (user POV)
Open `/dashboard`, paste a YouTube link, click plan/analyze, select a suggested clip, edit timed captions or style (`classic`/`bold`) and framing (`crop`/`blur-pad`), and export MP4.

## Driving it with HTTP / Smoke Script
1. `POST /api/upload` -> `404`.
2. `POST /api/export` with `uploadId` or `filePath` -> `400`.
3. `POST /api/plan` with valid YouTube URL -> `200` with non-empty `proposals[]`, `cues[]`, and `telemetry.functionSummary[]`.
4. `POST /api/export` with `videoId`, `startMs`, `endMs`, `style: "bold"`, `framing: "blur-pad"`, and edited `cues` -> `200`, `captionModeApplied === "burn"`, `width === 720`, `height === 1280`.
5. `GET` with `Range: bytes=0-31` -> `206`, `ftyp` magic bytes at offset 4; `ffprobe` confirms `720x1280`; `.vtt` starts with `WEBVTT`.

## Gotchas
- `startMs >= media.durationMs` must fail with HTTP `400`.
- Temp `.overlay-*` folders created by `renderCaptionOverlayPlan` must be removed even on `ffmpeg` failure (`finally` block).
