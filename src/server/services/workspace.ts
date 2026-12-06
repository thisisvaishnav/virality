import { randomUUID } from "node:crypto";
import { z } from "zod";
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
import type { Clock, EmailPort, SocialPublishPort } from "../adapters/ports.js";
import type { AppDatabase } from "../db/database.js";
import {
  isUuid,
  pgNullableTimestampSchema,
  pgTimestampSchema,
  requirePg,
  runPgTransaction,
  toPgJsonValue,
  type PgQueryable,
  type PgSql
} from "../db/pg-client.js";
import type { AnalyticsService } from "./analytics.js";
import { AppError } from "./errors.js";
import {
  addTeamSeat,
  removeTeamSeat,
  resendSeatInvite
} from "./seat-helpers.js";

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
  account_id: z.string(),
  name: z.string(),
  creator_name: z.string(),
  is_default: z.boolean(),
  caption_style: z.string(),
  font_family: z.string(),
  primary_color: z.string(),
  accent_color: z.string(),
  logo_url: z.string().nullable(),
  watermark_enabled: z.boolean(),
  default_clip_type: z.enum(CLIP_TYPES),
  aspect_ratio: z.enum(ASPECT_RATIOS),
  duration_mode: z.enum(DURATION_MODES),
  duration_min_sec: z.number(),
  duration_max_sec: z.number(),
  language: z.string(),
  quality_mode: z.enum(QUALITY_MODES),
  auto_hook: z.boolean(),
  smart_reframing: z.boolean(),
  ai_music: z.boolean(),
  split_screen_enabled: z.boolean(),
  split_screen_preset: z.string().nullable(),
  split_ratio: z.string(),
  posting_schedule: z.unknown().nullable().optional(),
  auto_generate_suggested_at: pgNullableTimestampSchema,
  auto_generate_enabled: z.boolean(),
  unchanged_runs_count: z.number(),
  created_at: pgTimestampSchema
});

const presetRowSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  name: z.string(),
  config: z.unknown(),
  created_at: pgTimestampSchema
});

const socialConnectionRowSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  platform: z.enum(SOCIAL_PLATFORMS),
  account_label: z.string(),
  handle: z.string(),
  connected_at: pgTimestampSchema
});

const accountLimitRowSchema = z.object({
  plan: z.enum(PLAN_TIERS)
});

const accountSeatSummaryRowSchema = z.object({
  id: z.string(),
  owner_email: z.string(),
  plan: z.enum(PLAN_TIERS),
  extra_seats: z.number(),
  created_at: pgTimestampSchema
});

const seatRowSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  status: z.enum(SEAT_STATUSES),
  invited_at: pgTimestampSchema,
  accepted_at: pgNullableTimestampSchema,
  suspended_at: pgNullableTimestampSchema
});

const countRowSchema = z.object({
  cnt: z.coerce.number()
});

export interface SocialActorContext {
  actorSeatId: string | null;
  actorEmail: string;
  actorIsOwner: boolean;
}

function unwrapJson(raw: unknown): unknown {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw;
}

function parsePostingSchedule(raw: unknown): PostingSchedulePreferencesDto | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const value = unwrapJson(raw);
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = postingScheduleSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function toWorkspaceDto(raw: unknown): WorkspaceDto {
  const row = workspaceRowSchema.parse(raw);
  return {
    id: row.id,
    ownerUserId: row.account_id,
    name: row.name,
    creatorName: row.creator_name,
    isDefault: row.is_default,
    captionStyle: row.caption_style,
    fontFamily: row.font_family,
    primaryColor: row.primary_color,
    accentColor: row.accent_color,
    logoUrl: row.logo_url,
    watermarkEnabled: row.watermark_enabled,
    defaultClipType: row.default_clip_type,
    aspectRatio: row.aspect_ratio,
    durationMode: row.duration_mode,
    durationMinSec: row.duration_min_sec,
    durationMaxSec: row.duration_max_sec,
    language: row.language,
    qualityMode: row.quality_mode,
    autoHook: row.auto_hook,
    smartReframing: row.smart_reframing,
    aiMusic: row.ai_music,
    splitScreenEnabled: row.split_screen_enabled,
    splitScreenPreset: row.split_screen_preset,
    splitRatio: row.split_ratio,
    postingSchedule: parsePostingSchedule(row.posting_schedule),
    autoGenerateSuggestedAt: row.auto_generate_suggested_at,
    autoGenerateEnabled: row.auto_generate_enabled,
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
    config: workspacePresetConfigSchema.parse(unwrapJson(row.config)),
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
export async function markWorkspaceProjectAltered(
  queryable: PgQueryable,
  input: { projectId: string; userId: string; workspaceId: string }
): Promise<void> {
  if (!isUuid(input.projectId) || !isUuid(input.userId) || !isUuid(input.workspaceId)) {
    return;
  }

  await queryable`
    UPDATE projects
    SET user_altered_run = true
    WHERE id = ${input.projectId} AND account_id = ${input.userId}
  `;

  await queryable`
    UPDATE workspaces
    SET unchanged_runs_count = 0,
        auto_generate_suggested_at = CASE
          WHEN auto_generate_enabled = false THEN NULL
          ELSE auto_generate_suggested_at
        END
    WHERE id = ${input.workspaceId} AND account_id = ${input.userId}
  `;
}

export class WorkspaceService {
  private readonly pg: PgSql | null;
  private readonly clock: Clock;
  private readonly analytics: AnalyticsService;
  private readonly socialPublish?: SocialPublishPort;
  private readonly emailPort?: EmailPort;
  private readonly legacyDb?: AppDatabase;

  constructor(
    pg: PgSql | null,
    clock: Clock,
    analytics: AnalyticsService,
    socialPublish?: SocialPublishPort,
    emailPort?: EmailPort,
    legacyDb?: AppDatabase
  ) {
    this.pg = pg;
    this.clock = clock;
    this.analytics = analytics;
    this.socialPublish = socialPublish;
    this.emailPort = emailPort;
    this.legacyDb = legacyDb;
  }

  async listForUser(userId: string, queryable?: PgQueryable): Promise<WorkspaceDto[]> {
    if (!isUuid(userId)) {
      return [];
    }
    const q = queryable ?? requirePg(this.pg);
    const rows = await q`
      SELECT * FROM workspaces
      WHERE account_id = ${userId}
      ORDER BY is_default DESC, created_at ASC, seq ASC
    `;
    return rows.map((row) => toWorkspaceDto(row));
  }

  async findByIdForUser(
    workspaceId: string,
    userId: string,
    queryable?: PgQueryable
  ): Promise<WorkspaceDto | null> {
    if (!isUuid(workspaceId) || !isUuid(userId)) {
      return null;
    }
    const q = queryable ?? requirePg(this.pg);
    const rows = await q`
      SELECT * FROM workspaces
      WHERE id = ${workspaceId} AND account_id = ${userId}
      LIMIT 1
    `;
    return rows[0] ? toWorkspaceDto(rows[0]) : null;
  }

  private async requireWorkspace(
    workspaceId: string,
    userId: string,
    queryable?: PgQueryable
  ): Promise<WorkspaceDto> {
    const ws = await this.findByIdForUser(workspaceId, userId, queryable);
    if (!ws) {
      throw new AppError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
    }
    return ws;
  }

  async getLimitsForUser(
    userId: string,
    queryable?: PgQueryable
  ): Promise<WorkspaceLimitsDto> {
    if (!isUuid(userId)) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const q = queryable ?? requirePg(this.pg);
    const accountRows = await q`
      SELECT plan FROM accounts WHERE id = ${userId} LIMIT 1
    `;
    if (!accountRows[0]) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const account = accountLimitRowSchema.parse(accountRows[0]);
    const usedRows = await q`
      SELECT COUNT(*)::int AS cnt FROM workspaces WHERE account_id = ${userId}
    `;
    const usedCount = countRowSchema.parse(usedRows[0]).cnt;
    const planDef = PLANS[account.plan];
    const enforcesCap = account.plan !== "free_trial";
    const canCreateMore = !enforcesCap || usedCount < planDef.maxWorkspaces;
    return {
      plan: account.plan,
      maxWorkspaces: planDef.maxWorkspaces,
      usedWorkspaces: usedCount,
      canCreateMore,
      enforcesCap
    };
  }

  private async assertCanCreateWorkspace(
    userId: string,
    queryable?: PgQueryable
  ): Promise<void> {
    const limits = await this.getLimitsForUser(userId, queryable);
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

  async provisionDefaultWorkspace(userId: string): Promise<WorkspaceDto> {
    const existing = await this.listForUser(userId);
    const defaultExisting = existing.find((ws) => ws.isDefault) ?? existing[0];
    if (defaultExisting) {
      return defaultExisting;
    }

    const sql = requirePg(this.pg);
    const id = randomUUID();
    const nowIso = this.clock.now().toISOString();
    const cfg = DEFAULT_WORKSPACE_CONFIG;

    const inserted = await runPgTransaction(sql, async (tx) => {
      const rows = await tx`
        INSERT INTO workspaces (
          id, account_id, name, creator_name, is_default,
          caption_style, font_family, primary_color, accent_color, logo_url, watermark_enabled,
          default_clip_type, aspect_ratio, duration_mode, duration_min_sec, duration_max_sec,
          language, quality_mode, auto_hook, smart_reframing, ai_music,
          split_screen_enabled, split_screen_preset, split_ratio, posting_schedule, created_at
        ) VALUES (
          ${id}, ${userId}, ${cfg.name}, ${cfg.creatorName}, true,
          ${cfg.captionStyle}, ${cfg.fontFamily}, ${cfg.primaryColor}, ${cfg.accentColor}, ${cfg.logoUrl}, ${cfg.watermarkEnabled},
          ${cfg.defaultClipType}, ${cfg.aspectRatio}, ${cfg.durationMode}, ${cfg.durationMinSec}, ${cfg.durationMaxSec},
          ${cfg.language}, ${cfg.qualityMode}, ${cfg.autoHook}, ${cfg.smartReframing}, ${cfg.aiMusic},
          ${cfg.splitScreenEnabled}, ${cfg.splitScreenPreset}, ${cfg.splitRatio}, NULL, ${nowIso}
        )
        RETURNING *
      `;

      await tx`
        UPDATE accounts
        SET active_workspace_id = COALESCE(active_workspace_id, ${id})
        WHERE id = ${userId}
      `;

      await this.analytics.track(
        {
          userId,
          workspaceId: id,
          eventName: "workspace_created",
          properties: { isDefault: true, duplicatedFromWorkspaceId: null }
        },
        tx
      );

      return toWorkspaceDto(rows[0]);
    });

    return inserted;
  }

  async createWorkspace(
    userId: string,
    input: CreateWorkspaceInput
  ): Promise<WorkspaceDto> {
    const sql = requirePg(this.pg);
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

    return await runPgTransaction(sql, async (tx) => {
      await tx`SELECT id FROM accounts WHERE id = ${userId} FOR UPDATE`;
      await this.assertCanCreateWorkspace(userId, tx);

      const rows = await tx`
        INSERT INTO workspaces (
          id, account_id, name, creator_name, is_default,
          caption_style, font_family, primary_color, accent_color, logo_url, watermark_enabled,
          default_clip_type, aspect_ratio, duration_mode, duration_min_sec, duration_max_sec,
          language, quality_mode, auto_hook, smart_reframing, ai_music,
          split_screen_enabled, split_screen_preset, split_ratio, posting_schedule, created_at
        ) VALUES (
          ${id},
          ${userId},
          ${input.name.trim()},
          ${(input.creatorName ?? cfg.creatorName).trim()},
          false,
          ${input.captionStyle ?? cfg.captionStyle},
          ${input.fontFamily ?? cfg.fontFamily},
          ${input.primaryColor ?? cfg.primaryColor},
          ${input.accentColor ?? cfg.accentColor},
          ${input.logoUrl ?? cfg.logoUrl},
          ${input.watermarkEnabled ?? cfg.watermarkEnabled},
          ${input.defaultClipType ?? cfg.defaultClipType},
          ${input.aspectRatio ?? cfg.aspectRatio},
          ${input.durationMode ?? cfg.durationMode},
          ${durationMinSec},
          ${durationMaxSec},
          ${input.language ?? cfg.language},
          ${input.qualityMode ?? cfg.qualityMode},
          ${input.autoHook ?? cfg.autoHook},
          ${input.smartReframing ?? cfg.smartReframing},
          ${input.aiMusic ?? cfg.aiMusic},
          ${splitScreenEnabled},
          ${splitScreenPreset},
          ${input.splitRatio ?? cfg.splitRatio},
          ${input.postingSchedule ? tx.json(toPgJsonValue(input.postingSchedule)) : null},
          ${nowIso}
        )
        RETURNING *
      `;

      await this.analytics.track(
        {
          userId,
          workspaceId: id,
          eventName: "workspace_created",
          properties: { isDefault: false, duplicatedFromWorkspaceId: null }
        },
        tx
      );

      return toWorkspaceDto(rows[0]);
    });
  }

  async updateWorkspace(
    userId: string,
    workspaceId: string,
    patch: UpdateWorkspaceInput
  ): Promise<WorkspaceDto> {
    const existing = await this.requireWorkspace(workspaceId, userId);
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

    const sql = requirePg(this.pg);
    const rows = await sql`
      UPDATE workspaces SET
        name = ${patch.name !== undefined ? patch.name.trim() : existing.name},
        creator_name = ${patch.creatorName !== undefined ? patch.creatorName.trim() : existing.creatorName},
        caption_style = ${patch.captionStyle ?? existing.captionStyle},
        font_family = ${patch.fontFamily ?? existing.fontFamily},
        primary_color = ${patch.primaryColor ?? existing.primaryColor},
        accent_color = ${patch.accentColor ?? existing.accentColor},
        logo_url = ${patch.logoUrl !== undefined ? patch.logoUrl : existing.logoUrl},
        watermark_enabled = ${patch.watermarkEnabled ?? existing.watermarkEnabled},
        default_clip_type = ${patch.defaultClipType ?? existing.defaultClipType},
        aspect_ratio = ${patch.aspectRatio ?? existing.aspectRatio},
        duration_mode = ${patch.durationMode ?? existing.durationMode},
        duration_min_sec = ${nextMin},
        duration_max_sec = ${nextMax},
        language = ${patch.language ?? existing.language},
        quality_mode = ${patch.qualityMode ?? existing.qualityMode},
        auto_hook = ${patch.autoHook ?? existing.autoHook},
        smart_reframing = ${patch.smartReframing ?? existing.smartReframing},
        ai_music = ${patch.aiMusic ?? existing.aiMusic},
        split_screen_enabled = ${nextSplitEnabled},
        split_screen_preset = ${nextSplitPreset},
        split_ratio = ${patch.splitRatio ?? existing.splitRatio},
        posting_schedule = ${nextPostingSchedule ? sql.json(toPgJsonValue(nextPostingSchedule)) : null}
      WHERE id = ${workspaceId} AND account_id = ${userId}
      RETURNING *
    `;

    return toWorkspaceDto(rows[0]);
  }

  async deleteWorkspace(
    userId: string,
    workspaceId: string
  ): Promise<{ fallbackWorkspaceId: string }> {
    const target = await this.requireWorkspace(workspaceId, userId);
    if (target.isDefault) {
      throw new AppError(
        400,
        "CANNOT_DELETE_DEFAULT_WORKSPACE",
        "Your default workspace cannot be deleted."
      );
    }

    const all = await this.listForUser(userId);
    if (all.length <= 1) {
      throw new AppError(
        400,
        "CANNOT_DELETE_LAST_WORKSPACE",
        "You must keep at least one workspace."
      );
    }

    const fallback =
      all.find((ws) => ws.id !== workspaceId && ws.isDefault) ??
      all.find((ws) => ws.id !== workspaceId)!;

    const sql = requirePg(this.pg);
    await runPgTransaction(sql, async (tx) => {
      await tx`
        UPDATE accounts
        SET active_workspace_id = ${fallback.id}
        WHERE id = ${userId} AND active_workspace_id = ${workspaceId}
      `;

      await tx`
        UPDATE account_seats
        SET active_workspace_id = ${fallback.id}
        WHERE account_id = ${userId} AND active_workspace_id = ${workspaceId}
      `;

      await tx`
        DELETE FROM workspaces
        WHERE id = ${workspaceId} AND account_id = ${userId}
      `;
    });

    return { fallbackWorkspaceId: fallback.id };
  }

  /**
   * Credential-safe duplication: explicitly whitelists ONLY profile, style,
   * configuration defaults, posting schedule, and named presets.
   * NEVER copies social_connections, OAuth tokens, credentials, sources,
   * projects, candidate_moments, clips, or publish_jobs.
   */
  async duplicateWorkspace(
    userId: string,
    sourceWorkspaceId: string,
    overrides?: { name?: string; creatorName?: string }
  ): Promise<WorkspaceOverviewItemDto> {
    const sql = requirePg(this.pg);
    const source = await this.requireWorkspace(sourceWorkspaceId, userId);
    const newId = randomUUID();
    const nowIso = this.clock.now().toISOString();
    const nextName = overrides?.name?.trim() || `${source.name} (Copy)`;
    const nextCreatorName =
      overrides?.creatorName !== undefined ? overrides.creatorName.trim() : source.creatorName;

    const sourcePresets = await this.listPresets(userId, source.id);

    await runPgTransaction(sql, async (tx) => {
      await tx`SELECT id FROM accounts WHERE id = ${userId} FOR UPDATE`;
      await this.assertCanCreateWorkspace(userId, tx);

      await tx`
        INSERT INTO workspaces (
          id, account_id, name, creator_name, is_default,
          caption_style, font_family, primary_color, accent_color, logo_url, watermark_enabled,
          default_clip_type, aspect_ratio, duration_mode, duration_min_sec, duration_max_sec,
          language, quality_mode, auto_hook, smart_reframing, ai_music,
          split_screen_enabled, split_screen_preset, split_ratio, posting_schedule,
          auto_generate_suggested_at, auto_generate_enabled, unchanged_runs_count, created_at
        ) VALUES (
          ${newId},
          ${userId},
          ${nextName},
          ${nextCreatorName},
          false,
          ${source.captionStyle},
          ${source.fontFamily},
          ${source.primaryColor},
          ${source.accentColor},
          ${source.logoUrl},
          ${source.watermarkEnabled},
          ${source.defaultClipType},
          ${source.aspectRatio},
          ${source.durationMode},
          ${source.durationMinSec},
          ${source.durationMaxSec},
          ${source.language},
          ${source.qualityMode},
          ${source.autoHook},
          ${source.smartReframing},
          ${source.aiMusic},
          ${source.splitScreenEnabled},
          ${source.splitScreenPreset},
          ${source.splitRatio},
          ${source.postingSchedule ? tx.json(toPgJsonValue(source.postingSchedule)) : null},
          NULL,
          false,
          0,
          ${nowIso}
        )
      `;

      for (const preset of sourcePresets) {
        await tx`
          INSERT INTO workspace_presets (id, workspace_id, name, config, created_at)
          VALUES (
            ${randomUUID()},
            ${newId},
            ${preset.name},
            ${tx.json(toPgJsonValue(preset.config))},
            ${nowIso}
          )
        `;
      }

      await this.analytics.track(
        {
          userId,
          workspaceId: newId,
          eventName: "workspace_created",
          properties: { isDefault: false, duplicatedFromWorkspaceId: source.id }
        },
        tx
      );
    });

    return await this.getOverview(userId, newId);
  }

  async listPresets(userId: string, workspaceId: string): Promise<WorkspacePresetDto[]> {
    await this.requireWorkspace(workspaceId, userId);
    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT id, workspace_id, name, config, created_at
      FROM workspace_presets
      WHERE workspace_id = ${workspaceId}
      ORDER BY created_at ASC, seq ASC
    `;
    return rows.map((row) => toPresetDto(row));
  }

  async createPreset(
    userId: string,
    workspaceId: string,
    input: { name: string; config?: Partial<WorkspacePresetConfigDto> }
  ): Promise<WorkspacePresetDto> {
    const ws = await this.requireWorkspace(workspaceId, userId);
    const merged = workspacePresetConfigSchema.parse({
      ...presetConfigFromWorkspace(ws),
      ...(input.config ?? {})
    });
    this.validateDurationRange(merged.durationMinSec, merged.durationMaxSec);
    if (!merged.splitScreenEnabled) {
      merged.splitScreenPreset = null;
    }

    const sql = requirePg(this.pg);
    const id = randomUUID();
    const nowIso = this.clock.now().toISOString();
    const rows = await sql`
      INSERT INTO workspace_presets (id, workspace_id, name, config, created_at)
      VALUES (${id}, ${workspaceId}, ${input.name.trim()}, ${sql.json(toPgJsonValue(merged))}, ${nowIso})
      RETURNING id, workspace_id, name, config, created_at
    `;

    if (!rows[0]) {
      throw new AppError(500, "INTERNAL_ERROR", "Failed to read created preset.");
    }
    return toPresetDto(rows[0]);
  }

  async updatePreset(
    userId: string,
    workspaceId: string,
    presetId: string,
    input: { name?: string; config?: Partial<WorkspacePresetConfigDto> }
  ): Promise<WorkspacePresetDto> {
    await this.requireWorkspace(workspaceId, userId);
    if (!isUuid(presetId)) {
      throw new AppError(404, "PRESET_NOT_FOUND", "Workspace preset not found.");
    }
    const sql = requirePg(this.pg);
    const existingRows = await sql`
      SELECT id, workspace_id, name, config, created_at
      FROM workspace_presets
      WHERE id = ${presetId} AND workspace_id = ${workspaceId}
      LIMIT 1
    `;
    if (!existingRows[0]) {
      throw new AppError(404, "PRESET_NOT_FOUND", "Workspace preset not found.");
    }
    const existing = toPresetDto(existingRows[0]);
    const merged = workspacePresetConfigSchema.parse({
      ...existing.config,
      ...(input.config ?? {})
    });
    this.validateDurationRange(merged.durationMinSec, merged.durationMaxSec);
    if (!merged.splitScreenEnabled) {
      merged.splitScreenPreset = null;
    }

    const updatedRows = await sql`
      UPDATE workspace_presets
      SET name = ${input.name !== undefined ? input.name.trim() : existing.name},
          config = ${sql.json(toPgJsonValue(merged))}
      WHERE id = ${presetId} AND workspace_id = ${workspaceId}
      RETURNING id, workspace_id, name, config, created_at
    `;
    return toPresetDto(updatedRows[0]);
  }

  async applyPreset(
    userId: string,
    workspaceId: string,
    presetId: string
  ): Promise<{ workspace: WorkspaceDto; preset: WorkspacePresetDto }> {
    await this.requireWorkspace(workspaceId, userId);
    if (!isUuid(presetId)) {
      throw new AppError(404, "PRESET_NOT_FOUND", "Workspace preset not found.");
    }
    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT id, workspace_id, name, config, created_at
      FROM workspace_presets
      WHERE id = ${presetId} AND workspace_id = ${workspaceId}
      LIMIT 1
    `;
    if (!rows[0]) {
      throw new AppError(404, "PRESET_NOT_FOUND", "Workspace preset not found.");
    }
    const preset = toPresetDto(rows[0]);
    const workspace = await this.updateWorkspace(userId, workspaceId, {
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

  async deletePreset(
    userId: string,
    workspaceId: string,
    presetId: string
  ): Promise<void> {
    await this.requireWorkspace(workspaceId, userId);
    if (!isUuid(presetId)) {
      throw new AppError(404, "PRESET_NOT_FOUND", "Workspace preset not found.");
    }
    const sql = requirePg(this.pg);
    const deleted = await sql<Array<{ id: string }>>`
      DELETE FROM workspace_presets
      WHERE id = ${presetId} AND workspace_id = ${workspaceId}
      RETURNING id
    `;
    if (deleted.length === 0) {
      throw new AppError(404, "PRESET_NOT_FOUND", "Workspace preset not found.");
    }
  }

  async listSocialConnections(
    userId: string,
    workspaceId: string
  ): Promise<SocialConnectionDto[]> {
    await this.requireWorkspace(workspaceId, userId);
    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT id, workspace_id, platform, account_label, handle, connected_at
      FROM social_connections
      WHERE workspace_id = ${workspaceId}
      ORDER BY connected_at ASC, seq ASC
    `;
    return rows.map((row) => toSocialConnectionDto(row));
  }

  private async recordMemberSocialAuditInTx(
    tx: PgQueryable,
    input: {
      userId: string;
      workspace: WorkspaceDto;
      platform: SocialPlatform;
      action: "connected" | "disconnected";
      actor?: SocialActorContext;
    }
  ): Promise<string | null> {
    const actor = input.actor;
    if (!actor || actor.actorIsOwner) {
      return null;
    }

    const actorSeatId = actor.actorSeatId ?? "unknown_seat";
    await this.analytics.track(
      {
        userId: input.userId,
        workspaceId: input.workspace.id,
        eventName: "social_connection_updated",
        properties: {
          actorSeatId,
          actorEmail: actor.actorEmail,
          workspaceId: input.workspace.id,
          platform: input.platform,
          action: input.action
        }
      },
      tx
    );

    const ownerRows = await tx<Array<{ owner_email: string }>>`
      SELECT owner_email FROM accounts WHERE id = ${input.userId} LIMIT 1
    `;
    return ownerRows[0]?.owner_email ?? null;
  }

  private async sendOwnerSocialConnectionAlert(input: {
    ownerEmail: string | null;
    workspace: WorkspaceDto;
    platform: SocialPlatform;
    action: "connected" | "disconnected";
    actor?: SocialActorContext;
  }): Promise<void> {
    if (!input.ownerEmail || !this.emailPort || !input.actor || input.actor.actorIsOwner) {
      return;
    }

    await this.emailPort.sendSocialConnectionAlertEmail({
      to: input.ownerEmail,
      workspaceId: input.workspace.id,
      workspaceName: input.workspace.name,
      platform: input.platform,
      action: input.action,
      actorEmail: input.actor.actorEmail,
      actorSeatId: input.actor.actorSeatId
    });
  }

  async connectSocialDestination(
    userId: string,
    workspaceId: string,
    input: { platform: SocialPlatform; accountLabel?: string; handle?: string },
    actor?: SocialActorContext
  ): Promise<SocialConnectionDto> {
    const workspace = await this.requireWorkspace(workspaceId, userId);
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
    const sql = requirePg(this.pg);

    const ownerEmail = await runPgTransaction(sql, async (tx) => {
      await tx`
        DELETE FROM social_connections
        WHERE workspace_id = ${workspaceId} AND platform = ${input.platform}
      `;

      await tx`
        INSERT INTO social_connections (
          id, workspace_id, platform, account_label, handle, oauth_token_ref, connected_at
        ) VALUES (
          ${id},
          ${workspaceId},
          ${info.platform},
          ${info.accountLabel},
          ${info.handle},
          ${info.oauthTokenRef},
          ${nowIso}
        )
      `;

      return await this.recordMemberSocialAuditInTx(tx, {
        userId,
        workspace,
        platform: input.platform,
        action: "connected",
        actor
      });
    });

    await this.sendOwnerSocialConnectionAlert({
      ownerEmail,
      workspace,
      platform: input.platform,
      action: "connected",
      actor
    });

    const rows = await sql`
      SELECT id, workspace_id, platform, account_label, handle, connected_at
      FROM social_connections
      WHERE id = ${id}
      LIMIT 1
    `;
    return toSocialConnectionDto(rows[0]);
  }

  async disconnectSocialDestination(
    userId: string,
    workspaceId: string,
    platform: SocialPlatform,
    actor?: SocialActorContext
  ): Promise<void> {
    const workspace = await this.requireWorkspace(workspaceId, userId);
    const sql = requirePg(this.pg);

    const ownerEmail = await runPgTransaction(sql, async (tx) => {
      const deleted = await tx<Array<{ id: string }>>`
        DELETE FROM social_connections
        WHERE workspace_id = ${workspaceId} AND platform = ${platform}
        RETURNING id
      `;

      if (deleted.length === 0) {
        return null;
      }

      return await this.recordMemberSocialAuditInTx(tx, {
        userId,
        workspace,
        platform,
        action: "disconnected",
        actor
      });
    });

    await this.sendOwnerSocialConnectionAlert({
      ownerEmail,
      workspace,
      platform,
      action: "disconnected",
      actor
    });
  }

  async getOverview(
    userId: string,
    workspaceId: string
  ): Promise<WorkspaceOverviewItemDto> {
    const workspace = await this.requireWorkspace(workspaceId, userId);
    const presets = await this.listPresets(userId, workspaceId);
    const socialConnections = await this.listSocialConnections(userId, workspaceId);
    const sql = requirePg(this.pg);

    const [sourcesRow, projectsRow, clipsRow, publishJobsRow] = await Promise.all([
      sql`
        SELECT COUNT(*)::int AS cnt FROM sources
        WHERE workspace_id = ${workspaceId} AND deleted_at IS NULL AND status != 'deleted'
      `,
      sql`
        SELECT COUNT(*)::int AS cnt FROM projects
        WHERE workspace_id = ${workspaceId} AND deleted_at IS NULL AND status != 'deleted'
      `,
      sql`
        SELECT COUNT(*)::int AS cnt FROM clips
        WHERE workspace_id = ${workspaceId} AND deleted_at IS NULL
      `,
      sql`
        SELECT COUNT(*)::int AS cnt FROM publish_jobs
        WHERE workspace_id = ${workspaceId}
      `
    ]);

    return {
      workspace,
      presets,
      socialConnections,
      counts: {
        sources: countRowSchema.parse(sourcesRow[0]).cnt,
        projects: countRowSchema.parse(projectsRow[0]).cnt,
        clips: countRowSchema.parse(clipsRow[0]).cnt,
        publishJobs: countRowSchema.parse(publishJobsRow[0]).cnt
      }
    };
  }

  async listOverviewsForUser(userId: string): Promise<WorkspaceOverviewItemDto[]> {
    const workspaces = await this.listForUser(userId);
    return await Promise.all(workspaces.map((ws) => this.getOverview(userId, ws.id)));
  }

  async getSeatSummary(userId: string): Promise<WorkspaceSeatSummaryDto> {
    if (!isUuid(userId)) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const sql = requirePg(this.pg);
    const accountRows = await sql`
      SELECT id, owner_email, plan, extra_seats, created_at
      FROM accounts
      WHERE id = ${userId}
      LIMIT 1
    `;
    if (!accountRows[0]) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const account = accountSeatSummaryRowSchema.parse(accountRows[0]);
    const seatRows = await sql`
      SELECT id, email, name, status, invited_at, accepted_at, suspended_at
      FROM account_seats
      WHERE account_id = ${userId}
      ORDER BY invited_at ASC, seq ASC
    `;
    const memberRows = seatRows.map((row) => seatRowSchema.parse(row));
    const planDef = PLANS[account.plan];
    const totalSeats = planDef.includedSeats + account.extra_seats;
    const ownerSeat: TeamSeatDto = {
      id: `owner_${account.id}`,
      email: account.owner_email,
      name: "Account Owner",
      isOwner: true,
      addedAt: account.created_at,
      status: "active",
      acceptedAt: account.created_at,
      suspendedAt: null
    };
    const memberSeats: TeamSeatDto[] = memberRows.map((row) => ({
      id: row.id,
      email: row.email,
      name: row.name,
      isOwner: false,
      addedAt: row.invited_at,
      status: row.status,
      acceptedAt: row.accepted_at,
      suspendedAt: row.suspended_at
    }));
    const seats = [ownerSeat, ...memberSeats];
    const usedSeats =
      1 + memberRows.filter((s) => s.status === "invited" || s.status === "active").length;

    return {
      plan: account.plan,
      includedSeats: planDef.includedSeats,
      extraSeats: account.extra_seats,
      totalSeats,
      usedSeats,
      seats
    };
  }

  async addTeamSeat(
    userId: string,
    input: { email: string; name?: string }
  ): Promise<{ seat: TeamSeatDto; summary: WorkspaceSeatSummaryDto }> {
    if (!this.legacyDb) {
      throw new AppError(500, "INTERNAL_ERROR", "Seat mutations require Postgres seat service migration (#29).");
    }
    return addTeamSeat(this.legacyDb, this.clock, this.emailPort, userId, input);
  }

  async resendSeatInvite(
    userId: string,
    seatId: string
  ): Promise<{ seat: TeamSeatDto; summary: WorkspaceSeatSummaryDto }> {
    if (!this.legacyDb) {
      throw new AppError(500, "INTERNAL_ERROR", "Seat mutations require Postgres seat service migration (#29).");
    }
    return resendSeatInvite(this.legacyDb, this.clock, this.emailPort, userId, seatId);
  }

  async removeTeamSeat(
    userId: string,
    seatId: string
  ): Promise<WorkspaceSeatSummaryDto> {
    if (!this.legacyDb) {
      throw new AppError(500, "INTERNAL_ERROR", "Seat mutations require Postgres seat service migration (#29).");
    }
    return removeTeamSeat(this.legacyDb, userId, seatId);
  }

  async markProjectAltered(input: {
    projectId: string;
    userId: string;
    workspaceId: string;
  }): Promise<void> {
    const sql = requirePg(this.pg);
    await markWorkspaceProjectAltered(sql, input);
  }

  async recordProjectRunObservation(input: {
    workspaceId: string;
    projectId: string;
    userId: string;
    threshold?: number;
  }): Promise<void> {
    if (!isUuid(input.workspaceId) || !isUuid(input.projectId) || !isUuid(input.userId)) {
      return;
    }
    const threshold = input.threshold ?? 3;
    const nowIso = this.clock.now().toISOString();
    const sql = requirePg(this.pg);

    await runPgTransaction(sql, async (tx) => {
      const projRows = await tx`
        SELECT user_altered_run, run_evaluated
        FROM projects
        WHERE id = ${input.projectId} AND account_id = ${input.userId}
        LIMIT 1
      `;
      const proj = projRows[0] as
        | { user_altered_run: boolean; run_evaluated: boolean }
        | undefined;
      if (!proj || proj.run_evaluated) {
        return;
      }

      await tx`
        UPDATE projects
        SET run_evaluated = true
        WHERE id = ${input.projectId} AND account_id = ${input.userId}
      `;

      const wsRows = await tx`
        SELECT auto_generate_enabled, auto_generate_suggested_at, unchanged_runs_count
        FROM workspaces
        WHERE id = ${input.workspaceId} AND account_id = ${input.userId}
        LIMIT 1
      `;
      const ws = wsRows[0] as
        | {
            auto_generate_enabled: boolean;
            auto_generate_suggested_at: string | Date | null;
            unchanged_runs_count: number;
          }
        | undefined;
      if (!ws) {
        return;
      }

      if (proj.user_altered_run) {
        await tx`
          UPDATE workspaces
          SET unchanged_runs_count = 0,
              auto_generate_suggested_at = CASE
                WHEN auto_generate_enabled = false THEN NULL
                ELSE auto_generate_suggested_at
              END
          WHERE id = ${input.workspaceId} AND account_id = ${input.userId}
        `;
        return;
      }

      const nextCount = ws.unchanged_runs_count + 1;
      const shouldSuggest =
        !ws.auto_generate_enabled &&
        ws.auto_generate_suggested_at === null &&
        nextCount >= threshold;

      await tx`
        UPDATE workspaces
        SET unchanged_runs_count = ${nextCount},
            auto_generate_suggested_at = COALESCE(auto_generate_suggested_at, ${shouldSuggest ? nowIso : null})
        WHERE id = ${input.workspaceId} AND account_id = ${input.userId}
      `;
    });
  }

  async decideAutoGenerate(
    userId: string,
    workspaceId: string,
    decision: "approve" | "decline" | "disable"
  ): Promise<WorkspaceDto> {
    await this.requireWorkspace(workspaceId, userId);
    const nowIso = this.clock.now().toISOString();
    const sql = requirePg(this.pg);

    if (decision === "approve") {
      await sql`
        UPDATE workspaces
        SET auto_generate_enabled = true,
            auto_generate_suggested_at = COALESCE(auto_generate_suggested_at, ${nowIso})
        WHERE id = ${workspaceId} AND account_id = ${userId}
      `;
    } else {
      await sql`
        UPDATE workspaces
        SET auto_generate_enabled = false,
            auto_generate_suggested_at = NULL,
            unchanged_runs_count = 0
        WHERE id = ${workspaceId} AND account_id = ${userId}
      `;
    }

    return await this.requireWorkspace(workspaceId, userId);
  }
}
