# Self-hosted YouTube reliability verification

## Acceptance status: blocked

The supplied production URLs are `anDdQrdE7KE` and `4kRLILJEwbw`. Both currently fail
real metadata discovery on the native host. Protected diagnostics identified expired
YouTube cookies and a sign-in/bot-verification requirement. Testing without cookies
also failed for both. The installed yt-dlp `2026.12.12` matches the latest stable
release checked during this task. No paid APIs, replacement accounts or credentials
were acquired.

The candidate is prepared separately at
`/var/lib/virality-native/releases/youtube-reliability-30b605b-candidate`.
It has not replaced the production service. Direct candidate discovery correctly
returns `provider_access_rejected`; the second supplied URL observes the 30-second
session-failure cooldown instead of launching another failed acquisition. A renewed
private operator session is required before real import, reference-frame, Whisper,
clip-render and authenticated-download acceptance can be completed for these URLs.
Their source resolutions and 4K eligibility have not been verified.

## Implemented and locally verified

- Provider subprocess diagnostics are bounded to a 16 KiB in-memory tail and mapped
  to safe error categories. Cookies, signed URLs and raw diagnostics are not returned.
- Public-section provider failures retain their actual categories instead of being
  presented as missing source approval. Catalog permissions still run before discovery.
- Concurrent ordinary inspections of the same video share one operation. Explicit
  session-wide rejection triggers a 30-second pause that a changed session file bypasses.
  Country restrictions and generic HTTP 403 responses do not block unrelated sources.
- Fresh checks still run before/after acquisition and invalidate stale successful
  metadata after failure.

Regressions were observed failing before each implementation. Five independent
security domains were reviewed. The access reviewer identified an overly broad
cooldown; two failing regressions were added and passed after limiting the cooldown
to explicit session-wide responses. No other findings were reported.

`pnpm check`: 446 passed, 62 skipped; lint, dependency audit, typecheck and build passed.
The focused discovery/permission suite passed 32 tests. The Configure, native-framing,
and YouTube-import browser suites passed using controlled providers; these are not live
YouTube acceptance results.

The expanded local real-media run passed 28 tests, including authenticated download
of a decoded 2160x3840 H.264/AAC variant. An outdated fixture that attempted genuine
portrait 4K from a landscape 4K crop was corrected to a portrait 4K original with a
full-source crop; the independent rejection tests for upscaling remain in place.

## Separate production-host encoder control

A transient synthetic control ran as the native service user with CPUQuota=150%,
MemoryMax=1100M and the existing host-wide 4K lock. It generated a 3840x2160 source,
rendered a three-second 3840x2160 H.264/AAC output, verified duration/audio/dimensions,
and decoded it with FFmpeg `-xerror`. It completed successfully in about 11 seconds
and removed its scratch files. This proves the candidate's server encoder path;
it does not prove either supplied YouTube URL can be acquired.

Production activation and the requested working-import push remain pending live
acceptance. No deployment or complete import fix is claimed.
