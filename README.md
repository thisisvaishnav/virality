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

## Try the 540 × 960 browser preview locally

In the signed-in app, load a YouTube link or upload an original in **Configure**. On a supported native media backend, enter the preview start second and choose **Play framed preview**. Choose **Two cams** and drag the camera boxes while the 540 × 960 preview updates. **Frame this moment** captures the displayed source frame for cropping. The existing **Make shorts** flow saves the framing and generates captions and final-quality exports after analysis.

With the native YouTube tools and private cookie file configured, use the loopback-only browser lab:

```sh
pnpm preview:local
```

Open `http://127.0.0.1:5174/preview-540.html`, paste a public YouTube URL, and enter a 1–60 second interval. **Play original** starts the official YouTube player without performing extraction. **Preview 540 × 960** prepares a bounded excerpt and composites it in the browser. **Generate captions** transcribes the same cached excerpt afterward. The lab does not connect to the application database. Some videos cannot be embedded or fetched; the original playback and the cropped preview are distinct.

To try a stacked two-camera preview, choose **Frame this moment** on the framed player and select **Two cams** in **Frame it**. Drag green Cam 2 to the top subject and blue Cam 1 to the bottom subject; select a camera and drag an edge or corner to resize. **Free resize** lets you adjust the width and height independently. Both panes update immediately from the same cached excerpt, without rendering another video. These are two crops of one source, not separate video tracks. Local lab framing is temporary and does not save project configuration.

For an entirely offline preview using an included sample or local file:

```sh
pnpm preview:540
open dist/preview-540.html  # macOS; otherwise open the file in your browser
```

The standalone page uses the production moment preview player with sample footage or a local video file. Try playback, seeking, source/framed view, sample captions, two-camera framing, and the split-screen background. It needs no server, authentication, FFmpeg, or network connection. It does not run transcription, YouTube extraction, or final export; use the full app below for those flows.

To test a real YouTube URL using the same bounded native section acquisition and preview remux as the full app, install yt-dlp (including EJS), Deno, FFmpeg and ffprobe. Supply a private local YouTube-only session file as documented in the [authenticated section configuration](docs/deployment.md#authenticated-section-only-youtube-native-opt-in). Use media you have permission to edit.

```sh
export VIRALITY_YOUTUBE_COOKIE_FILE="/absolute/path/to/private/cookies.txt"
export WHISPER_MODEL_PATH="/absolute/path/to/ggml-base.en.bin" # optional captions
pnpm preview:youtube "https://www.youtube.com/watch?v=YOUR_VIDEO_ID" 120 150
open dist/youtube-preview-540.html
```

The command times extraction of the selected 30-second window, optionally transcribes its audio locally, and builds an offline preview. It does not use the application database, sign-in, processing credits, or full-source downloads. It tests a specified window, not automatic moment discovery or final export. YouTube availability depends on session and provider access. The generated HTML contains the excerpt; keep it private and remove it when finished.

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
