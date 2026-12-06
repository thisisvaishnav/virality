import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  ASPECT_RATIOS,
  CLIP_TYPES,
  DURATION_MODES,
  PROJECT_STATUSES,
  QUALITY_MODES,
  SOURCE_KINDS,
  SOURCE_STATUSES,
  type ConfigureContextDto,
  type ProjectConfigDto,
  type ProjectDto,
  type SourceDto,
  type SourceIngestResultDto,
  type WorkspaceDto,
  type YouTubeInspectResultDto
} from "../../shared/types.js";
import type {
  Clock,
  MediaUploadInput,
  MediaUploadPort,
  YouTubeFailureCode,
  YouTubeMetadataPort
} from "../adapters/ports.js";
import { extractYouTubeVideoId } from "../adapters/stubs.js";
import { runInTransaction, type AppDatabase } from "../db/database.js";
import type { AnalyticsService } from "./analytics.js";
import { AppError } from "./errors.js";
import type { LedgerService } from "./ledger.js";
import type { TrialService } from "./trial.js";
import type { WorkspaceService } from "./workspace.js";

const sourceRowSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  user_id: z.string(),
  kind: z.enum(SOURCE_KINDS),
  youtube_url: z.string().nullable(),
  youtube_video_id: z.string().nullable(),
  title: z.string(),
  thumbnail_url: z.string().nullable(),
  duration_sec: z.number(),
  file_path: z.string().nullable(),
  status: z.enum(SOURCE_STATUSES),
  failure_code: z.string().nullable(),
  failure_reason: z.string().nullable(),
  created_at: z.string()
});

const projectRowSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  user_id: z.string(),
  source_id: z.string(),
  title: z.string(),
  is_trial: z.number(),
  status: z.enum(PROJECT_STATUSES),
  expires_at: z.string().nullable(),
  created_at: z.string()
});

const storedConfigSchema = z.object({
  clipType: z.enum(CLIP_TYPES),
  durationMode: z.enum(DURATION_MODES),
  durationMinSec: z.number().int().min(5).max(180),
  durationMaxSec: z.number().int().min(5).max(180),
  aspectRatio: z.enum(ASPECT_RATIOS),
  language: z.string().min(1),
  qualityMode: z.enum(QUALITY_MODES),
  timeframeStartSec: z.number().int().min(0),
  timeframeEndSec: z.number().int().min(0),
  autoHook: z.boolean(),
  smartReframing: z.boolean(),
  aiMusic: z.boolean(),
  captionStyle: z.string().min(1),
  fontFamily: z.string().min(1),
  primaryColor: z.string().min(1),
  accentColor: z.string().min(1),
  splitScreenEnabled: z.boolean(),
  splitScreenPreset: z.string().nullable(),
  splitRatio: z.string().min(1)
});

function toSourceDto(raw: unknown): SourceDto {
  const row = sourceRowSchema.parse(raw);
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    kind: row.kind,
    youtubeUrl: row.youtube_url,
    youtubeVideoId: row.youtube_video_id,
    title: row.title,
    thumbnailUrl: row.thumbnail_url,
    durationSec: row.duration_sec,
    filePath: row.file_path,
    status: row.status,
    failureCode: row.failure_code,
    failureReason: row.failure_reason,
    createdAt: row.created_at
  };
}

function toProjectDto(raw: unknown): ProjectDto {
  const row = projectRowSchema.parse(raw);
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    sourceId: row.source_id,
    title: row.title,
    isTrial: row.is_trial === 1,
    status: row.status,
    expiresAt: row.expires_at,
    isExpired: row.status === "expired",
    createdAt: row.created_at
  };
}

export function buildDefaultConfigFromWorkspace(
  workspace: WorkspaceDto,
  durationSec: number
): ProjectConfigDto {
  return {
    clipType: workspace.defaultClipType,
    durationMode: workspace.durationMode,
    durationMinSec: workspace.durationMinSec,
    durationMaxSec: workspace.durationMaxSec,
    resolvedDurationMinSec: workspace.durationMinSec,
    resolvedDurationMaxSec: workspace.durationMaxSec,
    aspectRatio: workspace.aspectRatio,
    language: workspace.language,
    qualityMode: workspace.qualityMode,
    timeframeStartSec: 0,
    timeframeEndSec: Math.max(0, durationSec),
    autoHook: workspace.autoHook,
    smartReframing: workspace.smartReframing,
    aiMusic: workspace.aiMusic,
    captionStyle: workspace.captionStyle,
    fontFamily: workspace.fontFamily,
    primaryColor: workspace.primaryColor,
    accentColor: workspace.accentColor,
    splitScreenEnabled: workspace.splitScreenEnabled,
    splitScreenPreset: workspace.splitScreenPreset,
    splitRatio: workspace.splitRatio
  };
}

function resolveProjectConfig(
  stored: z.infer<typeof storedConfigSchema>,
  workspace: WorkspaceDto
): ProjectConfigDto {
  const resolvedMin =
    stored.durationMode === "auto" ? workspace.durationMinSec : stored.durationMinSec;
  const resolvedMax =
    stored.durationMode === "auto" ? workspace.durationMaxSec : stored.durationMaxSec;

  return {
    ...stored,
    resolvedDurationMinSec: resolvedMin,
    resolvedDurationMaxSec: resolvedMax
  };
}

function mapYouTubeFailure(code: YouTubeFailureCode): {
  status: number;
  apiCode: string;
  persistFailure: boolean;
} {
  switch (code) {
    case "private":
      return { status: 422, apiCode: "PRIVATE_VIDEO", persistFailure: true };
    case "deleted":
      return { status: 422, apiCode: "DELETED_VIDEO", persistFailure: true };
    case "region_restricted":
      return { status: 422, apiCode: "REGION_RESTRICTED", persistFailure: true };
    case "invalid_url":
      return { status: 400, apiCode: "INVALID_YOUTUBE_URL", persistFailure: false };
  }
}

export interface UpdateProjectConfigInput {
  clipType: (typeof CLIP_TYPES)[number];
  durationMode: (typeof DURATION_MODES)[number];
  durationMinSec?: number;
  durationMaxSec?: number;
  aspectRatio: (typeof ASPECT_RATIOS)[number];
  language: string;
  qualityMode?: (typeof QUALITY_MODES)[number];
  timeframeStartSec: number;
  timeframeEndSec: number;
  autoHook: boolean;
  smartReframing: boolean;
  aiMusic: boolean;
  captionStyle: string;
  fontFamily?: string;
  primaryColor?: string;
  accentColor?: string;
  splitScreenEnabled: boolean;
  splitScreenPreset: string | null;
  splitRatio: string;
}

export class SourceService {
  private readonly db: AppDatabase;
  private readonly clock: Clock;
  private readonly youtubeMetadata: YouTubeMetadataPort;
  private readonly mediaUpload: MediaUploadPort;
  private readonly workspaces: WorkspaceService;
  private readonly ledger: LedgerService;
  private readonly analytics: AnalyticsService;
  private readonly trial: TrialService;

  constructor(
    db: AppDatabase,
    clock: Clock,
    youtubeMetadata: YouTubeMetadataPort,
    mediaUpload: MediaUploadPort,
    workspaces: WorkspaceService,
    ledger: LedgerService,
    analytics: AnalyticsService,
    trial: TrialService
  ) {
    this.db = db;
    this.clock = clock;
    this.youtubeMetadata = youtubeMetadata;
    this.mediaUpload = mediaUpload;
    this.workspaces = workspaces;
    this.ledger = ledger;
    this.analytics = analytics;
    this.trial = trial;
  }

  private resolveWorkspace(userId: string, workspaceId: string): WorkspaceDto {
    const ws = this.workspaces.findByIdForUser(workspaceId, userId);
    if (!ws) {
      throw new AppError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
    }
    return ws;
  }

  private isTrialPlan(userId: string): boolean {
    const row = this.db
      .prepare(`SELECT plan FROM users WHERE id = ?`)
      .get(userId) as { plan: string } | undefined;
    return row?.plan === "free_trial";
  }

  async inspectYouTubeOnly(url: string): Promise<YouTubeInspectResultDto> {
    const trimmed = url.trim();
    const result = await this.youtubeMetadata.inspectUrl(trimmed);
    if (!result.ok) {
      const mapped = mapYouTubeFailure(result.code);
      throw new AppError(mapped.status, mapped.apiCode, result.reason, {
        fallbackAction: "manual_upload",
        youtubeUrl: trimmed,
        youtubeVideoId: extractYouTubeVideoId(trimmed)
      });
    }
    return {
      ok: true,
      videoId: result.videoId,
      title: result.title,
      thumbnailUrl: result.thumbnailUrl,
      durationSec: result.durationSec,
      requiredMinutes: Math.ceil(result.durationSec / 60)
    };
  }

  async ingestYouTube(input: {
    userId: string;
    workspaceId: string;
    url: string;
  }): Promise<SourceIngestResultDto> {
    const workspace = this.resolveWorkspace(input.userId, input.workspaceId);
    const trimmedUrl = input.url.trim();
    const result = await this.youtubeMetadata.inspectUrl(trimmedUrl);
    const nowIso = this.clock.now().toISOString();

    if (!result.ok) {
      const mapped = mapYouTubeFailure(result.code);
      let failedSourceId: string | null = null;
      const videoId = extractYouTubeVideoId(trimmedUrl);

      if (mapped.persistFailure) {
        failedSourceId = randomUUID();
        this.db
          .prepare(
            `INSERT INTO sources (
              id, workspace_id, user_id, kind, youtube_url, youtube_video_id,
              title, thumbnail_url, duration_sec, file_path, status,
              failure_code, failure_reason, created_at
            ) VALUES (?, ?, ?, 'youtube', ?, ?, ?, NULL, 0, NULL, 'error', ?, ?, ?)`
          )
          .run(
            failedSourceId,
            workspace.id,
            input.userId,
            trimmedUrl,
            videoId,
            "Unavailable YouTube Video",
            mapped.apiCode,
            result.reason,
            nowIso
          );
      }

      throw new AppError(mapped.status, mapped.apiCode, result.reason, {
        ...(failedSourceId ? { sourceId: failedSourceId } : {}),
        fallbackAction: "manual_upload",
        youtubeUrl: trimmedUrl,
        youtubeVideoId: videoId
      });
    }

    const sourceId = randomUUID();
    const projectId = randomUUID();
    const isTrial = this.isTrialPlan(input.userId);
    const trialExpiresAt = isTrial ? this.trial.getTrialExpiryForNewSource() : null;
    const defaultConfig = buildDefaultConfigFromWorkspace(workspace, result.durationSec);

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO sources (
            id, workspace_id, user_id, kind, youtube_url, youtube_video_id,
            title, thumbnail_url, duration_sec, file_path, status, retention_expires_at, created_at
          ) VALUES (?, ?, ?, 'youtube', ?, ?, ?, ?, ?, NULL, 'ready', ?, ?)`
        )
        .run(
          sourceId,
          workspace.id,
          input.userId,
          trimmedUrl,
          result.videoId,
          result.title,
          result.thumbnailUrl,
          result.durationSec,
          trialExpiresAt,
          nowIso
        );

      this.db
        .prepare(
          `INSERT INTO projects (
            id, workspace_id, user_id, source_id, title, is_trial, status, config_json, expires_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'configuring', ?, ?, ?)`
        )
        .run(
          projectId,
          workspace.id,
          input.userId,
          sourceId,
          result.title,
          isTrial ? 1 : 0,
          JSON.stringify(defaultConfig),
          trialExpiresAt,
          nowIso
        );
    });

    const source = this.getSourceById(sourceId, input.userId);
    const project = this.getProjectRow(projectId, input.userId);
    const balance = this.ledger.getBalanceSummary(input.userId);
    const costPreview = this.ledger.estimateCost({
      userId: input.userId,
      sourceId: source.id,
      language: defaultConfig.language,
      timeframeStartSec: defaultConfig.timeframeStartSec,
      timeframeEndSec: defaultConfig.timeframeEndSec
    });

    return {
      source,
      project,
      config: defaultConfig,
      costPreview,
      balance
    };
  }

  async ingestUpload(input: {
    userId: string;
    workspaceId: string;
    upload: MediaUploadInput;
  }): Promise<SourceIngestResultDto> {
    const workspace = this.resolveWorkspace(input.userId, input.workspaceId);
    const result = await this.mediaUpload.inspectUpload(input.upload);
    if (!result.ok) {
      throw new AppError(
        422,
        result.code === "unsupported_format" ? "UNSUPPORTED_FORMAT" : "INVALID_FILE",
        result.reason
      );
    }

    const nowIso = this.clock.now().toISOString();
    const sourceId = randomUUID();
    const projectId = randomUUID();
    const isTrial = this.isTrialPlan(input.userId);
    const trialExpiresAt = isTrial ? this.trial.getTrialExpiryForNewSource() : null;
    const defaultConfig = buildDefaultConfigFromWorkspace(workspace, result.durationSec);

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO sources (
            id, workspace_id, user_id, kind, youtube_url, youtube_video_id,
            title, thumbnail_url, duration_sec, file_path, status, retention_expires_at, created_at
          ) VALUES (?, ?, ?, 'upload', NULL, NULL, ?, NULL, ?, ?, 'ready', ?, ?)`
        )
        .run(
          sourceId,
          workspace.id,
          input.userId,
          result.title,
          result.durationSec,
          result.filePath,
          trialExpiresAt,
          nowIso
        );

      this.db
        .prepare(
          `INSERT INTO projects (
            id, workspace_id, user_id, source_id, title, is_trial, status, config_json, expires_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'configuring', ?, ?, ?)`
        )
        .run(
          projectId,
          workspace.id,
          input.userId,
          sourceId,
          result.title,
          isTrial ? 1 : 0,
          JSON.stringify(defaultConfig),
          trialExpiresAt,
          nowIso
        );
    });

    const source = this.getSourceById(sourceId, input.userId);
    const project = this.getProjectRow(projectId, input.userId);
    const balance = this.ledger.getBalanceSummary(input.userId);
    const costPreview = this.ledger.estimateCost({
      userId: input.userId,
      sourceId: source.id,
      language: defaultConfig.language,
      timeframeStartSec: defaultConfig.timeframeStartSec,
      timeframeEndSec: defaultConfig.timeframeEndSec
    });

    return {
      source,
      project,
      config: defaultConfig,
      costPreview,
      balance
    };
  }

  getSourceById(sourceId: string, userId: string): SourceDto {
    const raw = this.db
      .prepare(`SELECT * FROM sources WHERE id = ? AND user_id = ?`)
      .get(sourceId, userId);
    if (!raw) {
      throw new AppError(404, "SOURCE_NOT_FOUND", "Source video not found.");
    }
    return toSourceDto(raw);
  }

  private getProjectRow(projectId: string, userId: string): ProjectDto {
    this.trial.syncExpiry(userId);
    const raw = this.db
      .prepare(`SELECT * FROM projects WHERE id = ? AND user_id = ? AND status != 'deleted'`)
      .get(projectId, userId);
    if (!raw) {
      throw new AppError(404, "PROJECT_NOT_FOUND", "Project not found.");
    }
    return toProjectDto(raw);
  }

  listProjectsForUser(userId: string, workspaceId?: string): ProjectDto[] {
    this.trial.syncExpiry(userId);
    const rows = workspaceId
      ? this.db
          .prepare(
            `SELECT * FROM projects WHERE user_id = ? AND workspace_id = ? AND status != 'deleted' ORDER BY created_at DESC`
          )
          .all(userId, workspaceId)
      : this.db
          .prepare(
            `SELECT * FROM projects WHERE user_id = ? AND status != 'deleted' ORDER BY created_at DESC`
          )
          .all(userId);
    return rows.map(toProjectDto);
  }

  getProjectDetails(projectId: string, userId: string): {
    project: ProjectDto;
    source: SourceDto;
    config: ProjectConfigDto;
    costPreview: ConfigureContextDto["costPreview"];
    balance: ConfigureContextDto["balance"];
  } {
    const project = this.getProjectRow(projectId, userId);
    const source = this.getSourceById(project.sourceId, userId);
    const workspace = this.resolveWorkspace(userId, project.workspaceId);

    const rawConfig = this.db
      .prepare(`SELECT config_json FROM projects WHERE id = ? AND user_id = ?`)
      .get(project.id, userId) as { config_json: string | null } | undefined;

    const config = rawConfig?.config_json
      ? resolveProjectConfig(storedConfigSchema.parse(JSON.parse(rawConfig.config_json)), workspace)
      : buildDefaultConfigFromWorkspace(workspace, source.durationSec);

    const balance = this.ledger.getBalanceSummary(userId);
    const costPreview = this.ledger.estimateCost({
      userId,
      sourceId: source.id,
      language: config.language,
      timeframeStartSec: config.timeframeStartSec,
      timeframeEndSec: config.timeframeEndSec
    });

    return { project, source, config, costPreview, balance };
  }

  getConfigureContext(input: {
    userId: string;
    activeWorkspaceId: string;
    projectId?: string;
    timeframeStartSec?: number;
    timeframeEndSec?: number;
    language?: string;
    trackView?: boolean;
  }): ConfigureContextDto {
    let workspace = this.resolveWorkspace(input.userId, input.activeWorkspaceId);
    let project: ProjectDto | null = null;
    let source: SourceDto | null = null;
    let config: ProjectConfigDto;

    if (input.projectId) {
      const details = this.getProjectDetails(input.projectId, input.userId);
      project = details.project;
      source = details.source;
      workspace = this.resolveWorkspace(input.userId, project.workspaceId);
      config = details.config;
    } else {
      config = buildDefaultConfigFromWorkspace(
        workspace,
        input.timeframeEndSec ?? 0
      );
    }

    const startSec = input.timeframeStartSec ?? config.timeframeStartSec;
    const endSec = input.timeframeEndSec ?? config.timeframeEndSec;
    const lang = input.language ?? config.language;

    const balance = this.ledger.getBalanceSummary(input.userId);
    const costPreview = this.ledger.estimateCost({
      userId: input.userId,
      sourceId: source?.id ?? null,
      language: lang,
      timeframeStartSec: startSec,
      timeframeEndSec: endSec
    });

    if (input.trackView) {
      this.analytics.track({
        userId: input.userId,
        workspaceId: workspace.id,
        projectId: project?.id ?? null,
        eventName: "configure_viewed",
        properties: {
          hasProject: project !== null,
          sourceKind: source?.kind ?? null
        }
      });
    }

    const presets = this.workspaces.listPresets(input.userId, workspace.id);

    return {
      workspace,
      balance,
      project,
      source,
      config,
      costPreview,
      presets
    };
  }

  updateProjectConfig(input: {
    projectId: string;
    userId: string;
    patch: UpdateProjectConfigInput;
  }): {
    project: ProjectDto;
    source: SourceDto;
    config: ProjectConfigDto;
    costPreview: ConfigureContextDto["costPreview"];
    balance: ConfigureContextDto["balance"];
  } {
    this.trial.assertProjectNotExpired(input.projectId, input.userId);
    const project = this.getProjectRow(input.projectId, input.userId);
    const source = this.getSourceById(project.sourceId, input.userId);
    const workspace = this.resolveWorkspace(input.userId, project.workspaceId);

    const isAuto = input.patch.durationMode === "auto";
    const resolvedMin = isAuto
      ? workspace.durationMinSec
      : input.patch.durationMinSec ?? workspace.durationMinSec;
    const resolvedMax = isAuto
      ? workspace.durationMaxSec
      : input.patch.durationMaxSec ?? workspace.durationMaxSec;

    if (resolvedMin < 5 || resolvedMax > 180 || resolvedMin > resolvedMax) {
      throw new AppError(
        400,
        "INVALID_DURATION_RANGE",
        "Clip duration range must be between 5 and 180 seconds, with minimum <= maximum."
      );
    }

    const startSec = Math.floor(input.patch.timeframeStartSec);
    const endSec = Math.floor(input.patch.timeframeEndSec);
    if (startSec < 0 || endSec <= startSec) {
      throw new AppError(
        400,
        "INVALID_TIMEFRAME",
        "Processing timeframe end must be greater than start."
      );
    }
    if (source.durationSec > 0 && endSec > source.durationSec) {
      throw new AppError(
        400,
        "INVALID_TIMEFRAME",
        `Processing timeframe cannot exceed source duration (${source.durationSec}s).`
      );
    }

    const nextConfig: ProjectConfigDto = {
      clipType: input.patch.clipType,
      durationMode: input.patch.durationMode,
      durationMinSec: resolvedMin,
      durationMaxSec: resolvedMax,
      resolvedDurationMinSec: resolvedMin,
      resolvedDurationMaxSec: resolvedMax,
      aspectRatio: input.patch.aspectRatio,
      language: input.patch.language.trim() || workspace.language,
      qualityMode: input.patch.qualityMode ?? workspace.qualityMode,
      timeframeStartSec: startSec,
      timeframeEndSec: endSec,
      autoHook: input.patch.autoHook,
      smartReframing: input.patch.smartReframing,
      aiMusic: input.patch.aiMusic,
      captionStyle: input.patch.captionStyle.trim() || workspace.captionStyle,
      fontFamily: input.patch.fontFamily?.trim() || workspace.fontFamily,
      primaryColor: input.patch.primaryColor?.trim() || workspace.primaryColor,
      accentColor: input.patch.accentColor?.trim() || workspace.accentColor,
      splitScreenEnabled: input.patch.splitScreenEnabled,
      splitScreenPreset: input.patch.splitScreenEnabled
        ? input.patch.splitScreenPreset
        : null,
      splitRatio: input.patch.splitRatio || workspace.splitRatio
    };

    this.db
      .prepare(`UPDATE projects SET config_json = ? WHERE id = ? AND user_id = ?`)
      .run(JSON.stringify(nextConfig), project.id, input.userId);

    const configDiffersFromWorkspace =
      nextConfig.clipType !== workspace.defaultClipType ||
      nextConfig.durationMode !== workspace.durationMode ||
      nextConfig.resolvedDurationMinSec !== workspace.durationMinSec ||
      nextConfig.resolvedDurationMaxSec !== workspace.durationMaxSec ||
      nextConfig.aspectRatio !== workspace.aspectRatio ||
      nextConfig.language !== workspace.language ||
      nextConfig.qualityMode !== workspace.qualityMode ||
      nextConfig.autoHook !== workspace.autoHook ||
      nextConfig.smartReframing !== workspace.smartReframing ||
      nextConfig.aiMusic !== workspace.aiMusic ||
      nextConfig.captionStyle !== workspace.captionStyle ||
      nextConfig.splitScreenEnabled !== workspace.splitScreenEnabled ||
      nextConfig.splitRatio !== workspace.splitRatio;

    if (configDiffersFromWorkspace) {
      this.workspaces.markProjectAltered({
        projectId: project.id,
        userId: input.userId,
        workspaceId: workspace.id
      });
    }

    const balance = this.ledger.getBalanceSummary(input.userId);
    const costPreview = this.ledger.estimateCost({
      userId: input.userId,
      sourceId: source.id,
      language: nextConfig.language,
      timeframeStartSec: nextConfig.timeframeStartSec,
      timeframeEndSec: nextConfig.timeframeEndSec
    });

    return {
      project,
      source,
      config: nextConfig,
      costPreview,
      balance
    };
  }
}
