import { z } from "zod";

const cropRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0.001).max(1),
  height: z.number().min(0.001).max(1)
}).refine(rect => rect.x + rect.width <= 1 && rect.y + rect.height <= 1, "Crop extends outside the source frame.");

export const clipLayoutSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("full-frame") }),
  z.object({ mode: z.literal("top-bottom"), top: cropRectSchema, bottom: cropRectSchema })
]);

export type CropRect = z.infer<typeof cropRectSchema>;
export type ClipLayout = z.infer<typeof clipLayoutSchema>;
