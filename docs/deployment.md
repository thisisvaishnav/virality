# Virality deployment

- **Validation:** GitHub Actions runs once per pull request update targeting `main` and again after a push to `main`. A newer pull request commit supersedes an older check.
- **Production:** Cloudflare Workers Builds owns production deployment from `main`. Keep the repository root, build command `pnpm build`, and production deploy command `pnpm deploy` in the Worker’s Build settings.
- **Worker check:** CI bundles the Worker and built assets with Wrangler's dry run. It does not upload or deploy, use production credentials, or check runtime services.
- **Previews:** Use a separate Cloudflare preview configuration with isolated credentials and bindings if previews are needed. Don't target the production Worker from a preview command.
- **Vercel:** Not part of the repository’s GitHub Actions. A Vercel status or deployment originates from the Vercel project’s Git connection, which can be disconnected in that project’s Settings → Git without uninstalling the account-wide app.
- **Check a rollout:** Open the Cloudflare Workers Builds result for the merged Git SHA, then verify the live site. A green dry run or preview does not mean production was updated.

## Local Node upload (opt-in)

The Cloudflare Worker does not run FFmpeg or Whisper. Keep its media, billing
and publishing gates disabled until the real hosted integrations are verified.
The local Node process runs on loopback only and refuses native mode when
`NODE_ENV=production`. Native mode accepts original video uploads; it does not
offer YouTube clipping or use fixture checkout/publishing.

Install FFmpeg with the subtitles filter, ffprobe, and whisper.cpp. Use a local
Whisper model you can read and a private media directory (mode 0700). For example,
on macOS put the Homebrew `ffmpeg-full` binaries first on your path:

~~~sh
export PATH="/opt/homebrew/opt/ffmpeg-full/bin:$PATH"
export WHISPER_BIN=whisper-cli
export WHISPER_MODEL_PATH="/absolute/path/to/ggml-base.en.bin"
export VIRALITY_MEDIA_ROOT="/absolute/path/to/private-local-media"
VIRALITY_MEDIA_MODE=node pnpm dev
~~~

The process rejects non-loopback app, database, and Supabase URLs in native mode. Upload a valid MP4, MOV or
WebM from Configure (50 MiB maximum); browser previews and production deployment
configuration do not enable processing. Source files use private opaque names.
The local job process handles the timed transcript, moment suggestions and video
export without a third-party API.

With an isolated PostgreSQL test database and Chromium, set
`VIRALITY_STT_SAMPLE` to a local MP4 with at least 90 seconds of English speech
and run:

~~~sh
VIRALITY_REAL_MEDIA_TESTS=1 VIRALITY_REAL_STT=1 pnpm check
VIRALITY_REAL_STT=1 pnpm test:e2e --skip-build real-speech-upload
~~~

The browser test uploads a bounded extract, checks a timed transcript and trim,
then decodes the downloaded MP4 locally. It does not contact YouTube or prove
a hosted production worker.
