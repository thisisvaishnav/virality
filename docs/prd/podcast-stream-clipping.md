# PRD: Podcast and livestream clipping studio

**Status:** Ready for implementation planning  
**Base:** `main` at repository tree `7d6fc63036e4e7b3ea9dc3b8f53b734294220ac8` (2026-12-20)  
**Audience:** Podcast hosts, interview producers, livestream creators, and teams clipping their own recordings.  
**Source of visual direction:** The two screenshots supplied with this request. They are design references, not repository or workflow instructions.

## 1. Product decision

Virality should turn a creator's long-form podcast episode or stream recording into a batch of short, captioned vertical videos. The creator supplies a recording, frames the speaker areas once, chooses a caption treatment and the number of clips, reviews ranked moments, then exports selected shorts. “Long video” describes the **input recording**; the product produces **short clips**, never a long-form output.

The central new interaction is **Frame it once**: on a source preview, the creator chooses one or two rectangular camera regions. The saved regions and layout apply to every candidate clip from that project. In two-camera mode the output stacks the two regions vertically in a 9:16 frame. A preview updates as the creator drags or resizes either region. The selected speaker stays in frame across source edits when tracking is reliable; uncertain tracking is surfaced for review rather than silently choosing a different face.

The reference workflow is: **Paste a link or upload an authorized recording → Frame it once → Pick how many shorts → Review and export.** Captions are configured before generation and can be corrected during review. The screenshots' wording and dark visual style are guidance; actual UI copy must reflect deployment capabilities.

## 2. Why change

The current product has source intake, transcript-based candidate scoring, clip review, caption rendering, and vertical MP4 export. Its project configuration exposes a horizontal crop and a “split screen” option that selects a background video preset. That option does not define two regions of the creator's source, and the renderer has no reusable one/two-camera layout. The homepage still leads with generic long-video language and a surfer demo. Podcast and stream creators need a faster, repeatable way to turn a single recording into many speaker-aware shorts.

## 3. Goals and measurable outcomes

- A creator can upload an eligible recording or use an authorized source URL, set one or two speaker regions once, preview the result, and generate a ranked batch without setting framing on each clip.
- A two-person conversation renders as two stacked source regions; a solo host renders as one region. Captions are burned into exports and can be edited before final render.
- The workflow makes the scope of a run clear: selected source range, estimated processing minutes, requested clip count, actual eligible moments, export quality, and availability.
- First valid portrait preview should match the saved layout. The rendered MP4 should match the preview's region ordering and caption placement.
- Instrument the funnel from source loaded → framing saved → analysis started → candidates shown → first clip exported. Set launch targets after a baseline is measured; do not invent a conversion target from existing data.

## 4. Users and jobs

1. **Podcast host:** “I recorded a two-person episode. I want both faces visible in each short, with readable subtitles, without editing every clip.”
2. **Stream creator:** “I want to turn a long archive into several shareable moments and keep my face or game feed in the chosen layout.”
3. **Producer/team member:** “I need a repeatable frame and caption look across a creator's batch, then a quick review before export.”

The first release targets a **recorded video** with at least one visible subject. Audio-only podcasts, live ingest while a stream is in progress, arbitrary third-party YouTube downloads, multicam file synchronization, auto publishing, and guaranteed viral-performance prediction are outside this release.

## 5. End-to-end experience

### 5.1 Add a source

- The intake label and help text say **podcast episode or stream recording**. Show file upload and only the URL sources supported by the active deployment.
- For a URL, inspect metadata first and show title, thumbnail, duration, permission status, and whether actual media access is available. A public URL alone is not proof that export can work.
- For upload, accept supported video formats and show real size and duration limits from the server. Do not claim “hours long is fine” when the active path cannot ingest it. Preserve existing permission, trial, retention, quota, and source authorization rules.
- After source validation, create or resume the project and show a seekable source preview. When the media engine is unavailable, explain it before a creator invests in framing.

### 5.2 Frame it once

- Default to **One camera**, with an explicit **Two cameras** toggle.
- Overlay normalized, movable and resizable **Cam 1** and, when enabled, **Cam 2** rectangles on the source. Labels, handles, keyboard controls, focus states, and numeric alternatives make the interaction accessible.
- Each rectangle is constrained to source bounds and the aspect needed for its output slot. Two-camera output is a vertically stacked 9:16 composition, with a documented seam/safe margin; source regions may overlap if intentional.
- Show a live portrait preview using the actual source frame at the current seek time. Scrubbing to at least three timestamps helps detect scene changes. Save a project-level framing template before analysis; loading the project restores it. A creator can change it and re-render the batch after review.
- If faces move or the source cuts, tracking may reposition the crop **inside its chosen speaker region/identity**. It must not swap Cam 1 and Cam 2 or jump to a bystander. If no reliable face is found, hold the last safe crop or use the saved rectangle, mark that interval “needs framing review,” and allow a per-clip override.
- The existing background-video “split screen” preset must be renamed or separated in the UI and data model so it cannot be confused with two-camera source framing.

### 5.3 Configure captions and batch

- Offer automatic transcription and the existing supported languages. UI examples may show English, Hindi, and Hinglish only where transcription, timing, and rendering are actually supported; Hinglish requires an explicit language/quality decision before it is promised.
- Show caption style samples and a live caption preview inside the chosen layout, honoring safe areas so text does not cover faces or sit behind platform controls.
- Let the creator request an integer number of shorts within the plan cap (for example 5 or 10 when the plan permits). Explain that the request is a maximum: only distinct moments above the quality threshold are returned. Keep ranking reasons and scores understandable; do not imply score 98 is a measured probability of virality.
- Continue to support source timeframe selection and clip duration rules. A full source can be analyzed only when the ingest path, plan balance, and worker capacity permit it. Show an estimate before queueing.

### 5.4 Review and export

- Show candidates ranked by score, start/end time, duration, transcript excerpt, and one-line selection reason. Playback uses the saved framing and captions, not a generic thumbnail.
- Allow selection, trim, caption text corrections, per-clip framing override, and final export. Clearly distinguish “preview” from a rendered MP4. Changes to a framing template after clips exist require a visible re-render action and status.
- Preserve current trial watermark/resolution rules, paid export rules, retention, and source permission checks. Failed renders expose a retry or actionable error. A batch may partially succeed without losing ready clips.

## 6. Functional requirements and acceptance criteria

| ID | Requirement | Acceptance check |
| --- | --- | --- |
| FR-01 | Capability-aware intake for recorded podcast/stream video | Disabled generation, unsupported URL, oversized file, and unauthorized source each show the correct path before queueing. |
| FR-02 | Persist one- or two-camera framing per project | Save, reload, and use the same normalized geometry for every new clip in a project. Invalid/out-of-bounds geometry is rejected server-side. |
| FR-03 | Accurate source-frame preview | Drag, resize, toggle, and seek update a portrait preview; the first rendered MP4 matches its camera order, crop, and aspect within a defined pixel tolerance. |
| FR-04 | Subject tracking with safe fallback | Across a cut or missing face, no camera swaps to an unrelated person; the affected interval is reviewable. Tracking can be disabled or overridden. |
| FR-05 | Caption setup and edit | Transcript timing aligns with speech; supported language and style are shown truthfully; edited cues survive save and re-render. |
| FR-06 | Batch request and ranking | Request is capped by plan and returns at most the requested count, with distinct source windows and a documented threshold. Fewer results are explained. |
| FR-07 | Reliable short export | One- and two-camera 9:16 MP4s have synchronized audio and burned-in captions; render failures never expose a “ready” clip. |
| FR-08 | Creator-focused copy | Landing, dashboard, configure, help, and empty states describe podcast/stream recordings as input and short clips as output. |
| FR-09 | Observable funnel | Events record source kind, layout mode, requested/returned counts, and outcome without raw transcript text or media URLs. |

## 7. Data and API contract for parallel implementation

Use **source-relative seconds** for transcript cues, clip boundaries, and tracking intervals. Use **normalized coordinates (0–1)** for source rectangles so framing survives source resolution changes. Version the framing schema; never reinterpret old crop offsets as two-camera rectangles.

Proposed additive contract, to be finalized by the shared-contract workstream before dependent code lands:

```ts
type CameraRegion = {
  id: "cam1" | "cam2";
  x: number; y: number; width: number; height: number;
};
type FramingTemplateV1 = {
  version: 1;
  layout: "single" | "stacked";
  regions: CameraRegion[]; // one for single, exactly two for stacked
  tracking: "off" | "face";
};
type FramingWarning = {
  startSec: number; endSec: number;
  cameraId: "cam1" | "cam2";
  reason: "face_lost" | "identity_uncertain" | "scene_cut";
};
```

The project config stores the template. A clip may store an optional override and warnings. The render input receives a validated, immutable effective framing snapshot so a queued render is deterministic even if the project template changes later. A framing edit increments a revision and invalidates affected previews/renders; a ready export remains available until a new render completes. Geometry, tracking results, and source access are server-authorized and workspace-scoped. Migration defaults old projects to a single centered crop matching current behavior.

## 8. Workstreams for Antigravity swarms

Start from the same `main` commit. Each swarm owns the listed surface, publishes an interface note in its PR, and avoids editing another swarm's owned files. Contract work lands first; independent UI/copy/media work can then proceed in parallel. Integrate behind a capability flag until the end-to-end path is proven.

| Swarm | Owns | Deliverable and proof | Dependencies |
| --- | --- | --- | --- |
| A — Shared contract and persistence | `src/shared/types.ts`, config DTOs, schema/migration, project routes/services | Versioned framing types, validation, workspace-scoped storage, migration/defaults, API round trip tests | None; publish contract first |
| B — Framing studio UI | New focused framing components, Configure integration, styles, accessible drag/resize and preview | One/two camera editor with save/reload, seek, keyboard operation, and visual preview tests | A contract; may mock API until A lands |
| C — Tracking and media render | Analysis/tracking adapter, `src/server/adapters/ports.ts`, `node-clip-render.ts` | Stable subject crop, warning intervals, one/two layout MP4, audio/caption sync, native fixture tests | A contract; coordinate render input with D |
| D — Batch generation and review | Analysis/job service, scoring/batch rules, review/editor components | Requested count, distinct ranked moments, fewer-results explanation, per-clip override, rerender state tests | A; C's render input |
| E — Creator positioning and capabilities | Landing/dashboard/configure/help copy, public config/availability surfaces, analytics | Accurate podcast/stream messaging, availability and quota disclosures, funnel events, responsive/a11y checks | A's event names; can draft independently |
| F — Integration and release | End-to-end tests, docs/deployment, feature flag, compatibility | Authorized upload → frame → generate → review → export smoke test on native media; trial and old-project regression | A–E |

**Coordination rules:** A owns type names and migration. C owns render geometry and tracking semantics. B owns editor interactions. D owns batch semantics and review. E owns marketing copy. If another swarm needs an owned file, send an interface request rather than making a competing edit. Each swarm includes tests for observable behavior, then F runs the full repository checks and a native-media smoke test. Use existing `pnpm check` and relevant Playwright suites; a passing stub-only test is insufficient to claim media works.

## 9. Release gates and risks

- **Capability gate:** The current Cloudflare Worker explicitly disables generation. Do not launch a “paste a link and get shorts” promise there until an authorized hosted/native provider passes an authenticated upload-to-download test.
- **Large recordings:** The ordinary multipart limit is 50 MiB; original-upload and hosted limits differ. Define and load-test a viable full-recording ingest path before “hours long” copy ships. Resume/retry, storage, retention, and processing costs need explicit bounds.
- **Visual fidelity:** Test actual scene cuts, two speakers crossing, low light, screen share plus webcam, and portrait source video. Tracking may fall back; the UI must show that honestly.
- **Language accuracy:** Keep current supported-language list as the source of truth. Do not market Hinglish until transcription and caption timing pass representative fixtures.
- **Security and privacy:** Keep source URLs/media private to the workspace, require authorization on preview/render, validate geometry and media bounds server-side, and avoid logging transcripts or rendered media paths.
- **Compatibility:** Existing projects and exports remain readable. Current background-video split-screen controls must retain an unambiguous migration path.
- **Rollout:** Ship behind a flag to internal accounts, then a small creator cohort; measure framing completion, render failure, rerender rate, time to first export, and support reports before broad release.

## 10. Definition of done

A creator on a deployment with real native media support can upload an authorized podcast or stream recording, set a one- or two-camera frame once, preview it, request a batch, review ranked moments, edit captions or one clip's framing, and download a correctly framed captioned short. The same project can be reopened with its template intact. Unsupported environments state their limits before processing. Existing trial, billing, source authorization, retention, and old-project flows pass regression checks.
