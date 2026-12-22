import { expect, it } from "vitest";
import { cropPreservesDetail } from "../../src/server/adapters/node-clip-render.js";

it("rejects portrait 4K cut from a landscape 4K original", () => {
  expect(cropPreservesDetail(3840, 2160, 2160, 3840)).toBe(false);
  expect(cropPreservesDetail(3840, 2160, 3840, 2160)).toBe(true);
});
it("checks every cropped pane, including even-pixel rounding and free fit", () => {
  const small = { id: "cam1" as const, x: 0, y: 0, width: 0.5, height: 0.5, fit: "slot" as const };
  expect(cropPreservesDetail(3840, 2160, 2160, 1920, small)).toBe(false);
  expect(cropPreservesDetail(7680, 4320, 3840, 2160, small)).toBe(true);
  expect(cropPreservesDetail(3840, 2160, 3840, 2160, { ...small, width: 0.999999, height: 1 })).toBe(false);
  expect(cropPreservesDetail(3840, 2160, 2160, 3840, { ...small, width: 1, height: 1, fit: "free" })).toBe(true);
});

it("rejects rotated source geometry before crop scaling", () => {
  expect(cropPreservesDetail(3840, 2160, 3840, 2160, undefined, 90)).toBe(false);
});
