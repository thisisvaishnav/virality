import { z } from "zod";
import { SPLIT_RATIOS, SPLIT_SCREEN_PRESETS } from "../../shared/types.js";

const presetSchema = z.enum(SPLIT_SCREEN_PRESETS.map((preset) => preset.id));
const ratioSchema = z.enum(SPLIT_RATIOS);

export const backgroundLayoutSchema = z.object({ preset: presetSchema, ratio: ratioSchema });
export type BackgroundLayout = z.infer<typeof backgroundLayoutSchema>;

export function readBackgroundLayout(config: {
  splitScreenEnabled: boolean;
  splitScreenPreset: string | null;
  splitRatio: string;
}): BackgroundLayout | undefined {
  if (!config.splitScreenEnabled) return undefined;
  // Preserve rendering for old projects with unset or stale workspace values.
  const preset = presetSchema.safeParse(config.splitScreenPreset);
  const ratio = ratioSchema.safeParse(config.splitRatio);
  return {
    preset: preset.success ? preset.data : "kinetic_abstract",
    ratio: ratio.success ? ratio.data : "50:50"
  };
}

export function canSaveBackgroundLayout(preset: string | null, ratio: string): boolean {
  return (preset === null || presetSchema.safeParse(preset).success) && ratioSchema.safeParse(ratio).success;
}
