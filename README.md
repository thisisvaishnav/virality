# Virality

Virality turns long videos into short, captioned clips. Upload an original, review suggested moments, adjust the cut and captions, then render and download an MP4 when the media engine is enabled.

## What works where

| Environment | What to expect |
| --- | --- |
| Cloudflare Worker | Serves the web app and API. This checkout disables clip generation in the Worker; a visible upload or YouTube field does not mean it can process footage. |
| Local Node with native media | Processes original uploads and configured YouTube imports with FFmpeg and local Whisper transcription. Use this to test discovery, review and export from end to end. |
| Hosted Node | Runs native media on a separate Linux host. Eligible accounts can select 4K only when the worker enables it and the source supports it. 1080p remains the normal paid export; trial exports are watermarked 720p. |

Native YouTube imports require configured yt-dlp and Deno binaries, and YouTube must permit access from the host. Public availability does not grant permission to edit the footage. The separate publisher workflow uses approved indexed media. See the [deployment guide](docs/deployment.md) for supported modes and release checks.

## Start locally

Install Node.js 22, pnpm 10 and a development PostgreSQL database (CI uses Postgres 16). Run the commands below from the repository root.

```sh
pnpm install --frozen-lockfile
```

Create a root `.env` with your own development settings. These are placeholders, not shared credentials:

```dotenv
DATABASE_URL=postgresql://USER:PASSWORD@127.0.0.1:5432/virality_dev
APP_URL=http://localhost:5173

# For real sign-in, use a development Supabase Auth instance.
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_PUBLISHABLE_KEY=YOUR_DEV_PUBLISHABLE_KEY
SUPABASE_SECRET_KEY=YOUR_DEV_SERVER_SECRET
```

Create the development database before running schema setup. Use a direct or session connection, not the transaction pooler on port 6543. Keep the secret key and database password server-side, and never commit `.env`.

```sh
pnpm db:setup
pnpm dev
```

Open [localhost:5173](http://localhost:5173). Vite proxies `/api` to the app on port 3001. The default development media mode uses stubs; it does not prove real clipping. With real sign-in, allow the local app origin in your development Auth redirect settings.

## Generate a real clip locally

1. Install FFmpeg with subtitles support, FFprobe, whisper.cpp and a Whisper model. Linux also needs `flock`. Use a separate private media directory and loopback endpoints for the app, database and Auth.
2. Set `WHISPER_BIN`, `WHISPER_MODEL_PATH` and `VIRALITY_MEDIA_ROOT`, then start `VIRALITY_MEDIA_MODE=node pnpm dev`. Follow the [native setup example](docs/deployment.md#local-node-upload-opt-in).
3. Sign in, open **Dashboard → Configure**, upload an original you have permission to edit, select a real reference frame, choose one or two cameras and adjust the crops, then make shorts. Review the suggested moments and render a clip. Download it and check playback and captions.
4. To send less data, use **Upload only a time range** and enter a known 15–60 second window. The browser sends only the prepared window; if preparation fails it does not send the full file. The window becomes a new source with timestamps starting at zero. See the [time-range upload guide](docs/browser-selected-window.md).

## Verify changes

Set `TEST_DATABASE_URL` to a separate test database for the integration and browser suites. Never point tests or schema reset commands at production.

```sh
pnpm check                             # lint, dependency checks, types, tests and build
pnpm exec playwright-core install chromium
pnpm test:e2e --skip-build              # use the build produced by pnpm check
VIRALITY_REAL_MEDIA_TESTS=1 pnpm test:e2e --skip-build native-framing  # actual stills + browser crop controls
```

Native media tests require the binaries and a local fixture described in the [deployment guide](docs/deployment.md#local-node-upload-opt-in). On a deployment, check `GET /api/health` for liveness and `GET /api/public/config` for active capabilities. Neither replaces an authenticated upload-to-download smoke test.

## Where to look next

- [Business rules](docs/business-rules.md): account access, trial limits, processing minutes, retention and deployment gates.
- [Deployment guide](docs/deployment.md): Cloudflare, hosted Node, source providers and release verification.
- [Architecture decisions](docs/adr/) and [domain glossary](GLOSSARY.md): why the system is structured this way.
- [Repository guidance](AGENTS.md) and [coding standards](CODING_STANDARDS.md): where to start when changing code.
