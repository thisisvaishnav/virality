import { describe, expect, it } from "vitest";
import { resizeCamera, type ResizeHandle } from "../../src/client/components/framing/framing-geometry.js";

const origin = { id: "cam1" as const, x: 0.25, y: 0.25, width: 0.5, height: 0.5 };

describe("Camera crop interaction", () => {
  it("resizes width independently in free mode without changing the opposite edge", () => {
    expect(resizeCamera({ ...origin, fit: "free" }, "w", -0.1, 0, 1))
      .toEqual({ ...origin, fit: "free", x: 0.15, width: 0.6 });
  });

  it("responds to a vertical corner drag while preserving slot shape", () => {
    expect(resizeCamera(origin, "se", 0, 0.1, 1))
      .toEqual({ ...origin, width: 0.6, height: 0.6 });
  });

  const handles: Array<[ResizeHandle, number, number, number, number]> = [
    ["nw", 0.2, 0.2, 0.55, 0.55],
    ["n", 0.25, 0.2, 0.5, 0.55],
    ["ne", 0.25, 0.2, 0.55, 0.55],
    ["e", 0.25, 0.25, 0.55, 0.5],
    ["se", 0.25, 0.25, 0.55, 0.55],
    ["s", 0.25, 0.25, 0.5, 0.55],
    ["sw", 0.2, 0.25, 0.55, 0.55],
    ["w", 0.2, 0.25, 0.55, 0.5]
  ];
  it.each(handles)("keeps opposite edges fixed while pulling %s", (handle, x, y, width, height) => {
    const dx = handle.includes("w") ? -0.05 : 0.05;
    const dy = handle.includes("n") ? -0.05 : 0.05;
    expect(resizeCamera({ ...origin, fit: "free" }, handle, dx, dy, 1))
      .toEqual({ ...origin, fit: "free", x, y, width, height });
  });

  it("bounds edge movement without shifting the opposite edge", () => {
    expect(resizeCamera({ ...origin, fit: "free" }, "n", -1, -1, 1))
      .toEqual({ ...origin, fit: "free", y: 0, height: 0.75 });
  });
});
