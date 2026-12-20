# PRD: Podcast and livestream clipping studio

**Status:** Ready for implementation planning  
**Base:** `main` at repository tree `7d6fc63036e4e7b3ea9dc3b8f53b734294220ac8` (2026-12-20)  
**Audience:** Podcast hosts, interview producers, livestream creators, and teams clipping their own recordings.  
**Source of visual direction:** The three screenshots supplied with this request. They are design references, not repository or workflow instructions.

## 1. Product decision

Virality should turn a creator's long-form podcast episode or stream recording into a batch of short, captioned vertical videos. The creator supplies a recording, frames the speaker areas once, chooses a caption treatment and the number of clips, reviews ranked moments, then exports selected shorts. “Long video” describes the **input recording**; the product produces **short clips**, never a long-form output.

The central new interaction is a **single pre-generation setup** inside the existing project UI: the creator captures the source frame, chooses the output format, and sets captions together. There is no separate “select captions, then generate clips” section or second configuration handoff. One- or two-camera framing, face following, optional seam banner, caption on/off, caption style, and the portrait preview are visible in the same setup. The saved choices apply to every candidate clip from that project; clip count and generation follow immediately from this setup.

The reference workflow is: **Add an authorized podcast or stream recording → Set frame, format, and captions together → Choose how many shorts and generate → Review and export.** Keep Virality's existing UI shell, components, layout language, and brand styling. The screenshots define behavior and information grouping, not a replacement visual design. Actual UI copy must reflect deployment capabilities.

## 2. Why change

The current product has source intake, transcript-based candidate scoring, clip review, caption rendering, and vertical MP4 export. Its project configuration exposes a horizontal crop and a “split screen” option that selects a background video preset. That option does not define two regions of the creator's source, and the renderer has no reusable one/two-camera layout. The homepage still leads with generic long-video language and a surfer demo. Podcast and stream creators need a faster, repeatable way to turn a single recording into many speaker-aware shorts.

## 3. Goals and measurable outcomes

- A creator can upload an eligible recording or use an authorized source URL, set frame, format, and captions in one project setup, preview the result, and generate a ranked batch without repeating those choices for each clip.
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

### 5.2 Set up frame, format, and captions together

This is one cohesive setup surface in the existing Configure/project flow. Remove the present separate caption-selection section and its “then generate clips” handoff. Reuse existing Virality cards, controls, spacing, typography, colors, and responsive behavior; do not rebuild the project UI to look like the screenshot.

**Frame**

- Default to **One cam**. Show the source frame with a draggable, resizable **Cam 1** rectangle. In **Two cams**, show **Cam 1** and **Cam 2** together on the same source frame. Keep each box's output shape while resizing, constrain it to source bounds, and provide keyboard and numeric alternatives.
- Show selectable source-frame thumbnails or equivalent seek points plus a scrubber so creators can inspect the framing at several times. The portrait output preview changes while a box is moved, resized, or the source is seeked.
- Persist the selected geometry once per project. It applies to all generated shorts. A per-clip override remains available during review.

**Format**

- Put **One cam / Two cams** in this same setup. One cam fills the portrait canvas. For the reference two-cam composition, **Cam 2 is on top and Cam 1 is below**. Display that order plainly in the control and preview; preserve it in export.
- Include a **Banner** toggle for a short headline card on the seam between stacked cameras. Off by default. Use the candidate headline as the initial text, allow per-clip edits in review, and constrain text to two lines with truncation in preview and export. Hide or disable it with a reason in one-cam mode.
- Include **Follow the faces** alongside the frame controls. When on, a chosen face can be tracked through camera/source cuts. Non-face content such as gameplay remains anchored to its drawn box. Never swap the identity or the top/bottom camera order. If confidence drops, hold the last safe crop or the saved rectangle, mark the interval for review, and let the creator disable tracking or override that clip.
- Keep the existing background-video “split screen” preset concept separate in name and data model. It is not the two-camera format shown here.

**Captions**

- Place a **Captions** on/off toggle and style choices beside the format controls, within this same setup. Show captions in the same live portrait preview. When off, export contains no burned-in captions, though transcription may still be used to find moments.
- Start with the existing caption renderer's supported styles and languages. The screenshot's ten style tiles and English/Hindi/Hinglish examples are visual references; add styles or Hinglish only when the renderer and transcription path actually support and test them.
- Caption position respects face crops, the optional banner, and mobile safe areas. The creator can correct transcript text during review and re-render.

**Generate from the captured setup**

- Below or immediately after the unified setup, let the creator request an integer number of shorts within the plan cap and start generation. The choices above must already be saved or atomically submitted with the generation request; do not ask the creator to select captions again.
- Explain that the requested count is a maximum: only distinct moments above the quality threshold are returned. Keep ranking reasons and scores understandable; do not imply a score is a measured probability of virality.
- Continue to support source timeframe selection and clip duration rules. Show the selected range and estimated processing minutes before queueing. A full source can be analyzed only when the ingest path, plan balance, and worker capacity permit it.

### 5.3 Review and export

- Show candidates ranked by score, start/end time, duration, transcript excerpt, and one-line selection reason. Playback uses the saved framing and captions, not a generic thumbnail.
- Allow selection, trim, caption text corrections, per-clip framing override, and final export. Clearly distinguish “preview” from a rendered MP4. Changes to a framing template after clips exist require a visible re-render action and status.
- Preserve current trial watermark/resolution rules, paid export rules, retention, and source permission checks. Failed renders expose a retry or actionable error. A batch may partially succeed without losing ready clips.

## 6. Functional requirements and acceptance criteria

| ID | Requirement | Acceptance check |
| --- | --- | --- |
| FR-01 | Capability-aware intake for recorded podcast/stream video | Disabled generation, unsupported URL, oversized file, and unauthorized source each show the correct path before queueing. |
| FR-02 | Persist one- or two-camera framing per project | Save, reload, and use the same normalized geometry for every new clip in a project. Invalid/out-of-bounds geometry is rejected server-side. |
| FR-03 | Unified setup and source-frame preview | Frame, format, face following, banner, captions, and caption style are set on one project surface; drag, resize, toggle, and seek update a portrait preview. No second caption-selection step appears before generation. Rendered MP4 matches camera order, crop, and caption/banner placement within a defined pixel tolerance. |
| FR-04 | Subject tracking with safe fallback | Cam 2 remains above Cam 1. Across a cut or missing face, neither swaps to an unrelated person; the affected interval is reviewable. Tracking can be disabled or overridden. |
| FR-05 | Captions and seam banner | Caption on/off, supported style, and optional two-cam banner appear in the unified preview and export. Transcript timing aligns with speech; edited cues survive save and re-render. |
| FR-06 | Batch request and ranking | Request is capped by plan and returns at most the requested count, with distinct source windows and a documented threshold. Fewer results are explained. |
| FR-07 | Reliable short export | One- and two-camera 9:16 MP4s have synchronized audio and burned-in captions; render failures never expose a “ready” clip. |
| FR-08 | Creator-focused copy within current UI | Landing, dashboard, configure, help, and empty states describe podcast/stream recordings as input and short clips as output. Existing project visual design remains intact. |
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

The project config stores the template plus captionEnabled, captionStyle (using the existing style IDs), and bannerEnabled; the latter is valid only for the stacked layout. A clip may store an optional framing override, bannerText, and warnings. The render input receives a validated, immutable snapshot of effective framing, caption state/style, and banner text so a queued render is deterministic even if the project setup changes later. A framing edit increments a revision and invalidates affected previews/renders; a ready export remains available until a new render completes. Geometry, tracking results, and source access are server-authorized and workspace-scoped. Migration defaults old projects to a single centered crop matching current behavior.

## 8. Workstreams for Antigravity swarms

Start from the same `main` commit. Each swarm owns the listed surface, publishes an interface note in its PR, and avoids editing another swarm's owned files. Contract work lands first; independent UI/copy/media work can then proceed in parallel. Integrate behind a capability flag until the end-to-end path is proven.

| Swarm | Owns | Deliverable and proof | Dependencies |
| --- | --- | --- | --- |
| A — Shared contract and persistence | `src/shared/types.ts`, config DTOs, schema/migration, project routes/services | Versioned framing types, validation, workspace-scoped storage, migration/defaults, API round trip tests | None; publish contract first |
| B — Unified setup UI | Focused framing controls and Configure integration using existing components and styles | One project surface for frame, format, captions, banner, and face following; save/reload, seek, keyboard operation, and live preview tests; no visual redesign | A contract; may mock API until A lands |
| C — Tracking and media render | Analysis/tracking adapter, `src/server/adapters/ports.ts`, `node-clip-render.ts` | Stable subject crop, warning intervals, Cam 2 top/Cam 1 bottom MP4, optional seam banner, caption on/off, audio sync, native fixture tests | A contract; coordinate render input with D |
| D — Batch generation and review | Analysis/job service, scoring/batch rules, review/editor components | Requested count, distinct ranked moments, fewer-results explanation, per-clip override, rerender state tests | A; C's render input |
| E — Creator positioning and capabilities | Landing/dashboard/configure/help copy, public config/availability surfaces, analytics | Accurate podcast/stream messaging, availability and quota disclosures, funnel events, responsive/a11y checks; preserve current UI styling | A's event names; can draft independently |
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

A creator on a deployment with real native media support can upload an authorized podcast or stream recording, set frame, one- or two-camera format, face following, banner, and captions together in the existing project UI, preview them, request a batch without another caption-selection step, review ranked moments, edit captions or one clip's framing, and download a correctly framed short. The same project can be reopened with its template intact. Unsupported environments state their limits before processing. Existing trial, billing, source authorization, retention, and old-project flows pass regression checks.
