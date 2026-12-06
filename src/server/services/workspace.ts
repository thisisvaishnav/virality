import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AppDatabase } from "../db/database.js";
import type { Clock } from "../adapters/ports.js";
import { DEFAULT_WORKSPACE_CONFIG } from "../../shared/plans.js";
import {
  ASPECT_RATIOS,
  CLIP_TYPES,
  DURATION_MODES,
  QUALITY_MODES,
  type WorkspaceDto
} from "../../shared/types.js";
import type { AnalyticsService } from "./analytics.js";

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
  auto_generate_suggested_at: z.string().nullable(),
  auto_generate_enabled: z.number(),
  unchanged_runs_count: z.number(),
  created_at: z.string()
});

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
    autoGenerateSuggestedAt: row.auto_generate_suggested_at,
    autoGenerateEnabled: row.auto_generate_enabled === 1,
    unchangedRunsCount: row.unchanged_runs_count,
    createdAt: row.created_at
  };
}

export class WorkspaceService {
  private readonly db: AppDatabase;
  private readonly clock: Clock;
  private readonly analytics: AnalyticsService;

  constructor(db: AppDatabase, clock: Clock, analytics: AnalyticsService) {
    this.db = db;
    this.clock = clock;
    this.analytics = analytics;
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
          split_screen_enabled, split_screen_preset, split_ratio, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        nowIso
      );

    this.analytics.track({
      userId,
      workspaceId: id,
      eventName: "workspace_created",
      properties: { isDefault: true }
    });

    const created = this.findByIdForUser(id, userId);
    if (!created) {
      throw new Error("Failed to read provisioned default workspace.");
    }
    return created;
  }

  /**
   * Creates a client workspace. Allowed for all users including free-trial users
   * after 24-hour expiry so clippers can prepare client setups before upgrading.
   */
  createWorkspace(input: {
    userId: string;
    name: string;
    creatorName?: string;
    defaultClipType?: (typeof CLIP_TYPES)[number];
    aspectRatio?: (typeof ASPECT_RATIOS)[number];
  }): WorkspaceDto {
    const trimmedName = input.name.trim();
    if (!trimmedName) {
      throw new Error("Workspace name is required.");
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
          split_screen_enabled, split_screen_preset, split_ratio, created_at
        ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.userId,
        trimmedName,
        input.creatorName?.trim() ?? "",
        cfg.captionStyle,
        cfg.fontFamily,
        cfg.primaryColor,
        cfg.accentColor,
        cfg.logoUrl,
        cfg.watermarkEnabled ? 1 : 0,
        input.defaultClipType ?? cfg.defaultClipType,
        input.aspectRatio ?? cfg.aspectRatio,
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
        nowIso
      );

    this.analytics.track({
      userId: input.userId,
      workspaceId: id,
      eventName: "workspace_created",
      properties: { isDefault: false }
    });

    const created = this.findByIdForUser(id, input.userId);
    if (!created) {
      throw new Error("Failed to read created workspace.");
    }
    return created;
  }
}
