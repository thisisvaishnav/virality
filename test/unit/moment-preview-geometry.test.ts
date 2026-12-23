import { expect, it } from "vitest";
import { previewCameraPanes, previewDimensions, previewRect } from "../../src/client/components/project-review/moment-preview-geometry.js";
import { defaultEditableFramingTemplate } from "../../src/shared/framing.js";

it("uses a 540-pixel short edge while preserving the selected aspect", () => {
  expect(previewDimensions("9:16")).toEqual([540, 960]);
  expect(previewDimensions("16:9")).toEqual([960, 540]);
  expect(previewDimensions("1:1")).toEqual([540, 540]);
});
it("crops in source pixels before drawing and supports uncropped source preview", () => {
  expect(previewRect(1920, 1080, 540, 960)).toEqual({ sx: 656.25, sy: 0, sw: 607.5, sh: 1080, dx: 0, dy: 0, dw: 540, dh: 960 });
  expect(previewRect(1920, 1080, 540, 960, undefined, true)).toMatchObject({ sx: 0, sy: 0, sw: 1920, sh: 1080, dx: 0, dw: 540, dh: 303.75 });
});
it("honors camera selection and free-fit without spilling into other panes", () => {
  expect(previewRect(1000, 1000, 540, 480, { id: "cam2", x: .5, y: 0, width: .5, height: 1, fit: "free" }))
    .toMatchObject({ sx: 500, sy: 0, sw: 500, sh: 1000, dw: 240, dh: 480, dx: 150, dy: 0 });
});

it("places green Cam 2 on top and blue Cam 1 below in a 540 × 960 stacked preview", () => {
  const framing = defaultEditableFramingTemplate("stacked", "9:16", "off", 16 / 9);
  const panes = previewCameraPanes(960, framing);
  expect(panes.map(pane => [pane.region?.id, pane.y, pane.height])).toEqual([["cam2", 0, 480], ["cam1", 480, 480]]);
  expect(panes[0]!.region!.x).toBeGreaterThan(panes[1]!.region!.x);
  const topBefore = previewRect(1920, 1080, 540, 480, panes[0]!.region);
  const moved = { ...framing, regions: framing.regions.map(region => region.id === "cam1" ? { ...region, x: region.x + .04 } : region) };
  const next = previewCameraPanes(960, moved);
  expect(previewRect(1920, 1080, 540, 480, next[0]!.region)).toEqual(topBefore);
  expect(previewRect(1920, 1080, 540, 480, next[1]!.region).sx).toBeGreaterThan(previewRect(1920, 1080, 540, 480, panes[1]!.region).sx);
});
