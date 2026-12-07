import { DEFAULT_WORKSPACE_CONFIG } from "../../../shared/plans.js";
import {
  SPLIT_SCREEN_PRESETS,
  type AspectRatio,
  type ClipType,
  type DurationMode,
  type QualityMode,
  type WorkspaceDto,
  type WorkspacePresetConfigDto
} from "../../../shared/types.js";

/**
 * Editable form state for creating or updating a Workspace's brand kit,
 * Configure defaults, and posting schedule preferences.
 */
export interface WorkspaceFormState {
  name: string;
  creatorName: string;
  captionStyle: string;
  fontFamily: string;
  primaryColor: string;
  accentColor: string;
  logoUrl: string;
  watermarkEnabled: boolean;
  defaultClipType: ClipType;
  aspectRatio: AspectRatio;
  durationMode: DurationMode;
  durationMinSec: number;
  durationMaxSec: number;
  language: string;
  qualityMode: QualityMode;
  autoHook: boolean;
  smartReframing: boolean;
  aiMusic: boolean;
  splitScreenEnabled: boolean;
  splitScreenPreset: string;
  splitRatio: string;
  scheduleTimezone: string;
  scheduleDays: string;
  scheduleTimes: string;
  scheduleCadenceNote: string;
}

/** Creates an empty Workspace form initialized from plan defaults. */
export function emptyWorkspaceForm(): WorkspaceFormState {
  const cfg = DEFAULT_WORKSPACE_CONFIG;
  return {
    name: "",
    creatorName: "",
    captionStyle: cfg.captionStyle,
    fontFamily: cfg.fontFamily,
    primaryColor: cfg.primaryColor,
    accentColor: cfg.accentColor,
    logoUrl: "",
    watermarkEnabled: cfg.watermarkEnabled,
    defaultClipType: cfg.defaultClipType,
    aspectRatio: cfg.aspectRatio,
    durationMode: cfg.durationMode,
    durationMinSec: cfg.durationMinSec,
    durationMaxSec: cfg.durationMaxSec,
    language: cfg.language,
    qualityMode: cfg.qualityMode,
    autoHook: cfg.autoHook,
    smartReframing: cfg.smartReframing,
    aiMusic: cfg.aiMusic,
    splitScreenEnabled: cfg.splitScreenEnabled,
    splitScreenPreset: SPLIT_SCREEN_PRESETS[0].id,
    splitRatio: cfg.splitRatio,
    scheduleTimezone: "UTC",
    scheduleDays: "Mon, Wed, Fri",
    scheduleTimes: "11:30, 17:00",
    scheduleCadenceNote: ""
  };
}

/** Populates a Workspace form from an existing Workspace DTO. */
export function formFromWorkspace(ws: WorkspaceDto): WorkspaceFormState {
  return {
    name: ws.name,
    creatorName: ws.creatorName,
    captionStyle: ws.captionStyle,
    fontFamily: ws.fontFamily,
    primaryColor: ws.primaryColor,
    accentColor: ws.accentColor,
    logoUrl: ws.logoUrl ?? "",
    watermarkEnabled: ws.watermarkEnabled,
    defaultClipType: ws.defaultClipType,
    aspectRatio: ws.aspectRatio,
    durationMode: ws.durationMode,
    durationMinSec: ws.durationMinSec,
    durationMaxSec: ws.durationMaxSec,
    language: ws.language,
    qualityMode: ws.qualityMode,
    autoHook: ws.autoHook,
    smartReframing: ws.smartReframing,
    aiMusic: ws.aiMusic,
    splitScreenEnabled: ws.splitScreenEnabled,
    splitScreenPreset: ws.splitScreenPreset ?? SPLIT_SCREEN_PRESETS[0].id,
    splitRatio: ws.splitRatio,
    scheduleTimezone: ws.postingSchedule?.timezone ?? "UTC",
    scheduleDays: ws.postingSchedule?.preferredDays.join(", ") ?? "",
    scheduleTimes: ws.postingSchedule?.preferredTimes.join(", ") ?? "",
    scheduleCadenceNote: ws.postingSchedule?.cadenceNote ?? ""
  };
}

function parseCsvList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** Builds the create/update Workspace API payload from form state. */
export function buildWorkspacePayload(form: WorkspaceFormState) {
  const hasSchedule =
    form.scheduleTimezone.trim().length > 0 ||
    form.scheduleDays.trim().length > 0 ||
    form.scheduleTimes.trim().length > 0 ||
    form.scheduleCadenceNote.trim().length > 0;

  return {
    name: form.name.trim(),
    creatorName: form.creatorName.trim(),
    captionStyle: form.captionStyle,
    fontFamily: form.fontFamily,
    primaryColor: form.primaryColor,
    accentColor: form.accentColor,
    logoUrl: form.logoUrl.trim() ? form.logoUrl.trim() : null,
    watermarkEnabled: form.watermarkEnabled,
    defaultClipType: form.defaultClipType,
    aspectRatio: form.aspectRatio,
    durationMode: form.durationMode,
    durationMinSec: form.durationMinSec,
    durationMaxSec: form.durationMaxSec,
    language: form.language,
    qualityMode: form.qualityMode,
    autoHook: form.autoHook,
    smartReframing: form.smartReframing,
    aiMusic: form.aiMusic,
    splitScreenEnabled: form.splitScreenEnabled,
    splitScreenPreset: form.splitScreenEnabled ? form.splitScreenPreset : null,
    splitRatio: form.splitRatio,
    postingSchedule: hasSchedule
      ? {
          timezone: form.scheduleTimezone.trim() || "UTC",
          preferredDays: parseCsvList(form.scheduleDays),
          preferredTimes: parseCsvList(form.scheduleTimes),
          cadenceNote: form.scheduleCadenceNote.trim()
        }
      : null
  };
}

/** Builds a named Configure preset config payload from the current form state. */
export function buildPresetConfig(
  form: WorkspaceFormState
): WorkspacePresetConfigDto {
  return {
    clipType: form.defaultClipType,
    durationMode: form.durationMode,
    durationMinSec: form.durationMinSec,
    durationMaxSec: form.durationMaxSec,
    aspectRatio: form.aspectRatio,
    language: form.language,
    qualityMode: form.qualityMode,
    autoHook: form.autoHook,
    smartReframing: form.smartReframing,
    aiMusic: form.aiMusic,
    captionStyle: form.captionStyle,
    fontFamily: form.fontFamily,
    primaryColor: form.primaryColor,
    accentColor: form.accentColor,
    splitScreenEnabled: form.splitScreenEnabled,
    splitScreenPreset: form.splitScreenEnabled ? form.splitScreenPreset : null,
    splitRatio: form.splitRatio
  };
}
