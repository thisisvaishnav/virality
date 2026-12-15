# Publisher clipping canary and rollback

Keep the Cloudflare production Worker and its bindings unchanged. Serve the
built SPA and **all** APIs from one isolated HTTPS canary origin, with the
Node app listening on loopback behind a trusted proxy. Do not split just the
clipping APIs from the app: capability checks, sign-in, source and project
creation, job status, previews and saved downloads all share one environment.
Do not repurpose a publisher hostname that already serves descriptors and
media. The canary is for eligible publisher sources, not arbitrary YouTube URLs.

## Preflight and acceptance

- Record the release SHA and the currently trusted rollback SHA. Use one
  supervised worker with a private persistent media root and a database lease.
  Use isolated PostgreSQL and Supabase Auth; require database TLS
  verification, and allow the exact HTTPS canary auth callback URLs in Supabase.
- In the reverse proxy, preserve Authorization and device/identity headers.
  Disable caching for all of `/api/` and don't publicly serve the worker media
  directory. Keep separate, bounded upload limits if uploads are enabled.
- Check `/api/health` and `/api/public/config`. Confirm publisher ingestion,
  1080p default, and explicit 4K entitlement; leave unsupported providers off.
- With a test account and an eligible publisher URL, run sign-in, discovery,
  on-demand preview, 1080p render and explicit 4K export. Verify MP4 playback,
  download and captions; check another account cannot access the project or
  media. Confirm the proxy returns `Cache-Control: private, no-store` for preview,
  MP4 attachments, inline MP4, and VTT.
- Record measured preview/export traffic and temporary cleanup, plus a
  restart recovery result. Do not call a green health endpoint an end-to-end pass.

## Rollback

Stop or drain the canary worker before replacing it; two release copies must
not share the active database lease. Restore the previous canary artifact,
configuration and proxy upstream as one revision. Run the proxy configuration
check before reload, then repeat health, config and authorized download checks.
Keep the isolated data and saved exports, and avoid reverting database schema
blindly. No production traffic moves during this rollback.
