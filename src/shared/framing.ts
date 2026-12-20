import { z } from "zod";
import type { AspectRatio } from "./types.js";

export const CAMERA_REGION_IDS = ["cam1", "cam2"] as const;
export type CameraRegionId = (typeof CAMERA_REGION_IDS)[number];

export const FRAMING_LAYOUTS = ["single", "stacked"] as const;
export type FramingLayout = (typeof FRAMING_LAYOUTS)[number];

export const FRAMING_TRACKING_MODES = ["off", "face"] as const;
export type FramingTrackingMode = (typeof FRAMING_TRACKING_MODES)[number];

export const FRAMING_WARNING_REASONS = [
  "face_lost",
  "identity_uncertain",
  "scene_cut"
] as const;
export type FramingWarningReason = (typeof FRAMING_WARNING_REASONS)[number];

export type CameraRegion = {
  id: CameraRegionId;
  x: number;
  y: number;
  width: number;
  height: number;
  fit?: "slot" | "free";
};

export const framingReferenceFrameSchema = z.object({
  sourceId: z.uuid(),
  timestampSec: z.number().finite().nonnegative(),
  fraction: z.literal([0.12, 0.36, 0.6, 0.84]),
  previewWidth: z.number().int().positive(),
  previewHeight: z.number().int().positive()
});
export type FramingReferenceFrame = z.infer<typeof framingReferenceFrameSchema>;

export type FramingTemplateV1 = {
  version: 1;
  layout: FramingLayout;
  regions: CameraRegion[];
  tracking: FramingTrackingMode;
  referenceFrame?: FramingReferenceFrame;
};

export type FramingWarning = {
  startSec: number;
  endSec: number;
  cameraId: CameraRegionId;
  reason: FramingWarningReason;
};

export type FramingRenderSnapshot = {
  framing: FramingTemplateV1;
  captionEnabled: boolean;
  bannerEnabled: boolean;
  bannerText: string | null;
  framingRevision: number;
};

export const MIN_CAMERA_REGION_SIZE = 0.05;
export const MAX_BANNER_TEXT_LENGTH = 120;
export const MAX_BANNER_LINES = 2;
const BOUNDS_EPSILON = 0.0005;

export const cameraRegionSchema = z
  .object({
    id: z.enum(CAMERA_REGION_IDS),
    x: z.number().finite().min(0).max(1),
    y: z.number().finite().min(0).max(1),
    width: z.number().finite().min(MIN_CAMERA_REGION_SIZE).max(1),
    height: z.number().finite().min(MIN_CAMERA_REGION_SIZE).max(1),
    fit: z.enum(["slot", "free"]).optional()
  })
  .superRefine((region, ctx) => {
    if (region.x + region.width > 1 + BOUNDS_EPSILON) {
      ctx.addIssue({
        code: "custom",
        message: `${region.id} exceeds horizontal source bounds (x + width must be <= 1).`
      });
    }
    if (region.y + region.height > 1 + BOUNDS_EPSILON) {
      ctx.addIssue({
        code: "custom",
        message: `${region.id} exceeds vertical source bounds (y + height must be <= 1).`
      });
    }
  });

export const framingTemplateSchema = z
  .object({
    version: z.literal(1),
    layout: z.enum(FRAMING_LAYOUTS),
    regions: z.array(cameraRegionSchema).min(1).max(2),
    tracking: z.enum(FRAMING_TRACKING_MODES),
    referenceFrame: framingReferenceFrameSchema.optional()
  })
  .superRefine((template, ctx) => {
    const ids = template.regions.map((r) => r.id);
    if (template.layout === "single") {
      if (template.regions.length !== 1 || ids[0] !== "cam1") {
        ctx.addIssue({
          code: "custom",
          message: "One-cam layout requires exactly one region with id 'cam1'."
        });
      }
    } else if (template.layout === "stacked") {
      if (
        template.regions.length !== 2 ||
        !ids.includes("cam1") ||
        !ids.includes("cam2")
      ) {
        ctx.addIssue({
          code: "custom",
          message: "Two-cam stacked layout requires both 'cam1' and 'cam2' regions."
        });
      }
    }
  });

export const framingWarningSchema = z
  .object({
    startSec: z.number().finite().min(0),
    endSec: z.number().finite().min(0),
    cameraId: z.enum(CAMERA_REGION_IDS),
    reason: z.enum(FRAMING_WARNING_REASONS)
  })
  .refine((w) => w.endSec >= w.startSec, {
    message: "Warning endSec must be >= startSec."
  });

export const framingRenderSnapshotSchema = z.object({
  framing: framingTemplateSchema,
  captionEnabled: z.boolean(),
  bannerEnabled: z.boolean(),
  bannerText: z.string().nullable(),
  framingRevision: z.number().int().min(1)
});

function roundNorm(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Clamps a normalized camera rectangle strictly inside [0, 1] x [0, 1].
 */
export function clampCameraRegion(region: CameraRegion): CameraRegion {
  const width = Math.max(MIN_CAMERA_REGION_SIZE, Math.min(1, Number.isFinite(region.width) ? region.width : 0.5));
  const height = Math.max(MIN_CAMERA_REGION_SIZE, Math.min(1, Number.isFinite(region.height) ? region.height : 0.5));
  const x = Math.max(0, Math.min(1 - width, Number.isFinite(region.x) ? region.x : 0));
  const y = Math.max(0, Math.min(1 - height, Number.isFinite(region.y) ? region.y : 0));
  return {
    id: region.id,
    x: roundNorm(x),
    y: roundNorm(y),
    width: roundNorm(width),
    height: roundNorm(height),
    ...(region.fit === undefined ? {} : { fit: region.fit })
  };
}

/**
 * Output aspect ratio of each camera slot inside the target canvas.
 * For stacked 2-cam mode, each slot takes half the output height (so cam2 top, cam1 bottom).
 */
export function cameraSlotAspectRatio(
  aspectRatio: AspectRatio,
  layout: FramingLayout
): number {
  const canvasRatio =
    aspectRatio === "16:9" ? 16 / 9 : aspectRatio === "1:1" ? 1 : 9 / 16;
  return layout === "stacked" ? canvasRatio * 2 : canvasRatio;
}

/**
 * Computes a centered normalized region inside a source of `sourceAspectRatio` (default 16:9)
 * matching `targetSlotAspect`.
 */
export function fitRegionToAspect(
  id: CameraRegionId,
  centerX: number,
  centerY: number,
  desiredHeight: number,
  targetSlotAspect: number,
  sourceAspect = 16 / 9
): CameraRegion {
  const normalizedAspect = targetSlotAspect / Math.max(0.1, sourceAspect);
  let height = Math.max(MIN_CAMERA_REGION_SIZE, Math.min(1, desiredHeight));
  let width = height * normalizedAspect;
  if (width > 1) {
    width = 1;
    height = Math.max(MIN_CAMERA_REGION_SIZE, width / normalizedAspect);
  }
  if (width < MIN_CAMERA_REGION_SIZE) {
    width = MIN_CAMERA_REGION_SIZE;
    height = Math.min(1, width / normalizedAspect);
  }
  return clampCameraRegion({
    id,
    x: centerX - width / 2,
    y: centerY - height / 2,
    width,
    height
  });
}

/**
 * Default framing template for new and migrated projects.
 * Single mode matches current centered portrait crop behavior.
 */
export function defaultFramingTemplate(
  layout: FramingLayout = "single",
  aspectRatio: AspectRatio = "9:16",
  tracking: FramingTrackingMode = "off",
  sourceAspect = 16 / 9
): FramingTemplateV1 {
  const slotAspect = cameraSlotAspectRatio(aspectRatio, layout);
  if (layout === "stacked") {
    // Cam 1 defaults to left speaker (bottom of output); Cam 2 defaults to right speaker (top of output).
    // Keep both boxes non-overlapping on 16:9, 4:3, and 1:1 sources so both stay visible and draggable.
    const maxDefaultWidth = 0.45;
    const normalizedAspect = slotAspect / Math.max(0.1, sourceAspect);
    const desiredHeight = Math.min(0.84, maxDefaultWidth / Math.max(0.1, normalizedAspect));
    const cam1 = fitRegionToAspect("cam1", 0.26, 0.5, desiredHeight, slotAspect, sourceAspect);
    const cam2 = fitRegionToAspect("cam2", 0.74, 0.5, desiredHeight, slotAspect, sourceAspect);
    return {
      version: 1,
      layout: "stacked",
      regions: [cam1, cam2],
      tracking
    };
  }

  return {
    version: 1,
    layout: "single",
    regions: [fitRegionToAspect("cam1", 0.5, 0.5, 1, slotAspect, sourceAspect)],
    tracking
  };
}

/** Defaults used only by fresh editable regions, not existing renders or migrations. */
export function defaultEditableFramingTemplate(
  layout: FramingLayout = "single",
  aspectRatio: AspectRatio = "9:16",
  tracking: FramingTrackingMode = "off",
  sourceAspect = 16 / 9
): FramingTemplateV1 {
  const defaults = defaultFramingTemplate(layout, aspectRatio, tracking, sourceAspect);
  const regions = layout === "single"
    ? [fitRegionToAspect("cam1", 0.5, 0.5, 0.84, cameraSlotAspectRatio(aspectRatio, layout), sourceAspect)]
    : defaults.regions;
  return { ...defaults, regions: regions.map((region) => ({ ...region, fit: "slot" })) };
}

/**
 * Returns a framing template with regions sorted deterministically (`cam1`, then `cam2`)
 * and floating-point drift rounded within [0, 1].
 */
export function normalizeFramingTemplate(template: FramingTemplateV1): FramingTemplateV1 {
  const byId = new Map<CameraRegionId, CameraRegion>();
  for (const region of template.regions) {
    byId.set(region.id, clampCameraRegion(region));
  }
  const regions: CameraRegion[] =
    template.layout === "single"
      ? [byId.get("cam1")!]
      : [byId.get("cam1")!, byId.get("cam2")!];
  return {
    version: 1,
    layout: template.layout,
    regions,
    tracking: template.tracking,
    ...(template.referenceFrame ? { referenceFrame: { ...template.referenceFrame } } : {})
  };
}

export function getCameraRegion(
  template: FramingTemplateV1,
  id: CameraRegionId
): CameraRegion | undefined {
  return template.regions.find((region) => region.id === id);
}

/**
 * Validates that a value is a legal `FramingTemplateV1` without silently fixing out-of-bounds geometry.
 */
export function validateFramingTemplate(
  raw: unknown
): { ok: true; value: FramingTemplateV1 } | { ok: false; message: string } {
  const parsed = framingTemplateSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0]?.message ?? "Invalid framing template.";
    return { ok: false, message: first };
  }
  return { ok: true, value: parsed.data };
}

/**
 * Switches a framing template between `single` and `stacked`, preserving existing `cam1`
 * when possible while keeping both camera boxes inside bounds.
 */
export function switchFramingLayout(
  current: FramingTemplateV1,
  nextLayout: FramingLayout,
  aspectRatio: AspectRatio = "9:16",
  sourceAspect = 16 / 9
): FramingTemplateV1 {
  if (current.layout === nextLayout) {
    return current;
  }
  const existingCam1 = getCameraRegion(current, "cam1");
  const slotAspect = cameraSlotAspectRatio(aspectRatio, nextLayout);
  if (nextLayout === "single") {
    const centerX = existingCam1 ? existingCam1.x + existingCam1.width / 2 : 0.5;
    const centerY = existingCam1 ? existingCam1.y + existingCam1.height / 2 : 0.5;
    return {
      version: 1,
      layout: "single",
      regions: [fitRegionToAspect("cam1", centerX, centerY, 1, slotAspect, sourceAspect)],
      tracking: current.tracking,
      ...(current.referenceFrame ? { referenceFrame: current.referenceFrame } : {})
    };
  }
  const defaults = defaultFramingTemplate("stacked", aspectRatio, current.tracking, sourceAspect);
  return current.referenceFrame ? { ...defaults, referenceFrame: current.referenceFrame } : defaults;
}

/**
 * Compares two framing templates structurally so revisions increment only on real edits.
 */
export function framingTemplatesEqual(
  a: FramingTemplateV1 | null | undefined,
  b: FramingTemplateV1 | null | undefined,
  compareReference = true
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.layout !== b.layout || a.tracking !== b.tracking || a.regions.length !== b.regions.length) {
    return false;
  }
  const aFrame = a.referenceFrame;
  const bFrame = b.referenceFrame;
  if (compareReference && aFrame !== bFrame && (!aFrame || !bFrame ||
    aFrame.sourceId !== bFrame.sourceId || aFrame.timestampSec !== bFrame.timestampSec ||
    aFrame.fraction !== bFrame.fraction || aFrame.previewWidth !== bFrame.previewWidth ||
    aFrame.previewHeight !== bFrame.previewHeight)) return false;
  for (const id of CAMERA_REGION_IDS) {
    const ra = getCameraRegion(a, id);
    const rb = getCameraRegion(b, id);
    if (!ra && !rb) continue;
    if (!ra || !rb) return false;
    if (
      ra.fit !== rb.fit ||
      Math.abs(ra.x - rb.x) > 0.0005 ||
      Math.abs(ra.y - rb.y) > 0.0005 ||
      Math.abs(ra.width - rb.width) > 0.0005 ||
      Math.abs(ra.height - rb.height) > 0.0005
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Normalizes a banner headline for preview and export.
 * Collapses control characters and excess whitespace, enforcing max length and two-line wrapping.
 */
export function normalizeBannerText(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_BANNER_TEXT_LENGTH);
}

/**
 * Splits normalized banner text into at most two lines with ellipsis truncation if needed.
 * Used identically by preview UI and the ASS seam-banner renderer.
 */
export function truncateBannerToTwoLines(
  raw: string | null | undefined,
  maxCharsPerLine = 28
): string[] {
  const normalized = normalizeBannerText(raw);
  if (!normalized) return [];
  const words = normalized.split(" ");
  const lines: string[] = [];
  let current = "";
  let truncated = false;

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
      continue;
    }
    if (lines.length < MAX_BANNER_LINES - 1) {
      if (current) {
        lines.push(current);
        current = word.length > maxCharsPerLine ? `${word.slice(0, maxCharsPerLine - 1)}…` : word;
        if (word.length > maxCharsPerLine && i < words.length - 1) truncated = true;
      } else {
        lines.push(`${word.slice(0, maxCharsPerLine - 1)}…`);
        current = "";
      }
    } else {
      truncated = true;
      const base = current || word;
      current = base.length >= maxCharsPerLine
        ? `${base.slice(0, maxCharsPerLine - 1).trimEnd()}…`
        : `${base.trimEnd()}…`;
      break;
    }
  }

  if (current && lines.length < MAX_BANNER_LINES) {
    if (truncated && !current.endsWith("…")) {
      current = current.length >= maxCharsPerLine
        ? `${current.slice(0, maxCharsPerLine - 1).trimEnd()}…`
        : `${current.trimEnd()}…`;
    }
    lines.push(current);
  }

  return lines.slice(0, MAX_BANNER_LINES);
}
