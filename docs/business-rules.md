# Virality business rules

This reference describes the behavior implemented in this checkout. A plan entitlement is not proof that the deployment has a working provider. Each section links to the code that owns the rule. Use that code for values and edge cases.

## Deployment availability

- `GET /api/public/config` supplies `mediaGenerationAvailable` and `providerAvailability`. The [production Worker](../src/server/worker.ts) disables media generation. [Hono](../src/server/app.ts) returns `503 MEDIA_UNAVAILABLE` for guarded writes before it parses uploads, creates projects, or reserves minutes.
- The homepage can accept a YouTube URL or a file selection even when processing is unavailable. [The form](../src/client/components/YouTubeLinkForm.tsx) sends guests through sign-in and signed-in users to Configure. It does not upload media or queue jobs on the homepage.
- A pending YouTube URL can survive the sign-in handoff. A selected upload stays in browser memory until Configure takes it. If sign-in reloads the page or opens another tab, the user may need to select the file again. [Pending source storage](../src/client/lib/pending-source.ts) and [Configure](../src/client/pages/ConfigurePage.tsx) handle this distinction.
- Native Node deployments with a configured yt-dlp provider import public YouTube media into private storage before creating the project; they reuse local analysis, framing, and export. General imports stay disabled without that provider. The Cloudflare-only Worker remains unavailable for media generation. See [native YouTube setup](deployment.md#public-youtube-url-imports-on-the-native-backend).
- Without non-stub adapters, production checkout and social publishing are unavailable. The development and test fixtures exercise those flows without charging or publishing. See the [port wiring](../src/server/app.ts) and [deployment guide](deployment.md).

## Configure framing and reference frames

- Native Configure requests four private JPEG stills at 12%, 36%, 60%, and 84% of the selected source's playable video timeline. The [reference-frame route](../src/server/routes/sources.ts) rechecks source ownership and retention; linked sources also require the existing publisher permission before and after bounded acquisition. A frame reports its decoded source timestamp, not the rounded billing duration. The browser never fetches the full original for crop previews.
- [The framing editor](../src/client/components/framing/FramingSetupPanel.tsx) maps the crop boxes to the displayed still (including portrait and rotated sources), not the outer stage. Cam 2 is top; Cam 1 is bottom or solo. Fit to slot maintains the slot aspect; Free resize preserves the selected region with black padding where needed. A saved legacy crop without an explicit fit retains its previous rendering behavior.
- Layout, normalized regions, selected source/frame, and fit mode are saved with the project configuration. Seeking alone does not invalidate existing renders. Native Configure requires an actual reference frame before Make shorts; a missing reference disables manual cropping and explains the upload/retry path. Captions are generated automatically after confirmation. This capability does not enable clipping or bypass source permissions on deployments where media generation is disabled.
- On supported native backends, Configure can play a private, watermarked 15-second excerpt from an owned, ready source before analysis. The preview uses the active workspace, checks retention and media permissions, and does not reserve processing minutes. The browser renders the current framing at a 540-pixel short edge; moving the crop controls or capturing a decoded reference frame does not re-encode the excerpt. Captions become available after transcription, and final FFmpeg export quality is unchanged.

- Background split is a separate 9:16 layout. The selected source crop fills the top slot; a selected bundled silent motion loop fills the bottom slot and repeats for the clip duration. The controls select 50:50, 60:40 or 70:30; Two cams and background split cannot be combined. Preset and ratio are saved and included in native render revisions. Background assets are original procedural footage, never remote URLs. See [asset provenance](../src/client/assets/backgrounds/README.md).

## Account and workspace access

- Supabase Auth owns credentials. `POST /api/auth/bootstrap` provisions a verified Account Owner and default Workspace. Protected routes verify a bearer JWT and resolve the Actor against Postgres on each request; an inactive seat cannot proceed with an unexpired token.
- Owners and active Members share the workspace workflow. Billing, account deletion, seat administration, and workspace deletion use owner-only checks. The selected workspace and waiting-game preference belong to the Actor, not every person on the Account.
- The owner uses one slot. Invited and active non-owner seats use the remaining capacity. Downgrading from Agency suspends seats without erasing their identities. Agency can restore them in invitation order within the available capacity.
- The first-party browser prefix is `/dashboard`. The old `/app` prefix remains compatible. API routes still use `/api`.

Read the [auth routes](../src/server/routes/auth.ts), [Actor middleware](../src/server/routes/middleware.ts), [seat service](../src/server/services/pg-seats.ts), [workspace routes](../src/server/routes/workspaces.ts), and [current tenancy ADR](adr/0002-supabase-auth-bff-and-postgres-rls.md).

## Plans, trial, and retention

- [Plan definitions](../src/shared/plans.ts) own prices, monthly allowances, workspace and seat capacity, clip limits, and export options. [Trial status](../src/server/services/trial-status.ts) supplies both the auth session and the trial service. [The trial service](../src/server/services/trial.ts) enforces the guards.
- Free Trial admits one analysis attempt on an eligible Account. It checks normalized email, device hash, and IP hash against consumed trials. The 10-minute cap applies to the selected range, even on a longer source. The trial offers up to three distinct qualifying moments, basic trim and caption text edits, and watermarked 720p exports. It does not offer direct publishing.
- Trial projects have a 24-hour window. The service assigns an expiry on ingest and refreshes it when the analysis attempt is accepted. A processing failure can restore a failed trial attempt. Retained trial projects can become paid when the Account upgrades. See [trial](../src/server/services/trial.ts) and [billing](../src/server/services/billing.ts).
- Paid sources have 30-day retention and paid clips have 90-day retention. An expired source blocks reprocessing but does not immediately expire its ready clips. Expiry is an access rule, not a guarantee that object storage has purged all bytes. See [retention helpers](../src/shared/retention.ts), [source operations](../src/server/services/source.ts), and [clip access](../src/server/services/render.ts). The [clip row mapper](../src/server/db/clip-dto.ts) exposes retention to both rendering and publishing.

## Processing minutes and jobs

- [The ledger](../src/server/services/ledger.ts) estimates minutes from the selected range, rounded up. It subtracts transcript coverage for the same source and language before rounding the uncovered seconds into billed minutes. Fully covered ranges cost zero processing minutes.
- [The analysis queue](../src/server/services/queue.ts) reserves minutes and records the queued job and accepted trial attempt in one transaction. A replay of the same request ID returns the matching account and project job rather than charging again.
- The ledger draws from the plan balance before eligible top-up packs. Analysis failures can refund reservations. The ledger can also reconcile partial render failures against the settled minutes. See [analysis handling](../src/server/services/analysis.ts) and the ledger.
- The [browser suites](../test/e2e/) cover these contracts in `auth-onboarding`, `seat-auth`, `source-configure`, `free-trial`, `billing-minutes`, `retention-deletion`, `moment-review`, and `render-editor`.
