import { randomUUID } from "node:crypto";
import { z } from "zod";
import { runInTransaction, type AppDatabase } from "../db/database.js";
import { migrateLegacyTeamSeatsForUser } from "../db/schema.js";
import type { Clock, EmailPort, SocialPublishPort } from "../adapters/ports.js";
import { DEFAULT_WORKSPACE_CONFIG, PLANS } from "../../shared/plans.js";
import {
  ASPECT_RATIOS,
  CLIP_TYPES,
  DURATION_MODES,
  PLAN_TIERS,
  QUALITY_MODES,
  SEAT_STATUSES,
  SOCIAL_PLATFORMS,
  type PostingSchedulePreferencesDto,
  type SocialConnectionDto,
  type SocialPlatform,
  type TeamSeatDto,
  type WorkspaceDto,
  type WorkspaceLimitsDto,
  type WorkspaceOverviewItemDto,
  type WorkspacePresetConfigDto,
  type WorkspacePresetDto,
  type WorkspaceSeatSummaryDto
} from "../../shared/types.js";
import type { AnalyticsService } from "./analytics.js";
import { AppError } from "./errors.js";
import { createInviteToken } from "./seat-helpers.js";

export const postingScheduleSchema = z.object({
  timezone: z.string().trim().min(1).max(64).default("UTC"),
  preferredDays: z.array(z.string().trim().min(1).max(16)).max(7).default([]),
  preferredTimes: z.array(z.string().trim().min(1).max(16)).max(12).default([]),
  cadenceNote: z.string().trim().max(240).default("")
});

export const workspacePresetConfigSchema = z.object({
  clipType: z.enum(CLIP_TYPES),
  durationMode: z.enum(DURATION_MODES),
  durationMinSec: z.number().int().min(5).max(180),
  durationMaxSec: z.number().int().min(5).max(180),
  aspectRatio: z.enum(ASPECT_RATIOS),
  language: z.string().trim().min(1).max(16),
  qualityMode: z.enum(QUALITY_MODES),
  autoHook: z.boolean(),
  smartReframing: z.boolean(),
  aiMusic: z.boolean(),
  captionStyle: z.string().trim().min(1).max(64),
  fontFamily: z.string().trim().min(1).max(64),
  primaryColor: z.string().trim().min(1).max(32),
  accentColor: z.string().trim().min(1).max(32),
  splitScreenEnabled: z.boolean(),
  splitScreenPreset: z.string().trim().nullable(),
  splitRatio: z.string().trim().min(1).max(16)
});

const workspaceRowSchema = z.object({
  id: z.string(),
  owner_user_id: z.string(),
  name: z.string(),
  creator_name: z.string(),
  is_default: z.number(),
  caption_style: z.string(),
  font_family: z.string(),
  primary_color: z.string(),
  accent_color: z.string(),
  logo_url: z.string().nullable(),
  watermark_enabled: z.number(),
  default_clip_type: z.enum(CLIP_TYPES),
  aspect_ratio: z.enum(ASPECT_RATIOS),
  duration_mode: z.enum(DURATION_MODES),
  duration_min_sec: z.number(),
  duration_max_sec: z.number(),
  language: z.string(),
  quality_mode: z.enum(QUALITY_MODES),
  auto_hook: z.number(),
  smart_reframing: z.number(),
  ai_music: z.number(),
  split_screen_enabled: z.number(),
  split_screen_preset: z.string().nullable(),
  split_ratio: z.string(),
  posting_schedule_json: z.string().nullable().optional(),
  auto_generate_suggested_at: z.string().nullable(),
  auto_generate_enabled: z.number(),
  unchanged_runs_count: z.number(),
  created_at: z.string()
});

const presetRowSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  name: z.string(),
  config_json: z.string(),
  created_at: z.string()
});

const socialConnectionRowSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  platform: z.enum(SOCIAL_PLATFORMS),
  account_label: z.string(),
  handle: z.string(),
  connected_at: z.string()
});

const userSeatRowSchema = z.object({
  id: z.string(),
  email: z.string(),
  plan: z.enum(PLAN_TIERS),
  extra_seats: z.number(),
  created_at: z.string(),
  team_seats_json: z.string().nullable().optional()
});

const teamSeatRowSchema = z.object({
  id: z.string(),
  account_user_id: z.string(),
  email: z.string(),
  name: z.string(),
  password_hash: z.string().nullable(),
  status: z.enum(SEAT_STATUSES),
  invite_token_hash: z.string().nullable(),
  invite_expires_at: z.string().nullable(),
  invited_at: z.string(),
  accepted_at: z.string().nullable(),
  suspended_at: z.string().nullable()
});

export interface SocialActorContext {
  actorSeatId: string | null;
  actorEmail: string;
  actorIsOwner: boolean;
}

function parsePostingSchedule(raw: string | null | undefined): PostingSchedulePreferencesDto | null {
  if (!raw) {
    return null;
  }
  try {
    return postingScheduleSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

function toWorkspaceDto(raw: unknown): WorkspaceDto {
  const row = workspaceRowSchema.parse(raw);
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    name: row.name,
    creatorName: row.creator_name,
    isDefault: row.is_default === 1,
    captionStyle: row.caption_style,
    fontFamily: row.font_family,
    primaryColor: row.primary_color,
    accentColor: row.accent_color,
    logoUrl: row.logo_url,
    watermarkEnabled: row.watermark_enabled === 1,
    defaultClipType: row.default_clip_type,
    aspectRatio: row.aspect_ratio,
    durationMode: row.duration_mode,
    durationMinSec: row.duration_min_sec,
    durationMaxSec: row.duration_max_sec,
    language: row.language,
    qualityMode: row.quality_mode,
    autoHook: row.auto_hook === 1,
    smartReframing: row.smart_reframing === 1,
    aiMusic: row.ai_music === 1,
    splitScreenEnabled: row.split_screen_enabled === 1,
    splitScreenPreset: row.split_screen_preset,
    splitRatio: row.split_ratio,
    postingSchedule: parsePostingSchedule(row.posting_schedule_json),
    autoGenerateSuggestedAt: row.auto_generate_suggested_at,
    autoGenerateEnabled: row.auto_generate_enabled === 1,
    unchangedRunsCount: row.unchanged_runs_count,
    createdAt: row.created_at
  };
}

function toPresetDto(raw: unknown): WorkspacePresetDto {
  const row = presetRowSchema.parse(raw);
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    config: workspacePresetConfigSchema.parse(JSON.parse(row.config_json)),
    createdAt: row.created_at
  };
}

/** Explicitly drops oauth_token_ref so credentials are never returned to callers. */
function toSocialConnectionDto(raw: unknown): SocialConnectionDto {
  const row = socialConnectionRowSchema.parse(raw);
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    platform: row.platform,
    accountLabel: row.account_label,
    handle: row.handle,
    connectedAt: row.connected_at
  };
}

function presetConfigFromWorkspace(ws: WorkspaceDto): WorkspacePresetConfigDto {
  return {
    clipType: ws.defaultClipType,
    durationMode: ws.durationMode,
    durationMinSec: ws.durationMinSec,
    durationMaxSec: ws.durationMaxSec,
    aspectRatio: ws.aspectRatio,
    language: ws.language,
    qualityMode: ws.qualityMode,
    autoHook: ws.autoHook,
    smartReframing: ws.smartReframing,
    aiMusic: ws.aiMusic,
    captionStyle: ws.captionStyle,
    fontFamily: ws.fontFamily,
    primaryColor: ws.primaryColor,
    accentColor: ws.accentColor,
    splitScreenEnabled: ws.splitScreenEnabled,
    splitScreenPreset: ws.splitScreenPreset,
    splitRatio: ws.splitRatio
  };
}

export interface CreateWorkspaceInput {
  name: string;
  creatorName?: string;
  captionStyle?: string;
  fontFamily?: string;
  primaryColor?: string;
  accentColor?: string;
  logoUrl?: string | null;
  watermarkEnabled?: boolean;
  defaultClipType?: WorkspaceDto["defaultClipType"];
  aspectRatio?: WorkspaceDto["aspectRatio"];
  durationMode?: WorkspaceDto["durationMode"];
  durationMinSec?: number;
  durationMaxSec?: number;
  language?: string;
  qualityMode?: WorkspaceDto["qualityMode"];
  autoHook?: boolean;
  smartReframing?: boolean;
  aiMusic?: boolean;
  splitScreenEnabled?: boolean;
  splitScreenPreset?: string | null;
  splitRatio?: string;
  postingSchedule?: PostingSchedulePreferencesDto | null;
}

export type UpdateWorkspaceInput = Partial<CreateWorkspaceInput>;

/** Marks a project as having user alterations and resets the workspace's unchanged-run streak. */
export function markWorkspaceProjectAltered(
  db: AppDatabase,
  input: { projectId: string; userId: string; workspaceId: string }
): void {
  runInTransaction(db, () => {
    db.prepare(
      `UPDATE projects SET user_altered_run = 1 WHERE id = ? AND user_id = ?`
    ).run(input.projectId, input.userId);

    db.prepare(
      `UPDATE workspaces
       SET unchanged_runs_count = 0,
           auto_generate_suggested_at = CASE
             WHEN auto_generate_enabled = 0 THEN NULL
             ELSE auto_generate_suggested_at
           END
       WHERE id = ? AND owner_user_id = ?`
    ).run(input.workspaceId, input.userId);
  });
}

export class WorkspaceService {
  private readonly db: AppDatabase;
  private readonly clock: Clock;
  private readonly analytics: AnalyticsService;
  private readonly socialPublish?: SocialPublishPort;
  private readonly emailPort?: EmailPort;

  constructor(
    db: AppDatabase,
    clock: Clock,
    analytics: AnalyticsService,
    socialPublish?: SocialPublishPort,
    emailPort?: EmailPort
  ) {
    this.db = db;
    this.clock = clock;
    this.analytics = analytics;
    this.socialPublish = socialPublish;
    this.emailPort = emailPort;
  }

  listForUser(userId: string): WorkspaceDto[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM workspaces WHERE owner_user_id = ? ORDER BY is_default DESC, created_at ASC`
      )
      .all(userId);
    return rows.map(toWorkspaceDto);
  }

  findByIdForUser(workspaceId: string, userId: string): WorkspaceDto | null {
    const row = this.db
      .prepare(`SELECT * FROM workspaces WHERE id = ? AND owner_user_id = ?`)
      .get(workspaceId, userId);
    return row ? toWorkspaceDto(row) : null;
  }

  private requireWorkspace(workspaceId: string, userId: string): WorkspaceDto {
    const ws = this.findByIdForUser(workspaceId, userId);
    if (!ws) {
      throw new AppError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
    }
    return ws;
  }

  getLimitsForUser(userId: string): WorkspaceLimitsDto {
    const userRow = this.db
      .prepare(`SELECT plan FROM users WHERE id = ?`)
      .get(userId) as { plan: WorkspaceLimitsDto["plan"] } | undefined;
    if (!userRow) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const usedRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM workspaces WHERE owner_user_id = ?`)
      .get(userId) as { cnt: number };
    const planDef = PLANS[userRow.plan];
    const enforcesCap = userRow.plan !== "free_trial";
    const canCreateMore = !enforcesCap || usedRow.cnt < planDef.maxWorkspaces;
    return {
      plan: userRow.plan,
      maxWorkspaces: planDef.maxWorkspaces,
      usedWorkspaces: usedRow.cnt,
      canCreateMore,
      enforcesCap
    };
  }

  private assertCanCreateWorkspace(userId: string): void {
    const limits = this.getLimitsForUser(userId);
    if (!limits.canCreateMore) {
      const upgradeHint =
        limits.plan === "pro"
          ? "Upgrade to Agency for up to 10 client workspaces and 3 team seats."
          : "Delete an unused workspace to free a slot.";
      throw new AppError(
        403,
        "WORKSPACE_LIMIT_REACHED",
        `Your ${PLANS[limits.plan].name} plan includes up to ${limits.maxWorkspaces} workspaces (${limits.usedWorkspaces}/${limits.maxWorkspaces} used). ${upgradeHint}`,
        limits
      );
    }
  }

  private validateDurationRange(minSec: number, maxSec: number): void {
    if (minSec < 5 || maxSec > 180 || minSec > maxSec) {
      throw new AppError(
        400,
        "INVALID_DURATION_RANGE",
        "Clip duration range must be between 5 and 180 seconds, with minimum <= maximum."
      );
    }
  }

  provisionDefaultWorkspace(userId: string): WorkspaceDto {
    const existing = this.listForUser(userId);
    const defaultExisting = existing.find((ws) => ws.isDefault) ?? existing[0];
    if (defaultExisting) {
      return defaultExisting;
    }

    const id = randomUUID();
    const nowIso = this.clock.now().toISOString();
    const cfg = DEFAULT_WORKSPACE_CONFIG;

    this.db
      .prepare(
        `INSERT INTO workspaces (
          id, owner_user_id, name, creator_name, is_default,
          caption_style, font_family, primary_color, accent_color, logo_url, watermark_enabled,
          default_clip_type, aspect_ratio, duration_mode, duration_min_sec, duration_max_sec,
          language, quality_mode, auto_hook, smart_reframing, ai_music,
          split_screen_enabled, split_screen_preset, split_ratio, posting_schedule_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        userId,
        cfg.name,
        cfg.creatorName,
        1,
        cfg.captionStyle,
        cfg.fontFamily,
        cfg.primaryColor,
        cfg.accentColor,
        cfg.logoUrl,
        cfg.watermarkEnabled ? 1 : 0,
        cfg.defaultClipType,
        cfg.aspectRatio,
        cfg.durationMode,
        cfg.durationMinSec,
        cfg.durationMaxSec,
        cfg.language,
        cfg.qualityMode,
        cfg.autoHook ? 1 : 0,
        cfg.smartReframing ? 1 : 0,
        cfg.aiMusic ? 1 : 0,
        cfg.splitScreenEnabled ? 1 : 0,
        cfg.splitScreenPreset,
        cfg.splitRatio,
        null,
        nowIso
      );

    this.analytics.track({
      userId,
      workspaceId: id,
      eventName: "workspace_created",
      properties: { isDefault: true, duplicatedFromWorkspaceId: null }
    });

    return this.requireWorkspace(id, userId);
  }

  createWorkspace(userId: string, input: CreateWorkspaceInput): WorkspaceDto {
    this.assertCanCreateWorkspace(userId);
    const cfg = DEFAULT_WORKSPACE_CONFIG;
    const durationMinSec = input.durationMinSec ?? cfg.durationMinSec;
    const durationMaxSec = input.durationMaxSec ?? cfg.durationMaxSec;
    this.validateDurationRange(durationMinSec, durationMaxSec);

    const id = randomUUID();
    const nowIso = this.clock.now().toISOString();
    const splitScreenEnabled = input.splitScreenEnabled ?? cfg.splitScreenEnabled;
    const splitScreenPreset = splitScreenEnabled
      ? (input.splitScreenPreset ?? cfg.splitScreenPreset)
      : null;

    this.db
      .prepare(
        `INSERT INTO workspaces (
          id, owner_user_id, name, creator_name, is_default,
          caption_style, font_family, primary_color, accent_color, logo_url, watermark_enabled,
          default_clip_type, aspect_ratio, duration_mode, duration_min_sec, duration_max_sec,
          language, quality_mode, auto_hook, smart_reframing, ai_music,
          split_screen_enabled, split_screen_preset, split_ratio, posting_schedule_json, created_at
        ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        userId,
        input.name.trim(),
        (input.creatorName ?? cfg.creatorName).trim(),
        input.captionStyle ?? cfg.captionStyle,
        input.fontFamily ?? cfg.fontFamily,
        input.primaryColor ?? cfg.primaryColor,
        input.accentColor ?? cfg.accentColor,
        input.logoUrl ?? cfg.logoUrl,
        (input.watermarkEnabled ?? cfg.watermarkEnabled) ? 1 : 0,
        input.defaultClipType ?? cfg.defaultClipType,
        input.aspectRatio ?? cfg.aspectRatio,
        input.durationMode ?? cfg.durationMode,
        durationMinSec,
        durationMaxSec,
        input.language ?? cfg.language,
        input.qualityMode ?? cfg.qualityMode,
        (input.autoHook ?? cfg.autoHook) ? 1 : 0,
        (input.smartReframing ?? cfg.smartReframing) ? 1 : 0,
        (input.aiMusic ?? cfg.aiMusic) ? 1 : 0,
        splitScreenEnabled ? 1 : 0,
        splitScreenPreset,
        input.splitRatio ?? cfg.splitRatio,
        input.postingSchedule ? JSON.stringify(input.postingSchedule) : null,
        nowIso
      );

    this.analytics.track({
      userId,
      workspaceId: id,
      eventName: "workspace_created",
      properties: { isDefault: false, duplicatedFromWorkspaceId: null }
    });

    return this.requireWorkspace(id, userId);
  }

  updateWorkspace(
    userId: string,
    workspaceId: string,
    patch: UpdateWorkspaceInput
  ): WorkspaceDto {
    const existing = this.requireWorkspace(workspaceId, userId);
    const nextMin = patch.durationMinSec ?? existing.durationMinSec;
    const nextMax = patch.durationMaxSec ?? existing.durationMaxSec;
    this.validateDurationRange(nextMin, nextMax);

    const nextSplitEnabled = patch.splitScreenEnabled ?? existing.splitScreenEnabled;
    const nextSplitPreset = nextSplitEnabled
      ? (patch.splitScreenPreset !== undefined
          ? patch.splitScreenPreset
          : existing.splitScreenPreset)
      : null;

    const nextPostingSchedule =
      patch.postingSchedule !== undefined
        ? patch.postingSchedule
        : existing.postingSchedule;

    this.db
      .prepare(
        `UPDATE workspaces SET
          name = ?,
          creator_name = ?,
          caption_style = ?,
          font_family = ?,
          primary_color = ?,
          accent_color = ?,
          logo_url = ?,
          watermark_enabled = ?,
          default_clip_type = ?,
          aspect_ratio = ?,
          duration_mode = ?,
          duration_min_sec = ?,
          duration_max_sec = ?,
          language = ?,
          quality_mode = ?,
          auto_hook = ?,
          smart_reframing = ?,
          ai_music = ?,
          split_screen_enabled = ?,
          split_screen_preset = ?,
          split_ratio = ?,
          posting_schedule_json = ?
        WHERE id = ? AND owner_user_id = ?`
      )
      .run(
        patch.name !== undefined ? patch.name.trim() : existing.name,
        patch.creatorName !== undefined ? patch.creatorName.trim() : existing.creatorName,
        patch.captionStyle ?? existing.captionStyle,
        patch.fontFamily ?? existing.fontFamily,
        patch.primaryColor ?? existing.primaryColor,
        patch.accentColor ?? existing.accentColor,
        patch.logoUrl !== undefined ? patch.logoUrl : existing.logoUrl,
        (patch.watermarkEnabled ?? existing.watermarkEnabled) ? 1 : 0,
        patch.defaultClipType ?? existing.defaultClipType,
        patch.aspectRatio ?? existing.aspectRatio,
        patch.durationMode ?? existing.durationMode,
        nextMin,
        nextMax,
        patch.language ?? existing.language,
        patch.qualityMode ?? existing.qualityMode,
        (patch.autoHook ?? existing.autoHook) ? 1 : 0,
        (patch.smartReframing ?? existing.smartReframing) ? 1 : 0,
        (patch.aiMusic ?? existing.aiMusic) ? 1 : 0,
        nextSplitEnabled ? 1 : 0,
        nextSplitPreset,
        patch.splitRatio ?? existing.splitRatio,
        nextPostingSchedule ? JSON.stringify(nextPostingSchedule) : null,
        workspaceId,
        userId
      );

    return this.requireWorkspace(workspaceId, userId);
  }

  deleteWorkspace(userId: string, workspaceId: string): { fallbackWorkspaceId: string } {
    const target = this.requireWorkspace(workspaceId, userId);
    if (target.isDefault) {
      throw new AppError(
        400,
        "CANNOT_DELETE_DEFAULT_WORKSPACE",
        "Your default workspace cannot be deleted."
      );
    }

    const all = this.listForUser(userId);
    if (all.length <= 1) {
      throw new AppError(
        400,
        "CANNOT_DELETE_LAST_WORKSPACE",
        "You must keep at least one workspace."
      );
    }

    const fallback = all.find((ws) => ws.id !== workspaceId && ws.isDefault) ??
      all.find((ws) => ws.id !== workspaceId)!;

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE sessions SET active_workspace_id = ? WHERE user_id = ? AND active_workspace_id = ?`
        )
        .run(fallback.id, userId, workspaceId);

      this.db
        .prepare(`DELETE FROM workspaces WHERE id = ? AND owner_user_id = ?`)
        .run(workspaceId, userId);
    });

    return { fallbackWorkspaceId: fallback.id };
  }

  /**
   * Credential-safe duplication: explicitly whitelists ONLY profile, style,
   * configuration defaults, posting schedule, and named presets.
   * NEVER copies social_connections, OAuth tokens, credentials, sources,
   * projects, candidate_moments, clips, or publish_jobs.
   */
  duplicateWorkspace(
    userId: string,
    sourceWorkspaceId: string,
    overrides?: { name?: string; creatorName?: string }
  ): WorkspaceOverviewItemDto {
    this.assertCanCreateWorkspace(userId);
    const source = this.requireWorkspace(sourceWorkspaceId, userId);
    const newId = randomUUID();
    const nowIso = this.clock.now().toISOString();
    const nextName = overrides?.name?.trim() || `${source.name} (Copy)`;
    const nextCreatorName =
      overrides?.creatorName !== undefined ? overrides.creatorName.trim() : source.creatorName;

    const sourcePresets = this.listPresets(userId, source.id);

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO workspaces (
            id, owner_user_id, name, creator_name, is_default,
            caption_style, font_family, primary_color, accent_color, logo_url, watermark_enabled,
            default_clip_type, aspect_ratio, duration_mode, duration_min_sec, duration_max_sec,
            language, quality_mode, auto_hook, smart_reframing, ai_music,
            split_screen_enabled, split_screen_preset, split_ratio, posting_schedule_json,
            auto_generate_suggested_at, auto_generate_enabled, unchanged_runs_count, created_at
          ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, ?)`
        )
        .run(
          newId,
          userId,
          nextName,
          nextCreatorName,
          source.captionStyle,
          source.fontFamily,
          source.primaryColor,
          source.accentColor,
          source.logoUrl,
          source.watermarkEnabled ? 1 : 0,
          source.defaultClipType,
          source.aspectRatio,
          source.durationMode,
          source.durationMinSec,
          source.durationMaxSec,
          source.language,
          source.qualityMode,
          source.autoHook ? 1 : 0,
          source.smartReframing ? 1 : 0,
          source.aiMusic ? 1 : 0,
          source.splitScreenEnabled ? 1 : 0,
          source.splitScreenPreset,
          source.splitRatio,
          source.postingSchedule ? JSON.stringify(source.postingSchedule) : null,
          nowIso
        );

      const insertPreset = this.db.prepare(
        `INSERT INTO workspace_presets (id, workspace_id, name, config_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      );
      for (const preset of sourcePresets) {
        insertPreset.run(
          randomUUID(),
          newId,
          preset.name,
          JSON.stringify(preset.config),
          nowIso
        );
      }

      this.analytics.track({
        userId,
        workspaceId: newId,
        eventName: "workspace_created",
        properties: { isDefault: false, duplicatedFromWorkspaceId: source.id }
      });
    });

    return this.getOverview(userId, newId);
  }

  listPresets(userId: string, workspaceId: string): WorkspacePresetDto[] {
    this.requireWorkspace(workspaceId, userId);
    const rows = this.db
      .prepare(`SELECT * FROM workspace_presets WHERE workspace_id = ? ORDER BY created_at ASC`)
      .all(workspaceId);
    return rows.map(toPresetDto);
  }

  createPreset(
    userId: string,
    workspaceId: string,
    input: { name: string; config?: Partial<WorkspacePresetConfigDto> }
  ): WorkspacePresetDto {
    const ws = this.requireWorkspace(workspaceId, userId);
    const merged = workspacePresetConfigSchema.parse({
      ...presetConfigFromWorkspace(ws),
      ...(input.config ?? {})
    });
    this.validateDurationRange(merged.durationMinSec, merged.durationMaxSec);
    if (!merged.splitScreenEnabled) {
      merged.splitScreenPreset = null;
    }

    const id = randomUUID();
    const nowIso = this.clock.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO workspace_presets (id, workspace_id, name, config_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(id, workspaceId, input.name.trim(), JSON.stringify(merged), nowIso);

    const row = this.db
      .prepare(`SELECT * FROM workspace_presets WHERE id = ? AND workspace_id = ?`)
      .get(id, workspaceId);
    if (!row) {
      throw new AppError(500, "INTERNAL_ERROR", "Failed to read created preset.");
    }
    return toPresetDto(row);
  }

  updatePreset(
    userId: string,
    workspaceId: string,
    presetId: string,
    input: { name?: string; config?: Partial<WorkspacePresetConfigDto> }
  ): WorkspacePresetDto {
    this.requireWorkspace(workspaceId, userId);
    const existingRaw = this.db
      .prepare(`SELECT * FROM workspace_presets WHERE id = ? AND workspace_id = ?`)
      .get(presetId, workspaceId);
    if (!existingRaw) {
      throw new AppError(404, "PRESET_NOT_FOUND", "Workspace preset not found.");
    }
    const existing = toPresetDto(existingRaw);
    const merged = workspacePresetConfigSchema.parse({
      ...existing.config,
      ...(input.config ?? {})
    });
    this.validateDurationRange(merged.durationMinSec, merged.durationMaxSec);
    if (!merged.splitScreenEnabled) {
      merged.splitScreenPreset = null;
    }

    this.db
      .prepare(`UPDATE workspace_presets SET name = ?, config_json = ? WHERE id = ? AND workspace_id = ?`)
      .run(
        input.name !== undefined ? input.name.trim() : existing.name,
        JSON.stringify(merged),
        presetId,
        workspaceId
      );

    const updated = this.db
      .prepare(`SELECT * FROM workspace_presets WHERE id = ? AND workspace_id = ?`)
      .get(presetId, workspaceId);
    return toPresetDto(updated);
  }

  applyPreset(
    userId: string,
    workspaceId: string,
    presetId: string
  ): { workspace: WorkspaceDto; preset: WorkspacePresetDto } {
    this.requireWorkspace(workspaceId, userId);
    const raw = this.db
      .prepare(`SELECT * FROM workspace_presets WHERE id = ? AND workspace_id = ?`)
      .get(presetId, workspaceId);
    if (!raw) {
      throw new AppError(404, "PRESET_NOT_FOUND", "Workspace preset not found.");
    }
    const preset = toPresetDto(raw);
    const workspace = this.updateWorkspace(userId, workspaceId, {
      defaultClipType: preset.config.clipType,
      durationMode: preset.config.durationMode,
      durationMinSec: preset.config.durationMinSec,
      durationMaxSec: preset.config.durationMaxSec,
      aspectRatio: preset.config.aspectRatio,
      language: preset.config.language,
      qualityMode: preset.config.qualityMode,
      autoHook: preset.config.autoHook,
      smartReframing: preset.config.smartReframing,
      aiMusic: preset.config.aiMusic,
      captionStyle: preset.config.captionStyle,
      fontFamily: preset.config.fontFamily,
      primaryColor: preset.config.primaryColor,
      accentColor: preset.config.accentColor,
      splitScreenEnabled: preset.config.splitScreenEnabled,
      splitScreenPreset: preset.config.splitScreenPreset,
      splitRatio: preset.config.splitRatio
    });
    return { workspace, preset };
  }

  deletePreset(userId: string, workspaceId: string, presetId: string): void {
    this.requireWorkspace(workspaceId, userId);
    const res = this.db
      .prepare(`DELETE FROM workspace_presets WHERE id = ? AND workspace_id = ?`)
      .run(presetId, workspaceId);
    if (res.changes === 0) {
      throw new AppError(404, "PRESET_NOT_FOUND", "Workspace preset not found.");
    }
  }

  listSocialConnections(userId: string, workspaceId: string): SocialConnectionDto[] {
    this.requireWorkspace(workspaceId, userId);
    const rows = this.db
      .prepare(
        `SELECT id, workspace_id, platform, account_label, handle, connected_at
         FROM social_connections
         WHERE workspace_id = ?
         ORDER BY connected_at ASC`
      )
      .all(workspaceId);
    return rows.map(toSocialConnectionDto);
  }

  private async recordSocialConnectionActorAlert(input: {
    userId: string;
    workspace: WorkspaceDto;
    platform: SocialPlatform;
    action: "connected" | "disconnected";
    actor?: SocialActorContext;
  }): Promise<void> {
    const actor = input.actor;
    if (!actor || actor.actorIsOwner) {
      return;
    }

    const nowIso = this.clock.now().toISOString();
    const actorSeatId = actor.actorSeatId ?? "unknown_seat";

    this.db
      .prepare(
        `INSERT INTO seat_audit_logs (
          id, account_user_id, workspace_id, actor_seat_id, actor_email,
          event_type, platform, action, details_json, created_at
        ) VALUES (?, ?, ?, ?, ?, 'social_connection', ?, ?, ?, ?)`
      )
      .run(
        randomUUID(),
        input.userId,
        input.workspace.id,
        actorSeatId,
        actor.actorEmail,
        input.platform,
        input.action,
        JSON.stringify({ workspaceName: input.workspace.name }),
        nowIso
      );

    const ownerRow = this.db
      .prepare(`SELECT email FROM users WHERE id = ?`)
      .get(input.userId) as { email: string } | undefined;

    if (ownerRow && this.emailPort) {
      await this.emailPort.sendSocialConnectionAlertEmail({
        to: ownerRow.email,
        workspaceId: input.workspace.id,
        workspaceName: input.workspace.name,
        platform: input.platform,
        action: input.action,
        actorEmail: actor.actorEmail,
        actorSeatId: actor.actorSeatId
      });
    }
  }

  async connectSocialDestination(
    userId: string,
    workspaceId: string,
    input: { platform: SocialPlatform; accountLabel?: string; handle?: string },
    actor?: SocialActorContext
  ): Promise<SocialConnectionDto> {
    const workspace = this.requireWorkspace(workspaceId, userId);
    if (!this.socialPublish) {
      throw new AppError(500, "SOCIAL_PORT_UNAVAILABLE", "Social publish adapter is not configured.");
    }

    const info = await this.socialPublish.connectAccount({
      workspaceId,
      platform: input.platform,
      accountLabel: input.accountLabel,
      handle: input.handle
    });
    const nowIso = this.clock.now().toISOString();
    const id = randomUUID();

    runInTransaction(this.db, () => {
      this.db
        .prepare(`DELETE FROM social_connections WHERE workspace_id = ? AND platform = ?`)
        .run(workspaceId, input.platform);

      this.db
        .prepare(
          `INSERT INTO social_connections (
            id, workspace_id, platform, account_label, handle, oauth_token_ref, connected_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          workspaceId,
          info.platform,
          info.accountLabel,
          info.handle,
          info.oauthTokenRef,
          nowIso
        );
    });

    await this.recordSocialConnectionActorAlert({
      userId,
      workspace,
      platform: input.platform,
      action: "connected",
      actor
    });

    const row = this.db
      .prepare(
        `SELECT id, workspace_id, platform, account_label, handle, connected_at
         FROM social_connections WHERE id = ?`
      )
      .get(id);
    return toSocialConnectionDto(row);
  }

  async disconnectSocialDestination(
    userId: string,
    workspaceId: string,
    platform: SocialPlatform,
    actor?: SocialActorContext
  ): Promise<void> {
    const workspace = this.requireWorkspace(workspaceId, userId);
    const res = this.db
      .prepare(`DELETE FROM social_connections WHERE workspace_id = ? AND platform = ?`)
      .run(workspaceId, platform);

    if (res.changes > 0) {
      await this.recordSocialConnectionActorAlert({
        userId,
        workspace,
        platform,
        action: "disconnected",
        actor
      });
    }
  }

  getOverview(userId: string, workspaceId: string): WorkspaceOverviewItemDto {
    const workspace = this.requireWorkspace(workspaceId, userId);
    const presets = this.listPresets(userId, workspaceId);
    const socialConnections = this.listSocialConnections(userId, workspaceId);

    const sources = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM sources
           WHERE workspace_id = ? AND deleted_at IS NULL AND status != 'deleted'`
        )
        .get(workspaceId) as { cnt: number }
    ).cnt;
    const projects = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM projects
           WHERE workspace_id = ? AND deleted_at IS NULL AND status != 'deleted'`
        )
        .get(workspaceId) as { cnt: number }
    ).cnt;
    const clips = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM clips
           WHERE workspace_id = ? AND deleted_at IS NULL`
        )
        .get(workspaceId) as { cnt: number }
    ).cnt;
    const publishJobs = (
      this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM publish_jobs WHERE workspace_id = ?`)
        .get(workspaceId) as { cnt: number }
    ).cnt;

    return {
      workspace,
      presets,
      socialConnections,
      counts: { sources, projects, clips, publishJobs }
    };
  }

  listOverviewsForUser(userId: string): WorkspaceOverviewItemDto[] {
    return this.listForUser(userId).map((ws) => this.getOverview(userId, ws.id));
  }

  private getSeatState(userId: string): {
    user: z.infer<typeof userSeatRowSchema>;
    seats: Array<z.infer<typeof teamSeatRowSchema>>;
  } {
    const raw = this.db
      .prepare(
        `SELECT id, email, plan, extra_seats, created_at, team_seats_json FROM users WHERE id = ?`
      )
      .get(userId);
    if (!raw) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const user = userSeatRowSchema.parse(raw);
    migrateLegacyTeamSeatsForUser(this.db, user.id, user.team_seats_json);

    const rows = this.db
      .prepare(
        `SELECT id, account_user_id, email, name, password_hash, status,
                invite_token_hash, invite_expires_at, invited_at, accepted_at, suspended_at
         FROM team_seats
         WHERE account_user_id = ?
         ORDER BY invited_at ASC, id ASC`
      )
      .all(userId);
    const seats = rows.map((row) => teamSeatRowSchema.parse(row));
    return { user, seats };
  }

  private toMemberSeatDto(row: z.infer<typeof teamSeatRowSchema>): TeamSeatDto {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      isOwner: false,
      addedAt: row.invited_at,
      status: row.status,
      acceptedAt: row.accepted_at,
      suspendedAt: row.suspended_at
    };
  }

  getSeatSummary(userId: string): WorkspaceSeatSummaryDto {
    const { user, seats: memberRows } = this.getSeatState(userId);
    const planDef = PLANS[user.plan];
    const totalSeats = planDef.includedSeats + user.extra_seats;
    const ownerSeat: TeamSeatDto = {
      id: `owner_${user.id}`,
      email: user.email,
      name: "Account Owner",
      isOwner: true,
      addedAt: user.created_at,
      status: "active",
      acceptedAt: user.created_at,
      suspendedAt: null
    };
    const memberSeats: TeamSeatDto[] = memberRows.map((row) => this.toMemberSeatDto(row));
    const seats = [ownerSeat, ...memberSeats];
    const usedSeats =
      1 + memberRows.filter((s) => s.status === "invited" || s.status === "active").length;
    return {
      plan: user.plan,
      includedSeats: planDef.includedSeats,
      extraSeats: user.extra_seats,
      totalSeats,
      usedSeats,
      seats
    };
  }

  async addTeamSeat(
    userId: string,
    input: { email: string; name?: string }
  ): Promise<{ seat: TeamSeatDto; summary: WorkspaceSeatSummaryDto }> {
    const { user, seats: memberRows } = this.getSeatState(userId);
    const planDef = PLANS[user.plan];
    const totalSeats = planDef.includedSeats + user.extra_seats;
    const usedSeats =
      1 + memberRows.filter((s) => s.status === "invited" || s.status === "active").length;

    if (usedSeats >= totalSeats) {
      const hint =
        user.plan === "agency"
          ? "Purchase an extra seat add-on to add more team members."
          : "Upgrade to Agency for 3 included seats and add-on seat support.";
      throw new AppError(
        403,
        "SEAT_LIMIT_REACHED",
        `All ${totalSeats} seat${totalSeats === 1 ? "" : "s"} on ${planDef.name} are in use. ${hint}`,
        { plan: user.plan, usedSeats, totalSeats }
      );
    }

    const normalizedEmail = input.email.trim().toLowerCase();
    const existingUser = this.db
      .prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
      .get(normalizedEmail);
    const existingSeat = this.db
      .prepare(`SELECT id FROM team_seats WHERE LOWER(email) = ?`)
      .get(normalizedEmail);
    if (existingUser || existingSeat) {
      throw new AppError(
        409,
        "EMAIL_OR_SEAT_UNAVAILABLE",
        "Unable to send an invite to this email address."
      );
    }

    const now = this.clock.now();
    const nowIso = now.toISOString();
    const seatId = randomUUID();
    const memberName = input.name?.trim() || normalizedEmail.split("@")[0] || "Team member";
    const token = createInviteToken(now);

    this.db
      .prepare(
        `INSERT INTO team_seats (
          id, account_user_id, email, name, password_hash, status,
          invite_token_hash, invite_expires_at, invited_at, accepted_at, suspended_at
        ) VALUES (?, ?, ?, ?, NULL, 'invited', ?, ?, ?, NULL, NULL)`
      )
      .run(
        seatId,
        userId,
        normalizedEmail,
        memberName,
        token.tokenHash,
        token.expiresAt,
        nowIso
      );

    if (this.emailPort) {
      await this.emailPort.sendTeamInviteEmail({
        to: normalizedEmail,
        token: token.rawToken,
        inviteUrl: token.inviteUrl,
        memberName,
        invitedByEmail: user.email,
        expiresAt: token.expiresAt
      });
    }

    const summary = this.getSeatSummary(userId);
    const createdSeat = summary.seats.find((s) => s.id === seatId);
    if (!createdSeat) {
      throw new AppError(500, "INTERNAL_ERROR", "Failed to load created team seat.");
    }
    return {
      seat: createdSeat,
      summary
    };
  }

  async resendSeatInvite(
    userId: string,
    seatId: string
  ): Promise<{ seat: TeamSeatDto; summary: WorkspaceSeatSummaryDto }> {
    const { user, seats } = this.getSeatState(userId);
    const target = seats.find((s) => s.id === seatId);
    if (!target) {
      throw new AppError(404, "SEAT_NOT_FOUND", "Team seat not found.");
    }
    if (target.status !== "invited") {
      throw new AppError(
        400,
        "SEAT_NOT_INVITED",
        "Only pending invited seats can have their invite resent."
      );
    }

    const token = createInviteToken(this.clock.now());
    this.db
      .prepare(
        `UPDATE team_seats
         SET invite_token_hash = ?, invite_expires_at = ?
         WHERE id = ? AND account_user_id = ?`
      )
      .run(token.tokenHash, token.expiresAt, seatId, userId);

    if (this.emailPort) {
      await this.emailPort.sendTeamInviteEmail({
        to: target.email,
        token: token.rawToken,
        inviteUrl: token.inviteUrl,
        memberName: target.name,
        invitedByEmail: user.email,
        expiresAt: token.expiresAt
      });
    }

    const summary = this.getSeatSummary(userId);
    const updatedSeat = summary.seats.find((s) => s.id === seatId)!;
    return { seat: updatedSeat, summary };
  }

  removeTeamSeat(userId: string, seatId: string): WorkspaceSeatSummaryDto {
    const { user } = this.getSeatState(userId);
    if (seatId === `owner_${user.id}`) {
      throw new AppError(
        400,
        "CANNOT_REMOVE_OWNER_SEAT",
        "The account owner seat cannot be removed."
      );
    }

    runInTransaction(this.db, () => {
      this.db
        .prepare(`DELETE FROM sessions WHERE user_id = ? AND seat_id = ?`)
        .run(userId, seatId);

      const res = this.db
        .prepare(`DELETE FROM team_seats WHERE id = ? AND account_user_id = ?`)
        .run(seatId, userId);
      if (res.changes === 0) {
        throw new AppError(404, "SEAT_NOT_FOUND", "Team seat not found.");
      }
    });

    return this.getSeatSummary(userId);
  }

  markProjectAltered(input: {
    projectId: string;
    userId: string;
    workspaceId: string;
  }): void {
    markWorkspaceProjectAltered(this.db, input);
  }

  recordProjectRunObservation(input: {
    workspaceId: string;
    projectId: string;
    userId: string;
    threshold?: number;
  }): void {
    const threshold = input.threshold ?? 3;
    const nowIso = this.clock.now().toISOString();

    runInTransaction(this.db, () => {
      const proj = this.db
        .prepare(
          `SELECT user_altered_run, run_evaluated FROM projects WHERE id = ? AND user_id = ?`
        )
        .get(input.projectId, input.userId) as
        | { user_altered_run: number; run_evaluated: number }
        | undefined;

      if (!proj || proj.run_evaluated === 1) {
        return;
      }

      this.db
        .prepare(`UPDATE projects SET run_evaluated = 1 WHERE id = ? AND user_id = ?`)
        .run(input.projectId, input.userId);

      const ws = this.db
        .prepare(
          `SELECT auto_generate_enabled, auto_generate_suggested_at, unchanged_runs_count
           FROM workspaces WHERE id = ? AND owner_user_id = ?`
        )
        .get(input.workspaceId, input.userId) as
        | {
            auto_generate_enabled: number;
            auto_generate_suggested_at: string | null;
            unchanged_runs_count: number;
          }
        | undefined;

      if (!ws) {
        return;
      }

      if (proj.user_altered_run === 1) {
        this.db
          .prepare(
            `UPDATE workspaces
             SET unchanged_runs_count = 0,
                 auto_generate_suggested_at = CASE
                   WHEN auto_generate_enabled = 0 THEN NULL
                   ELSE auto_generate_suggested_at
                 END
             WHERE id = ? AND owner_user_id = ?`
          )
          .run(input.workspaceId, input.userId);
        return;
      }

      const nextCount = ws.unchanged_runs_count + 1;
      const shouldSuggest =
        ws.auto_generate_enabled === 0 &&
        ws.auto_generate_suggested_at === null &&
        nextCount >= threshold;

      this.db
        .prepare(
          `UPDATE workspaces
           SET unchanged_runs_count = ?,
               auto_generate_suggested_at = COALESCE(auto_generate_suggested_at, ?)
           WHERE id = ? AND owner_user_id = ?`
        )
        .run(nextCount, shouldSuggest ? nowIso : null, input.workspaceId, input.userId);
    });
  }

  decideAutoGenerate(
    userId: string,
    workspaceId: string,
    decision: "approve" | "decline" | "disable"
  ): WorkspaceDto {
    this.requireWorkspace(workspaceId, userId);
    const nowIso = this.clock.now().toISOString();

    if (decision === "approve") {
      this.db
        .prepare(
          `UPDATE workspaces
           SET auto_generate_enabled = 1,
               auto_generate_suggested_at = COALESCE(auto_generate_suggested_at, ?)
           WHERE id = ? AND owner_user_id = ?`
        )
        .run(nowIso, workspaceId, userId);
    } else {
      this.db
        .prepare(
          `UPDATE workspaces
           SET auto_generate_enabled = 0,
               auto_generate_suggested_at = NULL,
               unchanged_runs_count = 0
           WHERE id = ? AND owner_user_id = ?`
        )
        .run(workspaceId, userId);
    }

    return this.requireWorkspace(workspaceId, userId);
  }
}
