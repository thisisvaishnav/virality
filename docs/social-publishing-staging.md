# Social publishing staging release gate

This is a checklist, not a claim that provider publishing is configured. Keep
the production social capability disabled. The existing integration and browser
tests use fixture accounts and do not publish anything to YouTube or Instagram.

## Application work before provider testing

1. Separate provider capabilities so turning on a verified YouTube adapter does
   not advertise Instagram. Replace the current fixture connection form with a
   server-owned OAuth authorization flow. Require a short-lived, single-use
   state value bound to the authenticated actor, workspace and provider. Confirm
   the returned channel/account ID with the provider instead of trusting labels
   supplied by the browser. Store revocable, encrypted grants with owner/workspace
   scoping; keep tokens out of client DTOs and logs.
2. Resolve the exact rendered clip from private storage server-side. Validate
   clip ownership/expiry and connection status up to the point of dispatch.
   Use a short-lived, narrowly scoped signed URL only where the provider must
   fetch a single asset; do not open the storage bucket.
3. Write a durable, per-destination publish job before performing provider I/O.
   Store the upload session/container and provider post ID; reconcile an ambiguous
   timeout rather than posting again. Dispatch due schedules using a restart-safe
   worker. Do not mark a clip Published or a job complete unless the provider
   confirms it. A failure on one destination must not hide a success on another.
4. Enforce a provider account allowlist and test-only privacy controls in
   staging, not in the UI alone. Keep public publication out of staging.

## Provider setup and safe evidence

- **YouTube:** A separate Google Cloud OAuth web client with YouTube Data API v3,
  its exact staging redirect URI, the authorized test user, and a dedicated
  channel. Use the minimum upload scope. For a separately authorized test
  upload, force `status.privacyStatus: private`; verify the returned video ID,
  privacy, media processing and the intended destination. Do not rely on the
  platform to make omitted privacy private.
  [OAuth setup](https://developers.google.com/identity/protocols/oauth2/web-server)
  · [Private upload and processing](https://developers.google.com/youtube/data/reference/rest/v3/videos)
- **Instagram:** A Meta app configured for Instagram Login, an authorized
  professional test account, the exact app callback, and
  `instagram_business_basic` plus `instagram_business_content_publish`.
  With a controlled fixture, a Reels container reaching `FINISHED` confirms
  only ingestion. Do not call `media_publish` during a no-post test. This means
  Instagram publishing remains unverified unless a controlled test post is
  separately approved.
  [Meta content publishing](https://developers.facebook.com/documentation/instagram-platform/content-publishing)

## Verify before enabling a provider

From the Approval Board, connect a controlled destination, render the sample,
and check that the requested media goes only to that destination. Verify cancel,
wrong workspace, revoked token, duplicate request, ambiguous provider timeout,
second-destination failure and scheduled-job recovery after a worker restart.
Confirm the board and calendar reflect provider outcomes, not local guesses.
Close the release gate only for an individually verified provider.
