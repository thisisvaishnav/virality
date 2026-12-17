# Upload only a time range (prototype)

Open Dashboard → Configure → Upload only a time range. Choose an original you
have permission to edit and enter start/end seconds, 15–60 seconds apart.
Use **Upload selected range**. The normal full-file upload is unchanged and
separate. Try an H.264/AAC MP4 first.

The browser reads the local file through a seekable Blob source. It prepares a
fragmented MP4 with the primary video and audio for the selected range, with a
50 MiB output cap. It keeps the original local and sends the prepared file
through the existing authenticated upload route. A failure never switches to a
full upload. Configure and Review treat the selection as a new source starting
at zero; their timestamps are relative to that selection.

The trim controls use timestamps the user already knows. Discovering moments
from the *entire* local original before trimming requires a separate
audio-only intake flow and is not part of this prototype. This does not
extract footage or captions from YouTube, add a provider, bypass quotas, or
change export defaults. The separate trusted-publisher workflow is unchanged.
Depending on source codec and cut boundaries, the browser may need to decode
and encode; exact support varies across browsers. Mobile and native 4K intake
have not been verified by this prototype's browser test.

## Verification

Install locked dependencies, then run:

```sh
pnpm lint
pnpm typecheck
pnpm build
pnpm exec vitest run test/unit/local-video-window.test.ts
CHROME_PATH=/path/to/chromium node --import tsx test/e2e/browser-selected-window.ts
```

The browser proof generates a 128-second 1080p H.264/AAC original. It selects
88–120 seconds, checks that invalid timestamps do not upload, measures the
exact body size received, confirms the opening image is from the selected
interval, and verifies full decode of the native worker's 30-second MP4.
Set `TEST_DATABASE_URL` to an isolated local Postgres database to additionally
verify the Configure UI and actual authenticated upload; the auth identity in
this local test comes from the repo's GoTrue test stub. No live YouTube,
Supabase, billing, or production services are contacted.
