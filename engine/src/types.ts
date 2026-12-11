import { z } from "zod";

export const HOOK_STYLES = [
  "contrarian",
  "curiosity_gap",
  "question",
  "numbered",
  "story",
  "authority"
] as const;
export type HookStyle = (typeof HOOK_STYLES)[number];

export const HOOK_STYLE_SELECTION = ["auto", ...HOOK_STYLES] as const;
export type HookStyleSelection = (typeof HOOK_STYLE_SELECTION)[number];

export const SPLIT_ASPECT_RATIOS = ["original", "9:16", "16:9", "1:1"] as const;
export type SplitAspectRatio = (typeof SPLIT_ASPECT_RATIOS)[number];

export const ENGINE_JOB_STATUSES = [
  "queued",
  "fetching",
  "generating_hooks",
  "splitting",
  "completed",
  "failed"
] as const;
export type EngineJobStatus = (typeof ENGINE_JOB_STATUSES)[number];

export interface TranscriptCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface VideoMetadata {
  videoId: string | null;
  title: string;
  authorName: string | null;
  thumbnailUrl: string | null;
  durationSec: number;
  sourceType: "youtube" | "local_file" | "upload";
}

export interface HookSubScores {
  curiosity: number;
  clarity: number;
  emotion: number;
  retention: number;
  trend: number;
}

export interface GeneratedHook {
  id: string;
  index: number;
  hookText: string;
  hookStyle: HookStyle;
  score: number;
  subScores: HookSubScores;
  whyItWorks: string;
  openingLine: string;
  startSec: number;
  endSec: number;
  transcriptExcerpt: string;
}

export interface SplitClipResult {
  id: string;
  index: number;
  title: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  aspectRatio: SplitAspectRatio;
  hook: GeneratedHook;
  outputFileName: string;
  outputPath: string;
  sizeBytes: number;
  vttFileName: string;
  vttPath: string;
  downloadUrl: string;
  streamUrl: string;
  vttUrl: string;
}

export interface EngineJob {
  id: string;
  status: EngineJobStatus;
  stageMessage: string;
  progressPct: number;
  createdAt: string;
  updatedAt: string;
  error: string | null;
  warning: string | null;
  metadata: VideoMetadata | null;
  transcriptCues: TranscriptCue[];
  hooks: GeneratedHook[];
  clips: SplitClipResult[];
  downloadAllUrl: string | null;
}

export const transcriptCueSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  text: z.string()
});

export const splitOptionsSchema = z.object({
  maxClips: z.coerce.number().int().min(1).max(20).default(5),
  minDurationSec: z.coerce.number().min(5).max(180).default(15),
  maxDurationSec: z.coerce.number().min(8).max(300).default(45),
  aspectRatio: z.enum(SPLIT_ASPECT_RATIOS).default("9:16"),
  hookStyle: z.enum(HOOK_STYLE_SELECTION).default("auto"),
  includeHookOverlay: z
    .union([z.boolean(), z.enum(["true", "false", "1", "0", "on", "off"])])
    .transform((v) => {
      if (typeof v === "boolean") return v;
      return v === "true" || v === "1" || v === "on";
    })
    .default(true),
  language: z.string().trim().min(2).max(12).default("en")
});
export type SplitOptions = z.infer<typeof splitOptionsSchema>;

export const generateHooksRequestSchema = z.object({
  youtubeUrl: z.string().trim().optional(),
  title: z.string().trim().optional(),
  topic: z.string().trim().optional(),
  transcript: z.string().trim().optional(),
  cues: z.array(transcriptCueSchema).optional(),
  durationSec: z.coerce.number().positive().optional(),
  maxClips: z.coerce.number().int().min(1).max(20).default(5),
  minDurationSec: z.coerce.number().min(5).max(180).default(15),
  maxDurationSec: z.coerce.number().min(8).max(300).default(45),
  hookStyle: z.enum(HOOK_STYLE_SELECTION).default("auto"),
  language: z.string().trim().min(2).max(12).default("en")
});
export type GenerateHooksRequest = z.infer<typeof generateHooksRequestSchema>;
