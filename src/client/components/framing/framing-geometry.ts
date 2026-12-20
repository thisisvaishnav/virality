import { clampCameraRegion, MIN_CAMERA_REGION_SIZE, type CameraRegion } from "../../../shared/framing.js";

export const RESIZE_HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
export type ResizeHandle = (typeof RESIZE_HANDLES)[number];
const clamp = (value: number, lower: number, upper: number) => Math.max(lower, Math.min(upper, value));

export function resizeCamera(region: CameraRegion, handle: ResizeHandle, dx: number, dy: number, aspect: number): CameraRegion {
  const left = handle.includes("w");
  const right = handle.includes("e");
  const top = handle.includes("n");
  const bottom = handle.includes("s");
  const horizontal = left || right;
  const vertical = top || bottom;
  const cx = region.x + region.width / 2;
  const cy = region.y + region.height / 2;
  const maxWidth = left ? region.x + region.width : right ? 1 - region.x : 2 * Math.min(cx, 1 - cx);
  const maxHeight = top ? region.y + region.height : bottom ? 1 - region.y : 2 * Math.min(cy, 1 - cy);
  const dw = horizontal ? (left ? -dx : dx) : 0;
  const dh = vertical ? (top ? -dy : dy) : 0;
  let width: number;
  let height: number;
  if (region.fit === "free") {
    width = clamp(region.width + dw, MIN_CAMERA_REGION_SIZE, maxWidth);
    height = clamp(region.height + dh, MIN_CAMERA_REGION_SIZE, maxHeight);
  } else {
    const widthDelta = !horizontal || (vertical && Math.abs(dh * aspect) > Math.abs(dw)) ? dh * aspect : dw;
    const maximum = Math.min(maxWidth, maxHeight * aspect);
    const minimum = Math.max(MIN_CAMERA_REGION_SIZE, MIN_CAMERA_REGION_SIZE * aspect);
    if (maximum < minimum) return region;
    width = clamp(region.width + widthDelta, minimum, maximum);
    height = width / aspect;
  }
  return clampCameraRegion({
    ...region,
    x: left ? region.x + region.width - width : right ? region.x : cx - width / 2,
    y: top ? region.y + region.height - height : bottom ? region.y : cy - height / 2,
    width,
    height
  });
}
