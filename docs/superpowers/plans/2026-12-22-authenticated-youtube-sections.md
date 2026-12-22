# Authenticated YouTube sections implementation plan

> Execute with superpowers:executing-plans, test-first. User authorized the existing droplet, free open-source acquisition, supplied YouTube session, section-only storage,1080pdefault and genuine4Konlywhenavailable. Production rollout on main is authorized.

**Goal:** Paste a YouTube URL, analyze compact audio, acquire only selected video intervals, render and download without retaining a full source video or using a paid provider.

**Architecture:** An explicit authenticated section provider uses pinned yt-dlp/Deno/FFmpeg, immutable private cookie seed copied per operation, bounded private scratch, public-source validation, ownership checks via existing native source lookup, and source-relative timestamps. Reuse staged transcript accounting/render ports without changing existing authorized-publisher policy. Runtime feature is opt-in; production upload remains available.

**Constraints:** No full-source video acquisition/fallback. Audio-only analysis excerpts max180sec each; video/preview excerpts max60sec. Network operations serialized and deadline/disk/output bounded. No secrets/providerURLs in errors/logs/browser. Private scratch removed on success/failure/cancel. 4Krequiresoriginal>=3840x2160(orportrait), serialrender, source capability checked before offering. Existingplanentitlements retained. No usercookie contents in Git.

- [x] Add RED/GREEN tests for cookie seed isolation, CLI range/quality bounds, metadata public-source validation, output verification, cleanup/cancel, rejected1080as4K.
- [x] Implement native authenticated section adapter: metadata/capabilities, exact section video/audio acquisition and cleanup, existing transcript/segment types.
- [x] Add RED/GREEN integration for metadata-only persisted YouTube sources, owner-scoped referenceframes/transcription/render, nofull-sourcefile, runtimeoptin; retainpublisherguardtests.
- [x] Wire native runtime and owner-scoped4Kcapability/UI using existing featuregates; add operationaldocumentation.
- [x] Run fullchecks/relevantbrowserflow; five securityspecialists review; fixfindings.
- [x] Deploy privatelyfirstwithsuppliedcookie; measure1080/4Ksectionrender/resource/cleanup; then productionbrowserpasteURL->analyze->render->download withtemporaryaccount, ffprobeproof and cleanup. Pushmain onlyafterchecks, neverclaimgeneralreliabilityfromonevideo.

Evidencebeforeimplementation: authenticateddropletmetadataworks;15sec1080section1.66MB,4Ksection23MBwithkeyframepadding. Exactsectiontimingrequiresreencodingrequestedinterval;testbeforedeploy. Cookiesmayexpire;safeoperatorrenewalrequired.
