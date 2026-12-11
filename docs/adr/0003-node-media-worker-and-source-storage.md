# 0003: Node media worker and private source storage

## Status

Accepted for local development and the real-media release gate. This change does not deploy a media worker or change production Cloudflare configuration.

## Decision

Keep Hono, Postgres and the existing Actor/Workspace authorization as the control
plane. Existing analysis and render job IDs, state transitions and polling
endpoints remain canonical. A job selects its source through the API's trusted
database lookup, not through a caller-supplied URL, disk path, or process
argument. Source references are opaque private media keys. Source ingest probes
actual media and records duration; the queue still owns minutes, retries,
failures and refunds. Clip approval and retention remain application concerns.

Run FFmpeg, ffprobe and optional yt-dlp in the Node media package. The local
Node entry point can dispatch processing through the existing adapter ports
and run media work alongside the Hono process with a separate, private media
directory. Run the queue through the current app lifecycle; clients keep polling
the same Hono job and clip routes. Never import Node process/filesystem code from
the Cloudflare Worker entry point. Without a configured real-media adapter the
existing stub flow is still used; it is not evidence of actual clipping.

For a hosted Cloudflare release, deploy the Node media runtime separately and
configure explicit BFF-to-worker authentication. Dispatch only trusted
source/job references to a fixed private service origin; use job ID plus
operation as the idempotency key, and bounded retries and reconciliation after
lost responses. The BFF keeps canonical job records and translates worker
results into the existing ports; browser clients do not call the worker.
Large media uses private S3/R2-compatible keys rather than passing blobs
through Cloudflare request bodies, Hyperdrive, or polling responses. Credentials,
the hosted worker, Network/IAM policy and production rollout are follow-up work.

## Storage boundary

The source MediaStorage port writes, resolves and deletes opaque source
objects. The filesystem implementation is for a single local Node runtime with
a private persistent directory. Use generated keys, never incoming names as
paths. Constrain upload size, probe with bounded subprocess calls, clean up
failed ingest, and keep media lookup behind Account/Workspace checks. Explicit
deletion and expiry must prevent further use; a hosted object store also needs
a durable cleanup/reconciliation strategy for crashes between Postgres and
object mutation. Clip output stays behind the existing clip media port.

Inspect public YouTube URLs without downloading. Video acquisition is optional,
off by default, and intended only for footage the uploader is authorized to use.
Unavailable links must fall back to manual upload. No private videos, cookies,
access-control bypass, or paid API calls are part of verification.

## Alternatives not chosen

Bundling FFmpeg/yt-dlp into the Worker is incompatible with the native process
model. Replacing the app queue with the prototype's job store duplicates
persistence, tenant checks, and product state. The prototype remains a
testable media engine; the app owns the jobs.
