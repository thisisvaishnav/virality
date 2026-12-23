# Self-hosted YouTube import reliability

The approved goal is to import `anDdQrdE7KE` and `4kRLILJEwbw` on the existing server, run the complete clipping/download flow, verify genuine 4K when the selected source and crop support it, and push verified changes to main. No paid processing or acquisition APIs are permitted.

Keep the existing yt-dlp, local Whisper, FFmpeg and Postgres pipeline. The production provider currently fails both authenticated and unauthenticated metadata acquisition with sign-in/bot-verification errors; the saved authenticated session is rejected as expired. A renewed operator session is an external prerequisite, not something application retries can manufacture.

Correct the distinction between source permission denial and provider access failure. Preserve catalog/publisher permission checks and ownership/retention checks before and after media acquisition. Classify subprocess failures without exposing stderr, cookies or signed URLs. Coalesce concurrent metadata requests for the same source. Briefly suppress repeated access failures, and allow immediate recovery when the configured session file changes.

Alternatives considered: buying an acquisition API violates the requested scope; retrying the same rejected credentials adds traffic without restoring access. Public unauthenticated acquisition was tested on the production host and is also rejected for both supplied links.

Acceptance requires real import, reference frames, transcription, selected-section rendering and authenticated download. Local fixture success must be reported separately. Check decoded input/output dimensions, audio and duration; do not upscale a lower-resolution crop and claim genuine 4K. A missing valid session must be reported as a blocker. Do not push a purported complete fix before live acceptance succeeds.

Live testing after session renewal verified both imports and references. The second
source passed the complete application export/download flow. The first source's
film-montage window returned zero AI candidates; only its separately labeled native
operator-selected range render was verified. Ship the independently verified import
repair with that limitation explicit. Manual-export UI and automatic montage
selection remain separate product work; neither is claimed as implemented here.
