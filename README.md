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

Manual upload stores real MP4/QuickTime/WebM bytes and probes their duration.
For offline speech-to-text, install whisper.cpp (on macOS: `brew install
whisper-cpp`), then verify `whisper-cli --help`. Download an appropriate
[GGML model](https://huggingface.co/ggerganov/whisper.cpp/tree/main) once, outside
the application. On macOS use a libass-enabled FFmpeg such as Homebrew's
`ffmpeg-full`, putting its bin directory first for this shell only.

```sh
export WHISPER_BIN=whisper-cli
export WHISPER_MODEL_PATH=/absolute/path/to/ggml-base.en.bin
export VIRALITY_MEDIA_MODE=node
pnpm dev
```

Use a multilingual model when transcribing supported non-English languages.
A missing executable or model logs a configuration status and preserves the
weaker audio-only suggestions; no caption text is invented. Once configured,
a native processing error goes through existing job failure and refund.
Silence, music labels and unfinished speech need not produce a candidate.
Moment selection uses complete timed segment edges, not inferred word-level
boundaries. Native captions are burned into the edited clip and exported as
a clip-relative WebVTT sidecar. Trial MP4s keep the watermark.
See [ADR 0004](docs/adr/0004-offline-whisper-transcription.md).

For optional YouTube link inspection, configure `YOUTUBE_METADATA_API_KEY`.
Metadata access and a pasted link do not grant permission to copy video.
Acquisition stays off unless the operator has documented applicable
authorization, sets both `ENABLE_YTDLP=true` and
`YOUTUBE_DOWNLOAD_PERMISSION=true`, and supplies the exact IDs in
`YOUTUBE_APPROVED_VIDEO_IDS` (comma-separated). Unsupported or unavailable
videos fall back to manual upload. Optional caption lookup for the same approved IDs requires `YOUTUBE_ALLOW_CAPTION_LOOKUP=true`. A blocked or unavailable caption feed does not bypass access restrictions: available authorized media can use local speech-to-text or weaker audio-only suggestions. The release suite never contacts YouTube.

## Production release gate

The Cloudflare-only build serves the site but cannot execute Whisper and
FFmpeg. Its production media mutations return an explicit unavailable error
before reserving minutes. It never uses the demo YouTube metadata; official
metadata requires the server-only `YOUTUBE_METADATA_API_KEY` binding.

Do not release this branch as a Cloudflare-only upgrade for active clipping
users. First run the Node app behind the site's same-origin reverse proxy with
a staging database, persistent private media storage, and the configured
Whisper model and FFmpeg. From a test account, verify one authorized source
through Get Clips, View clips, playback and export, then verify a failed job
refunds its reservation. Keep direct YouTube acquisition off unless the
source is explicitly authorized and the configured provider works. Neither
the local upload test nor the approved fixture validates live YouTube access.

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


To verify actual offline recognition and the real upload-to-download flow:

```sh
export WHISPER_BIN=whisper-cli
export WHISPER_MODEL_PATH=/absolute/path/to/ggml-base.en.bin
export VIRALITY_STT_SAMPLE=/absolute/path/to/a-short-speaking-video.mp4
VIRALITY_REAL_MEDIA_TESTS=1 VIRALITY_REAL_STT=1 pnpm test
VIRALITY_REAL_MEDIA_TESTS=1 VIRALITY_REAL_STT=1 pnpm test:e2e
```

Without the real STT flag, the manual browser flow uses a local fake executable
that produces whisper.cpp JSON. With the flag enabled, an additional browser
flow verifies recognition, fractional trimming, burned-in MP4 download and VTT
offsets. Do not commit model weights, speech samples or credentials.
