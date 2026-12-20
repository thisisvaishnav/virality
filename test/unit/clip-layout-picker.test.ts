import { describe, expect, it } from "vitest";
import { clipLayoutSchema } from "../../src/shared/clip-layout.js";
import { initialSplitLayout, adjustCrop } from "../../src/client/lib/layout-crops.js";

describe("split layout crop controls", () => {
  it("starts two portrait-panel crops at opposite sides of the same 16:9 source", () => {
    expect(initialSplitLayout("9:16", 1920, 1080)).toEqual({
      mode: "top-bottom",
      top: { x: 0, y: 0.125, width: 0.474609375, height: 0.75 },
      bottom: { x: 0.525390625, y: 0.125, width: 0.474609375, height: 0.75 }
    });
  });

  it("uses the selected canvas proportions for both source rectangles", () => {
    const { top, bottom } = initialSplitLayout("16:9", 1920, 1080);
    expect(top.width * 1920 / (top.height * 1080)).toBeCloseTo(32 / 9);
    expect(bottom.width * 1920 / (bottom.height * 1080)).toBeCloseTo(32 / 9);
    const moved = adjustCrop(top, "move", 1, 1);
    expect(clipLayoutSchema.safeParse({
      mode: "top-bottom", top: adjustCrop(moved, "resize", 1, 1), bottom
    }).success).toBe(true);
  });

  it("moves and resizes inside the source while preserving the crop proportions", () => {
    const { top, bottom } = initialSplitLayout("9:16", 1920, 1080);
    const moved = adjustCrop(top, "move", -1, 1);
    expect(moved).toEqual({ ...top, x: 0, y: 0.25 });
    expect(adjustCrop(moved, "resize", 1, 1)).toEqual(moved);
    expect(adjustCrop(bottom, "resize", -0.1, 0).height).toBeCloseTo(0.5919753);
    expect(bottom.width).toBe(0.474609375);
  });
});
