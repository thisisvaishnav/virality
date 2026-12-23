# Self-hosted YouTube reliability implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Restore and verify self-hosted YouTube imports without paid APIs.

**Architecture:** Preserve the native section-only pipeline. Correct failure propagation and coalesce discovery requests; retain all authorization, transfer, storage and 4K-detail boundaries.

**Tech Stack:** TypeScript, yt-dlp, Whisper, FFmpeg, Postgres, Vitest, Playwright.

**Spec:** [Approved design](../specs/2026-12-22-self-hosted-youtube-reliability-design.md).

## Global constraints

- Work on main as explicitly requested; fetch remote main before publishing.
- Never print session contents, tokens, signed media URLs or raw provider stderr.
- Retain source ownership, permission, expiry, bounded acquisition and scratch cleanup.
- Never claim either supplied URL or genuine 4K works from a fixture test.
- A valid server session remains a prerequisite if YouTube challenges public access.

## Review focus

- Catalog permission denial must still occur before contacting its metadata provider.
- Session failures must not appear as per-video approval denial.
- Concurrent metadata callers must share one external discovery without sharing files across accounts.
- A replaced session file must permit recovery after a cached access failure.
- Source/crop resolution and authorization must remain checked for 4K and after acquisition.

### Task 1: Preserve actual discovery errors

**Files:** `src/server/adapters/node-youtube-sections.ts`, `src/server/adapters/media-provider-failure.ts`, `src/server/services/source.ts`, `test/unit/node-youtube-sections.test.ts`, `test/integration/youtube-provider-errors.test.ts`.

**Interfaces:** Consume `classifyDiscoveryFailure`, `YouTubeMetadataResult` and staged source permissions; preserve their existing signatures.

- [x] Add regressions for rejected sessions, rate limiting, network errors, and public-section error propagation; retain catalog denial and successful-source permission checks.
- [x] Run focused Vitest tests and observe failures against unchanged production code.
- [x] Bound stderr capture and classify it into existing safe error codes. Inspect public-section metadata before its cached permission confirmation; preserve catalog order.
- [x] Run focused tests and the complete suite; expect no failures.

### Task 2: Bound repeated discovery work

**Files:** `src/server/adapters/node-youtube-sections.ts`, `test/unit/node-youtube-sections.test.ts`, `docs/deployment.md`.

**Interfaces:** Keep `inspectUrl`, `isVideoPermitted`, `supports4k` and `fetchSection` signatures unchanged.

- [x] Add failing regressions for concurrent same-video inspection, 30-second access-failure cooldown, recovery after session replacement, and fresh privacy checks before/after acquisition.
- [x] Coalesce ordinary metadata inspection and cache only safe access-failure state, keyed to session file identity. Preserve uncached acquisition authorization checks and private session disposal.
- [x] Run focused tests; document recovery and limits without promising permanent cookies or 100-user throughput.

### Task 3: Verify and release

- [x] Run `pnpm check`, real-media reference/section/4K tests and relevant browser suites with working FFmpeg.
- [x] Run five independent read-only security reviews and resolve blocking findings.
- [x] Renew the operator session securely and activate the reviewed native candidate without changing sandbox/origin protections.
- [x] Verify live imports, four reference frames and local transcription for both supplied URLs. Verify complete application rendering/download for the second source, and a separately labeled native range-render control for the montage source. Record its zero-AI-moment limitation explicitly.
- [x] Verify exact source-resolution rejection for both non-4K sources and acquire/render/decode a genuine 4K section from a capable public control source.
- [x] Audit owned test-identity deletion and remove temporary credential copies, server proof files and test scripts.
- [x] Run `graphify update .`, fetch latest main, rerun required checks, and prepare the verified import-reliability release with the remaining automatic-montage limitation documented. Push directly to main as authorized.
