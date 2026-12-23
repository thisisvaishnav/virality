# Virality deployment

- **Validation:** GitHub Actions verifies pull requests targeting `main` or `pre-main`, and pushes to `pre-main`. A newer pull request commit supersedes an older check.
- **Production:** Cloudflare Workers Builds owns production deployment from `main`. Keep the repository root, build command `pnpm build`, and production deploy command `pnpm deploy` in the Worker’s Build settings.
- **Worker check:** CI bundles the Worker and built assets with Wrangler's dry run. It does not upload or deploy, use production credentials, or check runtime services.
- **Previews:** Use a separate Cloudflare preview configuration with isolated credentials and bindings if previews are needed. Don't target the production Worker from a preview command.
- **Vercel:** Not part of the repository’s GitHub Actions. A Vercel status or deployment originates from the Vercel project’s Git connection, which can be disconnected in that project’s Settings → Git without uninstalling the account-wide app.
- **Check a rollout:** Open the Cloudflare Workers Builds result for the merged Git SHA, then verify the live site. A green dry run or preview does not mean production was updated.

## Pre-production (`pre-main`)

- `main` remains the production branch. Put pre-production changes on `pre-main`.
- The separate Worker is `virality-pre-main`, using [its own configuration](../wrangler.pre-main.jsonc).
  Its public URL is `https://virality-pre-main.vaishnavxwork.workers.dev`.
- Build the checked-out `pre-main` revision with `pnpm build`, deploy that same
  revision to the native pre-production service, then run `pnpm deploy:pre-main`.
  This command never targets the production Worker. CI verifies pushes to
  `pre-main` and pull requests to either branch; it does not deploy automatically.
- Native pre-production uses `VIRALITY_DATABASE_SCHEMA=virality_pre_main`, a
  restricted schema-owning database role, its own Linux user/media directory,
  and its own service behind `https://media.vaishnav.site:8443`. The existing
  HTTPS service on port 443 is unchanged. Store `NATIVE_BACKEND_TOKEN` as a
  secret on the pre-production Worker and require that same token in the
  origin proxy; reject requests without it. Never commit the token.
  Create the application schema
  before applying `db:setup` with that setting. Never reset `public` for staging.
- Sign-in uses the existing Supabase Auth project. The pre-production service
  must receive **no Supabase secret/admin key**. Verified JWTs establish the
  shared identity; account deletion, seat invitations and identity administration
  are disabled to prevent changing production identities.
- The native database lease allows one worker per database. Stop pre-production
  before starting the production native service against this database. The
  production Cloudflare-only app can remain online during pre-production tests.
- YouTube access from DigitalOcean is currently rejected by the provider.
  Pre-production exposes that error and the original-upload fallback; an enabled
  native backend does not guarantee that the provider will accept a given URL.

## Active native deployment

Production `virality` now proxies API requests to the authenticated native origin
at `https://media.vaishnav.site:8443`, using its own `NATIVE_BACKEND_TOKEN` secret.
The origin maps that token exclusively to production port 3090 and the public
application schema. The pre-production token maps exclusively to port 3091 and
its isolated schema. Unknown tokens are rejected before proxying.

Production owns the single database-wide native-worker lease. Pre-production
processing is paused; restart it only after stopping production, or after
implementing and verifying independent worker leases. Its branch, static site,
and isolated data remain available for future releases.

## Authenticated section-only YouTube (native opt-in)

Set `VIRALITY_YOUTUBE_COOKIE_FILE` to an absolute private Netscape cookie file
containing only YouTube-domain records. The seed must be a regular file owned by
root or the native service user, mode0600; its parent should be private. Install
it outside Git and never put cookie values in environment variables or logs.
This selects authenticated sections instead of full-source video acquisition.
The pinned yt-dlp/Deno/FFmpeg toolchain remains required. Do not combine it with
the authorized catalog or trusted-publisher configuration.

The app persists source metadata with no full-video file. Analysis obtains
only audio excerpts, at most180seconds each. Reference frames/previews and
exports obtain only bounded video sections, at most60seconds each. Incoming encrypted bytes are counted through a short-lived loopback CONNECT
tunnel with approved YouTube hosts, public pinned IPv4 addresses and no TLS
decryption. Transfers stop at their input budget independently of output limits.
Each operation uses its own private cookie copy; temporary sections and cookies are removed on
success, failure and cancellation. Sections are re-encoded at their requested
boundaries to avoid misaligned keyframe padding. yt-dlp/FFmpeg may fetch container
indexes and nearby media data to seek; retained source-video storage is zero.

The application checks account/workspace ownership before and after acquisition.
Only public/unlisted completed videos are accepted; a signed-in session must not
expose private or membership-only videos. Anonymous metadata does not use the
session. Expired/rejected sessions fail without consuming analysis minutes and
must be renewed by the operator using a protected cookie file.

Concurrent inspections of the same video share one discovery operation. An explicit
expired-cookie or bot-verification response pauses new discovery attempts for 30 seconds; replacing or updating
the configured private cookie file allows immediate retry without a service restart.
Network failures are reported separately and do not require session replacement.
Fresh permission checks still run before and after section acquisition. Failed fresh
checks invalidate cached metadata. The pause limits repeated failures; it does not
renew a YouTube login or establish a throughput guarantee.
Source-specific rejections, such as country restrictions or a generic HTTP 403,
do not pause discovery of other videos.

`YOUTUBE_PROVIDER_ACCESS_REJECTED` means that the provider rejected discovery from
the native worker. `YOUTUBE_SOURCE_NOT_PERMITTED` remains the result of a source
permission denial. A rejected login must not be presented as a request for per-video
approval. Keep raw provider diagnostics private; application errors never include
cookie values, signed media URLs, or subprocess stderr.

Paid normal exports retain the existing1080p policy; trial exports retain720p
watermark/limits. With `VIRALITY_ENABLE_4K_EXPORTS=1`, the review page offers4K only
when source metadata reports an original4Ktrack. Acquisition and rendering
independently verify delivered dimensions;1080p is never relabeled as4K.
4K framing rejects any camera crop that would need enlargement, including portrait crops of landscape originals. Rotated or non-square-pixel sources and background layouts are currently rejected for 4K. Use matching framing or 1080p.
4K exports retain the existing60second limit and host-wide native render slot.
Benchmark the worker under its memory/CPU limits before enabling this flag. The
host lock directory `/run/lock/virality-host-4k-v1` must exist, be owned by the
native user, mode0700, be writable in its systemd sandbox, and be recreated at boot.

## Runtime configuration

- Bind `ASSETS` and `HYPERDRIVE` as defined in [`wrangler.jsonc`](../wrangler.jsonc). The production Worker does not fall back to `DATABASE_URL`.
- Configure `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `APP_URL` for the deployment. Keep `SUPABASE_SECRET_KEY` server-only. The browser receives only the public Supabase URL and publishable key.
- For the Node entry point and schema setup, configure `DATABASE_URL`. Do not use the `:6543` transaction pooler. Run `pnpm db:setup` only against the intended database. The `--reset` option drops application tables.
- Check `GET /api/health` and then `GET /api/public/config`. Liveness does not prove that the database, media ingestion, checkout, or publishing works. See [Deployment availability](business-rules.md#deployment-availability) for the current capability gates.
- Use `TEST_DATABASE_URL` for the local integration and browser suites. For `pnpm test:live`, set `DATABASE_URL` and Supabase settings to an isolated project. The live smoke test applies schema and creates a temporary identity. Never point it at production.

## Local Node upload (opt-in)

The Cloudflare Worker does not run FFmpeg or Whisper. Keep its media, billing
and publishing gates disabled until the real hosted integrations are verified.
The local Node process runs on loopback only and refuses native mode when
`NODE_ENV=production`. Native mode accepts original video uploads and can import public YouTube recordings
when the provider below is configured. It does not use fixture checkout/publishing.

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

## Hosted native media

Run the Node app on a dedicated Linux host behind an HTTPS reverse proxy.
This is a **different runtime** from the existing Cloudflare Worker; do not
route production traffic to it until a private staging deployment has passed.
Keep the managed Worker’s capability flags unchanged. The hosted Node profile needs the explicit provider setup below for YouTube imports.
Dodo checkout and social publishing remain unavailable without their own providers.

Use one replica and a direct PostgreSQL connection, not a transaction pooler.
Prepare a separate staging database and real staging Supabase Auth, provision
the project schema with `pnpm db:setup` (never `--reset` on existing data), and
configure the Supabase Site URL and auth redirect allowlist for the staging
origin. Back up and monitor PostgreSQL and the dedicated media volume. Run
the service as an unprivileged user; place `VIRALITY_MEDIA_ROOT` on a mounted,
private, writable volume owned by that user (mode 0700) before starting. Only
use a trusted reverse proxy on the same host; the app binds loopback. The
PostgreSQL startup lease rejects a second worker using the same DB. An abruptly
interrupted analysis is requeued without reserving minutes again. Pending
renders recover before the service begins accepting requests.

Install from the lockfile, build with `pnpm build`, and run the same source
revision under a service supervisor. Install Node 22+, FFmpeg with libass,
ffprobe, whisper.cpp and a verified model, just as described above.
Keep all settings in the host's private secret store / restricted environment
file; never use a committed environment file. The production profile checks:

- `NODE_ENV=production`, `VIRALITY_MEDIA_MODE=hosted`, and a loopback app port,
  for example `PORT=3000`.
- `APP_URL` and `SUPABASE_URL` are HTTPS origins. Set private
  `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`. Use the staging project
  for staging; production test runs must never use staging fixtures.
- `DATABASE_URL` uses a directly reachable server with
  `?sslmode=verify-full`; install the database trust root if needed. Do not
  disable certificate checks or put secrets in command arguments or logs.
- `VIRALITY_MEDIA_ROOT` exists before the process starts; `WHISPER_BIN` and
  `WHISPER_MODEL_PATH` point to the native binary and checked model.
  Whisper uses at most four threads and never more than the process CPU
  affinity allows. Set `WHISPER_THREADS=2` on a two-vCPU worker if your
  supervisor limits CPU by quota rather than affinity. Set it to a lower
  value only if your own measurements show lower overall job latency.
- A supervisor runs `node --import tsx src/server/index.ts` from the built
  checkout and gives it at least 25 seconds to stop before forced termination.
  Set storage, CPU and memory quotas and monitor free space, active jobs and
  process restarts. Use an HTTPS proxy with a multipart body cap slightly
  above 50 MiB (e.g. 52 MiB), and rate-limit account and upload traffic.

Before exposing the service, confirm the media volume is mounted, run the
browser flow against isolated staging with real sign-in, verify captions/playback,
restart during processing and after rendering, and verify that another account
cannot download the clip. Then test a representative longer video inside the
upload cap. Confirm the provider gates are off and the Node backend does not
serve a development outbox. Check queue health and disk/CPU limits under
representative load. Run the public stage health checks before switching any
traffic. The Cloudflare Worker remains the fallback; don't share its database
with an independently deployed staging server.


### Optional large original uploads (isolated native worker)

Leave `VIRALITY_ORIGINAL_UPLOAD_MAX_BYTES` unset by default. Set a byte
limit deliberately (at most 16 GiB) only on a privately tested native worker.
For example, `7516192768` allows files up to 7 GiB. This does not change the
50 MiB limit on ordinary multipart requests. For larger files, Configure uses
an authenticated binary request only when the native worker advertises this
cap. The request streams directly to the private source-media directory.
Only one original upload can acquire the worker's ingest slot; no second
large body is stored while it is busy. The worker requires the declared byte
count to match, reserves at least 1 GiB available headroom at admission, and
caps transfer time at 30 minutes. This is not a filesystem quota: check all
other writers, retention expiry, and free space on the mounted private volume.
Unfinished original uploads are not resumable with this transport. The worker
does not fetch a URL submitted by the browser and does not open YouTube import.

The HTTPS reverse proxy must not spool large request bodies. For example,
configure Nginx specifically for the original endpoint:

~~~nginx
location = /api/sources/upload-original {
    client_max_body_size 7g;
    client_body_timeout 60s;
    proxy_http_version 1.1;
    proxy_request_buffering off;
    proxy_read_timeout 31m;
    proxy_pass http://127.0.0.1:3000;
}
~~~

Make the proxy's body-size cap agree with the configured worker cap, and
ensure existing authentication, TLS, logging and rate limits also cover
this exact endpoint. Enabling the native original route opens a 31-minute
loopback HTTP request timeout (headers still have a 60-second deadline);
enforce client-body idle and size limits at the proxy for all routes. The app does not require the Content-Length header but
validates it when present and always counts the streamed body. Only send an
original you are authorized to process. Test slow or aborted clients, limited
storage, and memory use under your actual reverse proxy before rollout.

### Private high-resolution staging gate

Set `VIRALITY_ENABLE_8K=1` only on the isolated native worker after the high-resolution tests pass. With it enabled, Virality probes real video tracks (not attached artwork), prefers the largest track within 36 million pixels and 8192 pixels per edge, and renders the selected interval from the retained original. It still applies the existing output plan: vertical 1080p for paid exports, 720p watermarked for trials. The native worker serializes analysis and rendering in this mode. For tracks above DCI 4K, FFmpeg uses a single input decoder thread. Export and detector timeouts are unchanged.

To proof-test intake, set `VIRALITY_ORIGINAL_UPLOAD_MAX_BYTES=536870912` and pass a locally authorized video with spoken audio over 50 MiB via `VIRALITY_E2E_ORIGINAL_FILE`. The browser test checks the streaming endpoint, hashes stored bytes against the input, and then checks discovery, captions, a playable export, and restart recovery. Use the disposable staging database and environment above, not a live account. The limit is opt-in; regular multipart uploads remain capped at 50 MiB. Start with a limit well below the disk quota, configure the reverse proxy to stream (not buffer) the original request body, and enforce its idle limits. Allow enough time for actual upstream client speeds within the documented hard deadline.

Range experiments are not a public media-fetch route. Only test immutable, explicitly approved provider objects. Preflight an exact 206 range response, pin a strong object validator, and cap total bytes including repeated reads and preroll. If the origin cannot prove stable byte ranges, use a single bounded private spool only if the source and quota permit; otherwise stop and request the original file. Do not relax the native media parser's network restrictions.

### Opt-in 4K clip export

Set `VIRALITY_ENABLE_4K_EXPORTS=1` on an isolated native worker to test the
**Export current moment in 4K** option on Project Review. It makes a separate
2160p-class MP4 for one Pro or Agency moment at a time, up to 60 seconds, and
does not replace the standard 1080p clip or change the 720p trial. A 4K or
higher original must be available. Portrait output is 2160×3840; cropping may
reduce the usable source detail. The existing output byte cap remains in
place and ordinary media jobs share a single native lane on an 8K/4K-enabled worker.
On Linux, 4K has a separate host-wide lane guarded by `flock`, with one slot by
default. Set `VIRALITY_4K_MAX_CONCURRENT` (1–4) only on dedicated staging after
measuring its headroom; all workers sharing the host must agree. To change an
initialized host's value, stop all workers first and remove only the
`limit` configuration file; do not remove lock files. Hosted Linux workers use
`/run/lock/virality-host-4k-v1` outside service-private temporary directories.
Provision this directory for the common worker account if necessary and
keep it on a shared host mount. Local Linux uses
`/tmp/virality-host-4k-v1`. Non-Linux development keeps a single 4K slot per worker.

Before upgrading an existing **staging** database, run the repository's
idempotent `pnpm db:setup` (never `--reset`) against that database. It adds
private clip render-revision metadata and its lookup index. No export
storage migration is needed for the tested path: finished MP4s remain in
the existing private Postgres byte store, at most 64 MiB per export.
Larger exports would need a separate output-storage design.

The startup and periodic cleanup sweep only the private render scratch root.
It removes hour-old, unlocked render directories and leaves uploads and saved
clips alone. A crashed remote export is marked failed rather than silently
restarted with a new transfer budget. An explicit retry is a new bounded
attempt.
Do not enable it on the public worker until staging has verified resource
usage and downloads on the intended hardware. This does not enable fetching
from YouTube or affect uploaded-original retention.

### On-demand moment review preview

Review lists scored moments without waiting for media or previous exports.
Selecting **Preview moment** requests up to the first 60 seconds of that
moment from a private stored original or verified 360p/480p YouTube tracks.
Authenticated section acquisition prepares the watermarked H.264/AAC preview
and the worker remuxes exact prepared sections to MP4 without a second video
encode. Indexed sections and stored originals use one bounded preview encode.
The browser composes a 540 × 960 vertical canvas (or a 540-pixel short edge
for other aspects) with live framing, captions, source playback and in/out
seeking; this is an approximation, not the final export. The YouTube input is
capped at 16 MiB, the response at 8 MiB, and the total deadline is 30 seconds
(90 seconds for authenticated sections). A section-only source never falls
back to downloading the complete original. Preview bytes are returned privately; the
server retains no preview or temporary section and charges no processing minutes.
The mounted review may reuse up to 24 MiB of delivered watermarked previews for
60 seconds, keyed by exact moment boundaries, and clears them on leaving the
review or changing account/workspace. A missing index or quality is shown in
Review, with manual upload as the fallback. Standard and explicit 4K
exports retain their existing worker and plan limits.

### Public YouTube URL imports on the native backend

The native Node backend can import public and unlisted YouTube recordings directly,
without an operator-maintained publisher catalog. Configure `VIRALITY_MEDIA_MODE=node`
for local development or `VIRALITY_MEDIA_MODE=hosted` for the production native origin.
Keep the existing FFmpeg, FFprobe, Whisper model, database, and Supabase settings.
Set these **absolute executable paths** before starting the server:

```sh
VIRALITY_YTDLP_BIN=/opt/virality/bin/yt-dlp
VIRALITY_DENO_BIN=/opt/virality/bin/deno
```

Install a current, verified yt-dlp distribution including its EJS dependency
(`yt-dlp[default]` for Python installations), and Deno. Startup verifies both
executables. An absent `VIRALITY_YTDLP_BIN` leaves general YouTube imports disabled.
The authorized catalog/trusted publisher configuration takes precedence and keeps
its existing restrictions; each worker uses one source provider.

A signed-in workspace member pastes a YouTube URL, selects **Load YouTube video**,
then waits for import before configuring framing and choosing **Make shorts**.
Import reads metadata and downloads the selected video/audio tracks into private
storage, keeping the source's YouTube identity. Existing local transcription,
reference frames, clip generation, MP4 downloads, source deletion and retention
then use those stored bytes. The metadata-only inspect route is authenticated;
anonymous metadata acquisition stays disabled for this provider.

Limits are four hours per recording, 1080p acquisition, 1 GiB combined downloaded
tracks, 1 GiB stored output, a ten-minute acquisition deadline, and one import
at a time per Node process. Extra imports receive a retryable busy response.
Reserve disk space on both temporary and persistent media volumes. Imports use
canonical YouTube video identities, ignore local yt-dlp configurations/plugins,
and never pass remote URLs to FFmpeg. Private, live, encrypted, inaccessible, or
oversized recordings fail with an upload fallback; a public URL does not guarantee
that YouTube will permit server-side acquisition. Import only media you have
permission to edit. Acquisition itself does not reserve processing minutes;
existing analysis jobs account for the selected processing interval.

For the hosted app, route the browser's same-origin `/api` requests to the native
Node origin, or serve the app from that origin. The Cloudflare-only Worker still
cannot execute yt-dlp, FFmpeg, or Whisper and continues reporting generation as
unavailable. Do not enable a capability flag on the Worker to simulate this path.
Allow the import deadline through the reverse proxy and keep the media directory
persistent, service-owned, and mode `0700`.

The existing Cloudflare frontend can keep its URL after native acceptance by
setting the Worker's `NATIVE_BACKEND_ORIGIN` to the native backend's verified
HTTPS origin. This forwards all `/api/` requests, including auth, config, uploads,
job polling and downloads, to that single backend. Static frontend assets remain
on Cloudflare. Upstream redirects are not followed with bearer credentials;
upstream failures return `503 MEDIA_BACKEND_UNAVAILABLE` without replaying the
request against the Worker's database. Leave the binding unset until native
sign-in, database access, actual YouTube acquisition, and export pass from the
host. Removing the binding restores the previous Worker API routing.

Run `VIRALITY_REAL_MEDIA_TESTS=1 pnpm exec vitest run test/integration/youtube-import-flow.test.ts`
and `VIRALITY_REAL_MEDIA_TESTS=1 pnpm test:e2e youtube-import` with working native
binaries and the isolated test database. Those tests replace only the external
YouTube process and speech transcription boundaries; they exercise real private
storage, frame extraction, analysis, rendering, and decodable MP4 downloads.

### Authorized indexed acquisition (native staging only)

The candidate provider has no built-in demo video. Its operator-managed
catalog is the permission boundary, not a list submitted by the user.
A signed-in workspace member can paste an eligible public link in
Configure. The anonymous metadata endpoint remains off, and the public
worker does not enable this path. Use only sources the service is
authorized to access and transform.

Use `VIRALITY_MEDIA_MODE=staging` with `NODE_ENV=staging` on a private
worker, or `VIRALITY_MEDIA_MODE=node` with the loopback dev stack.
The hosted staging mode still requires the existing verified HTTPS,
PostgreSQL TLS and private media directory checks. Set these absolute
paths:

- `VIRALITY_AUTHORIZED_YOUTUBE_CATALOG`: a small trusted JSON file, not
  group/world-writable. It is read at worker startup; restart this
  isolated worker to apply catalog edits. Grants expire without restart.
- `VIRALITY_YTDLP_BIN` and `VIRALITY_DENO_BIN`: separately verified,
  pinned executables. FFmpeg and FFprobe must still be on PATH.
- `VIRALITY_ENABLE_4K_EXPORTS=1` and
  `VIRALITY_4K_MAX_CONCURRENT=1` for the low-memory host.

The catalog declares exact HTTPS `origins`, and `sources` with
`videoId`, `durationSec`, `permittedUntil`, and `tracks`. The tracks
are independently normalized video (AV1, VP9, or H.264/AVC, with real
width and height) or audio (AAC or Opus, with language). A track's
`windows` contain `startSec`, `endSec`, and an exact `range` with
`url`, `offset`, `length`, `objectLength`, and `inputFormat`
(`mov` or `matroska`). Instead of one range, the trusted index may
supply an ordered `parts` array with the initialization and media
pieces needed to assemble that zero-based track. Each part has the
same four transport fields. `wholeSegment: true` permits HTTP 200
only for exactly pre-sized fragment objects; other parts require an
exact HTTP 206. Whole logical video windows are prohibited.

Declare verified caption `intervals` including known silence, or
supply optional `audioExcerpts` with AAC/Opus codec, language,
`bitrateKbps`, and independently normalized, exactly indexed audio
windows. Media is never acquired for a cached, fully covered
analysis. A missing precise audio index fails rather than reading
the original. yt-dlp discovers current format IDs, types and
languages without downloading. An index must be supplied by the
authorized media publisher; the candidate does not demux arbitrary
YouTube DASH/HLS manifests into normalized ranges.

The existing stream validator checks assembled media codec,
orientation and timeline, and FFmpeg only receives local paths.
An authorized staging worker emits aggregate input and socket counts
for previews and selected exports, including bounded retry traffic.
No URL or account identifier is emitted. This is not a wire-byte
meter; TCP/TLS framing and discovery metadata are outside those
counts. Keep ordinary Pro/Agency output at 1080p. The staging 4K
action is explicit and incompatible sources fail before export.

#### Automatically indexed publisher tracks

An authorized catalog track may now declare `playlist: { url }` in place
of manual `windows`. This path supports closed, non-encrypted HLS VOD
playlists with a single fMP4 initialization map, known independent
segments, and no discontinuities. A publisher may attest
`independentSegments: true` when the trusted master manifest declares
it. The worker parses timeline/byte ranges and probes lengths only for
selected objects (at most three HEAD requests in flight). It validates
actual fragment timestamps and keyframes before remuxing to local zero.
Late media, initialization, expected origins and exact response sizes
remain subject to the existing media/socket meter.

For immutable fragmented MP4, `mp4Index` accepts an authorized object
URL, exact object length, strong ETag, and publisher-provided
`initialization` and `index` byte coordinates. The worker reads the small
SIDX itself, plans the selected media range, pins the ETag on subsequent
reads, and validates the init structure, codec, timeline and keyframe.
Unknown SAP types, invalid timelines and changed validators fail closed.
These entry points remove hand-prepared per-moment windows, not the
requirement for an approved publisher and track descriptor. Arbitrary
DASH MPD parsing and live YouTube origin indexing are not enabled.

Set `VIRALITY_FFMPEG_THREADS=2` for the tested two-vCPU staging
configuration (valid values 1–4). The 4K lane defaults to one job and
larger-than-DCI-4K input still caps the decoder at one thread.
