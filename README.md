# Virality

Virality turns long-form video into clips you can review, edit, and download.

## Run locally

Use Node.js 22+ and pnpm, a nonproduction Supabase/Postgres environment, and
FFmpeg/ffprobe on PATH. Real rendering requires libx264, AAC, libass, and
local fonts. Configure the local database and Supabase variables as described in
`.env.example`. Do not run schema setup against an unintended database.

```sh
pnpm install --frozen-lockfile
pnpm db:setup
VIRALITY_MEDIA_MODE=node VIRALITY_MEDIA_ROOT="$PWD/tmp/source-media" pnpm dev
```

The Node API starts the media runtime alongside the existing application queue;
the frontend and polling routes do not need a separate development command.
Only the Node entry point supports real media mode. Keep the media root private
and on persistent storage. The default mode remains the fixture-backed app.
The Cloudflare Worker entry point deliberately has no native-media adapter;
deploying a separate media runtime and private object storage is not part of
this run. See [ADR 0003](docs/adr/0003-node-media-worker-and-source-storage.md).

Manual upload stores actual MP4/QuickTime/WebM bytes, and duration is probed on
the server. No paid transcription provider is configured: audio-only suggestions
are based on measured activity, marked as weaker, and never invent captions.
An authorized transcription source can implement the SpeechToText port; the
release test injects deterministic timed text. Clips may be video-only if the source has no audio. Saved captions use static styles
in exports, plus WebVTT. Trial video has a burned watermark; the paid output
does not. This is not a claim of production-ready billing, email, publishing,
phrase-level transcription, or Cloudflare processing.

For optional YouTube link inspection, configure `YOUTUBE_METADATA_API_KEY`.
Metadata access and a pasted link do not grant permission to copy video.
Acquisition stays off unless the operator has documented applicable
authorization, sets both `ENABLE_YTDLP=true` and
`YOUTUBE_DOWNLOAD_PERMISSION=true`, and supplies the exact IDs in
`YOUTUBE_APPROVED_VIDEO_IDS` (comma-separated). Unsupported or unavailable
videos fall back to manual upload. Optional caption lookup for the same approved IDs requires `YOUTUBE_ALLOW_CAPTION_LOOKUP=true`. A blocked/unavailable caption feed falls back to audio-only suggestions; it does not bypass access restrictions. The release suite never contacts YouTube.

## Verify with no external provider calls

Set `TEST_DATABASE_URL` to a disposable local Postgres database. Install a
Chromium browser, or set `CHROME_PATH` to the existing executable.

```sh
pnpm typecheck
pnpm exec tsc -p engine/tsconfig.build.json
pnpm exec tsx engine/test/media-smoke.ts
VIRALITY_REAL_MEDIA_TESTS=1 pnpm test
VIRALITY_REAL_MEDIA_TESTS=1 pnpm test:e2e
```

Tests generate media temporarily; no video fixture or credentials are committed.
The real-media browser suite checks both a manual upload and an approved YouTube
fixture through Configure, Moment Review, and downloadable MP4/WebVTT. Browser
success is not proof that an external provider or production deployment works.
