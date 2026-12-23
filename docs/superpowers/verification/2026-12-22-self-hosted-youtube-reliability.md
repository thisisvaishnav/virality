# Self-hosted YouTube reliability verification

## Production result and limits

The operator renewed the YouTube session through the existing browser extension.
Only YouTube-domain records were accepted. The local export was restricted to 0600,
transferred over SSH using private staging, and atomically installed as the native
service user's 0600 cookie file under its 0700 directory. Cookie contents were never
printed. Temporary copies and the expired backup were removed; the operator's
original export remains protected 0600. Browser sessions can still expire or be revoked.

Production now runs the reviewed native release `7c8d3ae`. Its versioned directory
and systemd override preserve existing origin authentication, database schema,
CPU/memory limits and sandboxing. No active jobs/renders were interrupted, and the
service remained healthy with zero unexpected restarts. No paid media APIs were used.

| Source | Live result |
| --- | --- |
| `anDdQrdE7KE` | Import and four real 640x480 JPEG references passed. Local Whisper analysis of 30–150 seconds completed but returned no eligible/reviewable moments. A separate operator-selected 30–50 second range was acquired and rendered to a decoded 1080x1920 H.264/AAC file, 20.010 seconds and 10,244,627 bytes. This is native pipeline evidence, not an AI-discovered clip or a new manual-export UI. |
| `4kRLILJEwbw` | Complete production API flow passed: import, four real 640x358 references, analysis of 120–240 seconds, 23 transcript cues, one moment 129.58–153.5 seconds, stacked-camera rendering, authenticated HTTP 200 download and decode. Output 1080x1920 H.264/AAC, 23.935167 seconds and 3,390,804 bytes. |

Neither supplied link exposes an eligible 4K track to this worker. Independent live
provider tests for both asserted the exact rejection `4K requires an original 4K
source.` The second source's requested 4K variant failed, its download returned
409 `CLIP_NOT_READY`, and its existing 1080p download remained byte-identical.
The renderer's generic failure alone is not treated as proof of the 4K source guard.

The montage's zero-AI-moment result is a remaining product limitation. Automatic
montage clipping or a manual range-export interface has not been added. Both temporary
acceptance Auth identities were deleted in `finally`; database audits found zero
remaining accounts/projects/sources for those identities. Idle job/render counts and
YouTube-section scratch counts were zero after testing. No 100-user throughput
certification is claimed.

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
Local runs use `/opt/homebrew/opt/ffmpeg-full/bin` first in PATH; the default
Homebrew FFmpeg is broken by a missing libx265 dependency.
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

## Real YouTube 4K acquisition and rendering

The renewed session also acquired the real public 4K source `aqz-KE-bpKQ`, selected
120–125 seconds only. The delivered section was 5.021 seconds. The native renderer
produced a decoded 3840x2160 H.264/AAC file, 5.013 seconds and 12,283,436 bytes, without
upscaling the source crop. It was transferred over SSH and verified again locally.
The source section, server proof file and temporary test scripts were removed.

This separate control used CPUQuota=50% and MemoryMax=1100M while the application
continued its acceptance workload. Acquisition/render/decode took about 230 seconds;
the transient service reported 581.2MiB peak memory and no swap. It establishes a
five-second real 4K path, not long-video or concurrent 4K capacity. No Whisper moment
selection or authenticated application download is claimed for this control source.
