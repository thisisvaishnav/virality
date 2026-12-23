import { getCameraRegion, type CameraRegion, type FramingTemplateV1 } from "../../../shared/framing.js";
import type { AspectRatio } from "../../../shared/types.js";

export function previewDimensions(aspect: AspectRatio): [number, number] {
  return aspect === "9:16" ? [540, 960] : aspect === "16:9" ? [960, 540] : [540, 540];
}

/** The stacked canvas uses the same top/bottom camera ordering as final export. */
export function previewCameraPanes(height: number, framing?: FramingTemplateV1) {
  const cam1 = framing && getCameraRegion(framing, "cam1");
  const cam2 = framing && getCameraRegion(framing, "cam2");
  if (framing?.layout === "stacked" && cam2) {
    const top = Math.round(height / 2);
    return [{ y: 0, height: top, region: cam2 }, { y: top, height: height - top, region: cam1 }];
  }
  return [{ y: 0, height, region: cam1 }];
}

export function previewRect(sourceWidth: number, sourceHeight: number, width: number, height: number,
  region?: CameraRegion, contain = false) {
  let sx = (region?.x ?? 0) * sourceWidth;
  let sy = (region?.y ?? 0) * sourceHeight;
  let sw = Math.min(sourceWidth - sx, (region?.width ?? 1) * sourceWidth);
  let sh = Math.min(sourceHeight - sy, (region?.height ?? 1) * sourceHeight);
  if (contain || region?.fit === "free") {
    const scale = Math.min(width / sw, height / sh);
    const dw = sw * scale, dh = sh * scale;
    return { sx, sy, sw, sh, dx: (width - dw) / 2, dy: (height - dh) / 2, dw, dh };
  }
  const ratio = width / height;
  if (sw / sh > ratio) { const next = sh * ratio; sx += (sw - next) / 2; sw = next; }
  else { const next = sw / ratio; sy += (sh - next) / 2; sh = next; }
  return { sx, sy, sw, sh, dx: 0, dy: 0, dw: width, dh: height };
}
