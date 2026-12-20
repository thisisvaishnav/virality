# PRD: Simple Configure page matching the reference layout

**Status.** Draft for review  
**Route.** `/dashboard/configure` (and legacy `/app/configure` alias)  
**Base.** `main` at `7a68512` (2026-12-20)  
**Visual reference.** `.ao/attachments/attachment-2d12adf26787b3c56c94c28743612970.png`  
**Related PRD.** [Podcast and livestream clipping studio](podcast-stream-clipping.md)

## 1. Product decision

Redesign `/dashboard/configure` to match the layout, visual hierarchy, and simplicity of the reference screenshot. A first-time creator should understand every control on the screen without reading a manual or scrolling through stacked dashboard forms.

This PRD covers the Configure page only. It supersedes the "preserve the existing project layout" constraint in [podcast-stream-clipping.md](podcast-stream-clipping.md) for `/dashboard/configure`. It does not change server authentication, billing enforcement, retention rules, or Workspace isolation defined in [business-rules.md](../business-rules.md).

No source code changes are part of this PRD commit. Implementation starts after you confirm the open decisions in Section 8.

## 2. Why change

Today, `/dashboard/configure` splits the screen into a narrow left column (`0.76fr`) for source input and billing readouts, and a wide right column (`1.65fr`) stacking five separate panels (`Clip type`, `FramingSetupPanel`, `Enhancements`, `Clip settings`, and collapsed advanced presets) above a sticky bar. The code lives across `src/client/pages/ConfigurePage.tsx` (1603 lines), `src/client/pages/configure-studio.css` (273 lines), `src/client/components/framing/FramingSetupPanel.tsx` (838 lines), and `src/client/components/framing/framing-studio.css` (334 lines).

A creator opening that page has to parse dense configuration blocks before seeing how the clip looks. The reference screenshot solves this with one quiet header line and three focused cards:

1. One wide left card (**Frame it**) for picking the frame, dragging Cam 1 and Cam 2, and toggling **Follow the faces**.
2. One upper right card for **Format**, **Banner**, **Captions**, caption style tiles, and the live 9:16 phone preview.
3. One lower right card (**How many shorts**) for picking the count, checking readiness, and clicking the primary orange button.

## 3. Visual direction and color tokens

The reference uses a warm dark studio palette with high-contrast orange and blue camera cues. The hex values below are visual estimates read from the screenshot. Scope them to `.sv-configure-studio` unless you choose to promote them to shared design tokens.

| Role | Approximate value | Usage |
| --- | --- | --- |
| Page background | `#100c0a` | Canvas behind the three cards. |
| Card background | `#17120f` | **Frame it**, setup card, and **How many shorts** card. |
| Card border | `#312822` | Subtle 1 px warm border with about 16 px radius. |
| Primary accent | `#ff6b2b` to `#f25c24` | Cam 2 box, active borders, active switches, slider fill, active count button, primary CTA button. |
| Secondary camera accent | `#4ea1ff` | Cam 1 box, **One cam** icon, bottom pane of the **Two cams** icon. |
| Primary text | `#f4f1ee` | Headings, active labels, selected counts. |
| Muted text | `#9a9088` | Helper lines, inactive labels, timing note. |
| Ready indicator | `#34d399` | Dot inside the strong-moments status pill. |

Keep focus outlines high contrast and visible for keyboard navigation. Keep body and muted text readable against `#17120f`.

## 4. Target page layout

### 4.1 Desktop layout (880 px and wider)

1. **Top metadata strip.** One centered horizontal line above the cards showing `{SOURCE NAME} · {DURATION} · {SOURCE LINK ↗}` for loaded sources. Replace the current `PageHeader` eyebrow, title, and description block. Include a quiet action to switch or reload the source when needed.
2. **Two-column grid.** Place a wide left column (about `64%` width) beside a narrow right column (about `36%` width, minimum about `300px`), with generous horizontal and vertical breathing room and a clean max width centered on the viewport.

### 4.2 Mobile and tablet layout (below 880 px)

Stack the three cards in action order with no horizontal overflow. Show **Frame it** first, then the **Format / Banner / Captions / Preview** card, then **How many shorts**. Keep the bottom primary button full width and easy to tap.

### 4.3 Empty state (before a source is loaded)

The screenshot assumes a source is already loaded. When no project or source is loaded yet, show a single centered intake card using the same warm dark card style, border, and orange button. Keep the existing YouTube URL input (when `youtubeUnavailable` is false), video file upload, time-range upload option, and clear `503 MEDIA_UNAVAILABLE` warning from `ConfigurePage.tsx`. Once a source loads, transition directly into the three-card layout.

## 5. Card-by-card specification

### 5.1 Left card: **Frame it**

Matches `FramingSetupPanel.tsx`, simplified into one tall card.

1. **Heading and plain copy.** Title **Frame it**. Two short lines below it: "Drag the orange box (Cam 2) over what goes on top and the blue box (Cam 1) over what goes below. Pull any edge or corner to resize; each box keeps its shape." When **One cam** is selected, shorten the line to describe only the blue **Cam 1** box.
2. **Large 16:9 source stage.** Display the active source frame filling the full card width.
   - Draw **Cam 1** in blue (`#4ea1ff`) with a small blue `CAM 1` label tab.
   - Draw **Cam 2** in orange (`#ff6b2b`) with a small orange `CAM 2` label tab (shown only in **Two cams** mode).
   - Provide **8 drag handles** per box (4 corners and 4 edges) so creators can grab any side or corner. Today `framing-studio.css` renders only one bottom-right corner handle.
   - Keep each box's output aspect ratio during resize and clamp strictly inside `[0, 1]` using `clampCameraRegion` and `cameraSlotAspectRatio` from `src/shared/framing.ts`.
   - Preserve keyboard controls (`role="button"`, arrow keys to move, Shift+arrow to resize) on both `framing-box-cam1` and `framing-box-cam2`.
3. **Frame thumbnail strip.** Show **4 clickable image thumbnails** from the source video below the stage (replacing the 5 text-only timestamp buttons currently in `FramingSetupPanel.tsx`). Show the timestamp (`m:ss`) in the bottom-right corner of each thumbnail. Highlight the selected thumbnail with an orange border. Place the muted helper caption **Draw on the frame you like best** below the strip.
4. **Follow the faces row.** Separate the bottom of the card with a subtle horizontal divider. Place **Follow the faces** and one helper line ("When the video cuts or a cam moves, a box drawn around a face moves with it. Gameplay boxes stay put.") on the left, and an orange pill toggle switch on the right. Bind it directly to `framingTemplate.tracking` (`"face"` or `"off"`).

### 5.2 Upper right card: **Format**, **Banner**, **Captions**, and preview

Place every look choice and the live output preview inside one card.

1. **Format selector.** Label **Format**. Render two equal-width selectable cards side by side:
   - **One cam.** Blue vertical rectangle icon, bold label **One cam**, muted subtitle **Cam 1 + captions**.
   - **Two cams.** Orange-outlined card with split orange-over-blue icon, bold label **Two cams**, muted subtitle **Cam 2 on top, Cam 1 below**.
2. **Banner row.** Label **Banner**, helper line **A headline card on the seam between the cams**, and a pill toggle switch on the right. Off by default. Disable it (or explain why it is unavailable) when **One cam** is active, matching the backend rule in `src/shared/framing.ts`.
3. **Captions row.** Label **Captions**, helper line **Words pop up as they are said**, and an orange pill toggle switch on the right. On by default.
4. **Caption style grid.** A compact **5 columns by 2 rows** grid (10 tiles total). Each tile displays a short styled preview phrase (`No way`) inside a small rounded swatch and a one-word label underneath. Highlight the active tile with an orange border. Disable interaction when **Captions** is off.
   - Do not show the duplicate `<select>` dropdown (`#configure-caption-style`) next to the tiles.
   - See Section 7 for the exact gap between the screenshot's 10 tiles and the 6 styles in `src/shared/types.ts` and `src/server/adapters/node-clip-render.ts`.
5. **Live phone preview.** Center a rounded 9:16 phone frame bezel directly under the caption grid. Render the live cropped video frame from the active source boxes (**Cam 2** on top, **Cam 1** below in **Two cams** mode; **Cam 1** full height in **One cam** mode). Render the optional seam banner and the active caption style overlay (`No way bro` sample phrase) inside the phone frame. Match region order and caption placement between preview and FFmpeg export.

### 5.3 Lower right card: **How many shorts**

1. **Header row.** Left label **How many shorts**. Right oversized orange number displaying the selected count (for example, `2`).
2. **Range slider.** Full-width horizontal orange slider with a solid white circular thumb. Range runs from `1` up to the account's allowed maximum (`maxClipCap` in `ConfigurePage.tsx`: `3` for Free Trial, up to `20` for paid plans).
3. **Quick-pick circles and allowance label.** Show circular buttons for fast selection (the screenshot shows `1`, `2`, and a locked `5`). Mark options above the current plan cap with a small lock indicator; clicking a locked circle opens the existing upgrade prompt (`ContextualPaywall`). Beside the circles, show the remaining allowance text (for example, `2 free left` on trial or `{N} max per run` on paid plans).
4. **Availability and upgrade note.** Two short lines below the circles explaining the real limit and, for trial accounts, an underlined orange link to upgrade.
   - Do not copy the screenshot's `₹1499 once` lifetime pricing unless you change `src/shared/plans.ts` and billing. Current plans in `src/shared/plans.ts` are Free Trial (up to 3 clips, 10 min cap, watermarked 720p), Pro ($39/month, 300 min/month, up to 20 clips), and Agency ($149/month, 3000 min/month, up to 20 clips).
5. **Status pill.** One bordered rounded pill row with a green dot and a short readiness line. The screenshot shows `Found 6 strong moments`. See Section 7 for the backend gap before this count can be real.
6. **Primary CTA button.** Full-width rounded orange pill button labeled **Make {N} free shorts** (trial) or **Make {N} shorts** (paid). Save the framing template, caption choices, banner toggle, and requested count atomically with the generation request, reusing the existing `handleGenerateClips` flow in `ConfigurePage.tsx`.
7. **Timing note.** One small centered muted line below the button: `About 15 to 30s per short. They appear as they finish.` (Adjust wording if real worker timings differ.)

## 6. Fate of existing Configure controls

To keep the main screen as simple as the screenshot, remove secondary controls from the default view. Do not silently break existing functionality or billing guards.

| Current control or panel | Where it goes in the new layout | Reason |
| --- | --- | --- |
| `PageHeader` (eyebrow, title, description) | Replaced by the compact top metadata strip (`{SOURCE} · {DURATION} · {LINK ↗}`). | Matches screenshot and reclaims vertical space above the fold. |
| YouTube URL form and file upload | Shown in the pre-source empty state and behind a compact **Change source** trigger in the top strip. | Once loaded, creators should focus on framing, not re-uploading. |
| Processing estimate card (`cost-estimated-minutes`, balance, reset date) | Show a compact one-line allowance/minute readout inside **How many shorts**, plus existing trim/top-up/upgrade banners and `OutOfMinutesModal` when over cap. | Preserves quota transparency without occupying a full card. |
| Numeric X / Y / W / H inputs | Move into a collapsed **More options** disclosure below the main grid (or under **Frame it**). | Preserves exact keyboard/numeric entry and accessibility without visual clutter. |
| `Clip type`, `Quality mode`, `Clip duration`, `Aspect ratio`, `Language`, `Processing timeframe` | Move into **More options** collapsed by default. Keep defaults from the active Workspace. | Matches screenshot simplicity while retaining pro overrides. |
| `Auto Hook`, `Smart Reframing`, `AI Music` switches | Move into **More options** collapsed by default. | Keeps the primary screen focused on framing, captions, and count. |
| Legacy background-video split-screen preset and saved Workspace presets | Stay inside **More options** collapsed by default. | Keeps backward compatibility without confusing creators about **Two cams**. |
| Standalone `Save configuration & continue` button | Remove from the primary view (keep only if needed inside **More options**). Auto-save or submit with **Make shorts**. | Matches single-action flow. |
| Separate caption `<select>` dropdown | Removed. The 5 x 2 tile grid is the only caption style picker. | Eliminates duplicate controls. |

## 7. Real codebase gaps to resolve during implementation

1. **Caption style count and export parity.**
   - Screenshot shows 10 tiles: **Plain**, **Bold**, **Box**, **Glow**, **Serif**, **Comic**, **Bubble**, **Vice**, **Pop**, **Clean**.
   - `src/shared/types.ts` (`CAPTION_STYLES`, lines 376 to 383) defines 6 styles: `bold_lime`, `clean_minimal`, `high_contrast`, `boxed_word`, `editorial_serif`, `cyan_outline`.
   - `src/server/adapters/node-clip-render.ts` (`asAss`, lines 147 to 201) renders distinct ASS styling only for `bold_lime`, `clean_minimal`, `boxed_word`, and `high_contrast`. `editorial_serif` and `cyan_outline` do not yet have dedicated ASS rendering, and **Glow**, **Comic**, **Bubble**, and **Vice** do not exist in the repo.
   - Do not show a style tile in the Configure UI until its rendered MP4 output matches the tile preview.
2. **Pre-analysis "Found N strong moments" readout.**
   - The screenshot displays `Found 6 strong moments` before the user clicks **Make 2 free shorts**.
   - Today, Virality discovers and scores moments only *after* analysis is queued via `handleGenerateClips` (`src/server/services/analysis.ts` and `src/server/services/queue.ts`). No pre-count endpoint exists.
   - Either add a lightweight discovery/estimate step or show truthful status text (such as `Ready to scan {DURATION} for strong moments` plus estimated processing minutes) until that endpoint exists.
3. **Frame thumbnail images.**
   - `FramingSetupPanel.tsx` currently renders 5 text-only timestamp buttons (`0:00`, `1:12`, etc.) plus a range slider.
   - The screenshot displays 4 actual decoded frame thumbnail images with timestamp badges and no scrubber bar. Generating 4 real thumbnails requires extracting JPEG/canvas snapshots from the loaded video (`preview-media`) or a server thumbnail route, with a fallback if a remote URL cannot be decoded in the browser.
4. **8-handle box resizing.**
   - `FramingSetupPanel.tsx` currently renders one bottom-right resize handle (`framing-resize-cam1` / `framing-resize-cam2`).
   - Add left, right, top, bottom, and all 4 corner handles while keeping aspect-ratio lock and `[0, 1]` bounds clamping.
5. **Pricing and copy mismatch.**
   - Screenshot shows `₹1499 once` lifetime access and `2 free left`.
   - `src/shared/plans.ts` defines Free Trial (1 attempt, 10 min max, up to 3 clips, 24 h expiry), Pro ($39/month), and Agency ($149/month).
   - Keep UI copy matched to `src/shared/plans.ts` unless you update the pricing model separately.
6. **Production media availability.**
   - Per `docs/business-rules.md`, the production Cloudflare Worker disables media generation (`503 MEDIA_UNAVAILABLE`). The Configure UI must still display that notice clearly before a creator frames a video.
7. **Existing test selectors.**
   - `test/e2e/source-configure.e2e.ts` queries `configure-section-look`, `framing-layout-stacked-btn`, and `framing-box-cam2`. Keep stable `data-testid` attributes on the redesigned controls or update the tests in the same PR.

## 8. Decisions needed from you before implementation

1. **Caption tiles.** Should we ship the **6 existing caption IDs** first (removing unbuilt tiles until renderer support lands), or build **all 10 screenshot styles** (Plain, Bold, Box, Glow, Serif, Comic, Bubble, Vice, Pop, Clean) in both CSS preview and `node-clip-render.ts`?
2. **Pricing and upgrade link.** Keep Virality's current plans (`Free Trial` 3 clips / `Pro` $39/mo / `Agency` $149/mo), or change the plan copy to a one-time offer like `₹1499 once`?
3. **"Found N strong moments" pill.** Use truthful pre-scan copy (`Ready to scan for strong moments` + minute estimate) for now, or scope a backend pre-analysis job so the pill shows a real count before clicking **Make shorts**?
4. **Thumbnail strip vs scrubber.** Replace the scrubber slider completely with the 4 image thumbnails (matching the screenshot), or keep a subtle scrubber line underneath?
5. **Secondary controls.** Is putting **Clip type**, **Quality**, **Duration**, **Language**, **Aspect ratio**, **Timeframe**, **Enhancements**, numeric X/Y/W/H, presets, and legacy background split-screen inside a collapsed **More options** drawer acceptable, or should any of those stay visible on the main screen?
6. **Color palette scope.** Apply the warm charcoal + orange + blue palette only to `/dashboard/configure` first, or across the whole signed-in Studio?

## 9. Acceptance criteria and verification plan

Once the open decisions are locked and implemented, verify:

1. **Visual parity.** Side-by-side screenshots of `/dashboard/configure` at desktop (`1280px` and `1440px`), tablet (`768px`), and mobile (`390px`) show the top metadata strip, wide left **Frame it** card, stacked right setup and **How many shorts** cards, 4 thumbnail frames, orange/blue boxes with 8 handles, toggle switches, caption tile grid, live phone preview, slider, quick-pick circles, status pill, and full-width orange CTA button.
2. **Interaction.**
   - Dragging any of the 8 handles or moving Cam 1 or Cam 2 keeps the output slot aspect ratio, clamps inside `[0, 1]`, and updates the phone preview immediately.
   - Keyboard arrow keys move the focused box and Shift+arrow resizes it.
   - Clicking any of the 4 frame thumbnails seeks both the source stage and the phone preview to that timestamp.
   - Switching **One cam** / **Two cams** updates Cam 2 visibility, disables or enables **Banner**, and updates the phone preview.
   - Toggling **Captions** off disables the caption tile grid and hides the preview caption overlay.
   - Clicking the locked quick-pick count circle opens the upgrade paywall instead of bypassing `maxClipCap`.
3. **Contract and safety checks.**
   - Existing `src/shared/framing.ts` validation, quota caps, `503 MEDIA_UNAVAILABLE` handling, and `OutOfMinutesModal` still trigger correctly.
   - Rendered MP4 output matches preview camera ordering (Cam 2 top, Cam 1 bottom), banner visibility, and every visible caption style tile.
4. **Repository checks.** Run from repo root:
   - `pnpm check`
   - `pnpm test:e2e source-configure`
   - `pnpm test:e2e design-system-audit`
   - `pnpm test:e2e free-trial`
