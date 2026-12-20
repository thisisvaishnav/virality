import { describe, expect, it } from "vitest";
import {
  clampCameraRegion,
  defaultFramingTemplate,
  defaultEditableFramingTemplate,
  normalizeFramingTemplate,
  framingTemplatesEqual,
  normalizeBannerText,
  switchFramingLayout,
  truncateBannerToTwoLines,
  validateFramingTemplate
} from "../../src/shared/framing.js";
import {
  buildSceneCutWarnings,
  parseShowinfoTimestamps
} from "../../src/server/adapters/framing-tracker.js";

describe("Framing contract and tracking helpers", () => {
  it("retains a validated source reference as part of framing identity", () => {
    const legacy = defaultFramingTemplate();
    const next = {
      ...legacy,
      referenceFrame: {
        sourceId: "9ab265ab-facd-4dbb-8da9-fbb3d40aec9a",
        timestampSec: 12.25, fraction: 0.12 as const, previewWidth: 640, previewHeight: 360
      }
    };
    expect(validateFramingTemplate(normalizeFramingTemplate(next))).toEqual({ ok: true, value: next });
    expect(framingTemplatesEqual(legacy, next)).toBe(false);
    expect(framingTemplatesEqual(next, { ...next, referenceFrame: { ...next.referenceFrame, fraction: 0.36 } })).toBe(false);
    expect(validateFramingTemplate({ ...next, referenceFrame: { ...next.referenceFrame, previewWidth: 0 } }).ok).toBe(false);
    expect(validateFramingTemplate({ ...next, referenceFrame: { ...next.referenceFrame, fraction: 0.5 } }).ok).toBe(false);
    expect(validateFramingTemplate(legacy)).toEqual({ ok: true, value: legacy });
  });

  it("preserves free fit and starts fresh single regions with room for movement", () => {
    const legacy = defaultFramingTemplate();
    const editable = defaultEditableFramingTemplate();
    expect(legacy.regions[0]?.height).toBe(1);
    expect(editable.regions[0]).toMatchObject({ fit: "slot", y: 0.08, height: 0.84 });
    expect(validateFramingTemplate(normalizeFramingTemplate(editable))).toEqual({ ok: true, value: editable });
    const free = { ...legacy, regions: legacy.regions.map((r) => ({ ...r, fit: "free" as const })) };
    const slot = { ...legacy, regions: legacy.regions.map((r) => ({ ...r, fit: "slot" as const })) };
    expect(framingTemplatesEqual(legacy, free)).toBe(false);
    expect(framingTemplatesEqual(legacy, slot)).toBe(false); // Explicit slot preserves display aspect; legacy render semantics are unchanged.
    expect(validateFramingTemplate({ ...legacy, regions: [{ ...legacy.regions[0], fit: "stretch" }] }).ok).toBe(false);
  });

  it("builds valid default single and stacked framing templates inside bounds", () => {
    const single = defaultFramingTemplate("single", "9:16", "off");
    expect(single.layout).toBe("single");
    expect(single.regions).toHaveLength(1);
    expect(single.regions[0]?.id).toBe("cam1");
    expect(validateFramingTemplate(single).ok).toBe(true);

    const stacked = defaultFramingTemplate("stacked", "9:16", "face");
    expect(stacked.layout).toBe("stacked");
    expect(stacked.regions.map((r) => r.id)).toEqual(["cam1", "cam2"]);
    expect(validateFramingTemplate(stacked).ok).toBe(true);

    // Keep default Cam 1 and Cam 2 boxes cleanly separated on 16:9, 4:3, and 1:1 sources.
    for (const sourceAspect of [16 / 9, 4 / 3, 1]) {
      const tpl = defaultFramingTemplate("stacked", "9:16", "off", sourceAspect);
      const cam1 = tpl.regions.find((r) => r.id === "cam1")!;
      const cam2 = tpl.regions.find((r) => r.id === "cam2")!;
      expect(cam1.x + cam1.width).toBeLessThanOrEqual(cam2.x);
    }
  });

  it("rejects out-of-bounds, missing-region, and wrong-count framing templates", () => {
    expect(
      validateFramingTemplate({
        version: 1,
        layout: "single",
        tracking: "off",
        regions: [{ id: "cam1", x: 0.8, y: 0, width: 0.4, height: 0.5 }]
      }).ok
    ).toBe(false);

    expect(
      validateFramingTemplate({
        version: 1,
        layout: "stacked",
        tracking: "off",
        regions: [{ id: "cam1", x: 0.1, y: 0.1, width: 0.4, height: 0.5 }]
      }).ok
    ).toBe(false);

    expect(
      validateFramingTemplate({
        version: 1,
        layout: "single",
        tracking: "off",
        regions: [{ id: "cam2", x: 0.1, y: 0.1, width: 0.4, height: 0.5 }]
      }).ok
    ).toBe(false);

    expect(
      validateFramingTemplate({
        version: 1,
        layout: "single",
        tracking: "off",
        regions: [{ id: "cam1", x: 0, y: 0, width: Number.NaN, height: 0.5 }]
      }).ok
    ).toBe(false);
  });

  it("clamps camera regions and switches layouts cleanly", () => {
    expect(
      clampCameraRegion({ id: "cam1", x: 0.9, y: -0.2, width: 0.3, height: 0.4 })
    ).toEqual({ id: "cam1", x: 0.7, y: 0, width: 0.3, height: 0.4 });

    const single = defaultFramingTemplate("single", "9:16", "face");
    const stacked = switchFramingLayout(single, "stacked", "9:16");
    expect(stacked.layout).toBe("stacked");
    expect(stacked.tracking).toBe("face");
    expect(stacked.regions).toHaveLength(2);
    expect(framingTemplatesEqual(single, stacked)).toBe(false);
    expect(framingTemplatesEqual(stacked, { ...stacked, regions: [...stacked.regions] })).toBe(true);
  });

  it("normalizes and truncates seam banner headlines to two lines", () => {
    expect(normalizeBannerText("  Hello\n\tWorld  ")).toBe("Hello World");
    expect(normalizeBannerText("   ")).toBeNull();
    const lines = truncateBannerToTwoLines(
      "Why most podcast clips fail in the opening three seconds before anyone even hears the punchline",
      24
    );
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(lines.at(-1)?.endsWith("…")).toBe(true);
  });

  it("parses showinfo timestamps and builds deduplicated source-relative scene warnings", () => {
    const cuts = parseShowinfoTimestamps(
      "[Parsed_showinfo_1] n:0 pts:10 pts_time:1.250000 pos:123\n" +
      "[Parsed_showinfo_1] n:1 pts:12 pts_time:1.400000 pos:456\n" +
      "[Parsed_showinfo_1] n:2 pts:50 pts_time:3.500000 pos:789\n"
    );
    expect(cuts).toEqual([1.25, 1.4, 3.5]);

    const stacked = defaultFramingTemplate("stacked", "9:16", "face");
    const warnings = buildSceneCutWarnings({
      framing: stacked,
      startSec: 10,
      endSec: 16,
      cutOffsetsSec: cuts
    });
    expect(warnings).toHaveLength(4);
    expect(warnings).toEqual([
      { startSec: 11.25, endSec: 12.75, cameraId: "cam1", reason: "scene_cut" },
      { startSec: 13.5, endSec: 15, cameraId: "cam1", reason: "scene_cut" },
      { startSec: 11.25, endSec: 12.75, cameraId: "cam2", reason: "scene_cut" },
      { startSec: 13.5, endSec: 15, cameraId: "cam2", reason: "scene_cut" }
    ]);

    expect(
      buildSceneCutWarnings({
        framing: defaultFramingTemplate("stacked", "9:16", "off"),
        startSec: 0,
        endSec: 6,
        cutOffsetsSec: [2]
      })
    ).toEqual([]);
  });
});
