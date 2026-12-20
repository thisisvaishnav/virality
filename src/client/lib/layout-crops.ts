import type { ClipLayout, CropRect } from "../../shared/clip-layout.js";
import type { AspectRatio } from "../../shared/types.js";

export function initialSplitLayout(aspectRatio: AspectRatio, width: number, height: number): Extract<ClipLayout, {mode: "top-bottom"}> {
  const [outputWidth, outputHeight] = aspectRatio.split(":").map(Number) as [number, number];
  const ratio = 2 * outputWidth * height / (outputHeight * width);
  const h = Math.min(0.75, 0.75 / ratio);
  const w = h * ratio;
  return {
    mode: "top-bottom",
    top: { x: 0, y: (1 - h) / 2, width: w, height: h },
    bottom: { x: 1 - w, y: (1 - h) / 2, width: w, height: h }
  };
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

export function adjustCrop(rect: CropRect, action: "move" | "resize", dx: number, dy: number): CropRect {
  if (action === "move") {
    return { ...rect, x: clamp(rect.x + dx, 0, 1 - rect.width), y: clamp(rect.y + dy, 0, 1 - rect.height) };
  }
  const delta = Math.abs(dx / rect.width) >= Math.abs(dy / rect.height) ? dx / rect.width : dy / rect.height;
  const factor = clamp(1 + delta, Math.min(1, 0.06 / Math.min(rect.width, rect.height)),
    Math.min((1 - rect.x) / rect.width, (1 - rect.y) / rect.height));
  return { ...rect, width: Math.min(rect.width * factor, 1 - rect.x), height: Math.min(rect.height * factor, 1 - rect.y) };
}
