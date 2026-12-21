import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeroClipPreview } from "../../src/client/components/landing/HeroClipPreview.js";
import { HeroSection } from "../../src/client/components/landing/HeroSection.js";
import { DistributionSection } from "../../src/client/components/landing/DistributionSection.js";
import {
  CAPTION_STYLE_OPTIONS,
  CROP_MAX_X_PCT,
  CROP_MIN_X_PCT,
  MAX_CLIP_DURATION_SEC,
  MIN_CLIP_DURATION_SEC,
  PREVIEW_CLIP_PRESETS,
  TIMELINE_RANGE_END_SEC,
  TIMELINE_RANGE_START_SEC,
  clampCropXPct,
  createInitialClipEdits,
  formatTimecode,
  isClipModified,
  moveClipWindow,
  timelinePctToSec,
  timelineSecToPct,
  trimClipEnd,
  trimClipStart
} from "../../src/client/components/landing/heroClipPreviewModel.js";

describe("heroClipPreviewModel & HeroClipPreview", () => {
  it("clamps horizontal 9:16 crop positions inside the 16:9 viewport bounds", () => {
    expect(clampCropXPct(-20)).toBe(CROP_MIN_X_PCT);
    expect(clampCropXPct(95)).toBe(Number(CROP_MAX_X_PCT.toFixed(1)));
    expect(clampCropXPct(41.26)).toBe(41.3);
  });

  it("moves clip selection windows while preserving duration and timeline bounds", () => {
    const movedForward = moveClipWindow(194, 222, 100);
    expect(movedForward).toEqual({
      startSec: TIMELINE_RANGE_END_SEC - 28,
      endSec: TIMELINE_RANGE_END_SEC
    });

    const movedBackward = moveClipWindow(194, 222, -200);
    expect(movedBackward).toEqual({
      startSec: TIMELINE_RANGE_START_SEC,
      endSec: TIMELINE_RANGE_START_SEC + 28
    });

    const shifted = moveClipWindow(194, 222, -10);
    expect(shifted).toEqual({ startSec: 184, endSec: 212 });
  });

  it("trims clip start and end within min/max duration and timeline limits", () => {
    expect(trimClipStart(222, 220)).toBe(222 - MIN_CLIP_DURATION_SEC);
    expect(trimClipStart(222, 100)).toBe(222 - MAX_CLIP_DURATION_SEC);
    expect(trimClipStart(120, 40)).toBe(TIMELINE_RANGE_START_SEC);

    expect(trimClipEnd(194, 196)).toBe(194 + MIN_CLIP_DURATION_SEC);
    expect(trimClipEnd(194, 270)).toBe(194 + MAX_CLIP_DURATION_SEC);
    expect(trimClipEnd(240, 400)).toBe(TIMELINE_RANGE_END_SEC);
  });

  it("converts timeline seconds to percentages and formats zero-padded timecodes", () => {
    expect(timelineSecToPct(TIMELINE_RANGE_START_SEC)).toBe(0);
    expect(timelineSecToPct(TIMELINE_RANGE_END_SEC)).toBe(100);
    expect(Math.round(timelinePctToSec(50))).toBe(180);

    expect(formatTimecode(28)).toBe("00:28");
    expect(formatTimecode(194)).toBe("03:14");
    expect(formatTimecode(222)).toBe("03:42");
  });

  it("tracks whether a clip preset has been edited and defaults caption style to minimal leftmost", () => {
    expect(CAPTION_STYLE_OPTIONS.map((opt) => opt.value)).toEqual([
      "minimal",
      "lime",
      "karaoke"
    ]);
    const first = PREVIEW_CLIP_PRESETS[0]!;
    const initial = createInitialClipEdits()[first.id]!;
    expect(initial.captionStyle).toBe("minimal");
    expect(isClipModified(first, initial)).toBe(false);
    expect(isClipModified(first, { ...initial, cropXPct: initial.cropXPct + 5 })).toBe(true);
    expect(isClipModified(first, { ...initial, captionStyle: "karaoke" })).toBe(true);
  });

  it("renders SSR markup safely with crop slider, timeline controls, and selectable clips", () => {
    const html = renderToStaticMarkup(h(HeroClipPreview));
    expect(html).toContain("CLIP PREVIEW");
    expect(html).toContain('data-testid="clip-preview-crop-frame"');
    expect(html).toContain('data-testid="clip-preview-timeline-selection"');
    expect(html).toContain('data-testid="clip-preview-play-toggle"');
    expect(html).toContain("The moment chat lit up");
    expect(html).toContain("The take nobody expected");
    expect(html).toContain("One question changed the room");
  });

  it("shows podcast and stream footage across the landing previews", () => {
    const preview = renderToStaticMarkup(h(HeroClipPreview));
    const distribution = renderToStaticMarkup(h(DistributionSection));

    expect(preview).toMatch(/podcast/i);
    expect(distribution).toMatch(/podcast/i);
    expect(preview + distribution).not.toMatch(/surfer|wave|swell|barrel/i);
  });

  it("shows the named creators in a separate illustrative gallery", () => {
    const hero = renderToStaticMarkup(h(HeroSection));
    expect(hero).toContain('data-testid="creator-gallery"');
    expect(hero).toMatch(/IShowSpeed.*Kai Cenat.*Andrew Huberman.*Tfue.*CaseOh.*Joe Rogan.*Crime Junkie.*Call Her Daddy/i);
    expect(hero).toMatch(/not affiliated/i);
  });
});
