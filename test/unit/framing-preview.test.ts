import { describe, expect, it } from "vitest";
import { framingPreviewWindow } from "../../src/shared/framing-preview.js";

describe("bounded Configure preview windows", () => {
  it("takes only fifteen seconds starting at the selected moment", () => {
    expect(framingPreviewWindow(3600, 120)).toEqual({ startSec: 120, endSec: 135 });
  });
  it("clamps the excerpt to the end of short sources", () => {
    expect(framingPreviewWindow(8, 4)).toEqual({ startSec: 4, endSec: 8 });
    expect(framingPreviewWindow(8, 0)).toEqual({ startSec: 0, endSec: 8 });
  });
  it.each([-1, 60, 61, 0.5, NaN, Infinity])("rejects invalid preview starts (%s)", start => {
    expect(framingPreviewWindow(60, start)).toBeNull();
  });
});
