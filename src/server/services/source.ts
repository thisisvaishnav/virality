import { canSaveBackgroundLayout, readBackgroundLayout } from "../adapters/background-layout.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  defaultFramingTemplate,
  framingTemplateSchema,
  framingTemplatesEqual,
  normalizeFramingTemplate,
  type FramingTemplateV1
} from "../../shared/framing.js";
import {
  PAID_SOURCE_RETENTION_DAYS,
  addDaysIso
} from "../../shared/retention.js";
import {
  ASPECT_RATIOS,
  CLIP_TYPES,
  DURATION_MODES,
  QUALITY_MODES,
  type ConfigureContextDto,
  type ProjectConfigDto,
  type ProjectDto,
  type SourceDto,
  type SourceIngestResultDto,
  type WorkspaceDto,
  type YouTubeInspectResultDto
} from "../../shared/types.js";
import { SOURCE_REFERENCE_FRAME_MAX_BYTES } from "../adapters/ports.js";
import type {
  Clock,
  MediaUploadInput,
  MediaUploadPort,
  SourceFramePort,
  StagedYouTubeIngest,
  YouTubeFailureCode,
  YouTubeMetadataPort,
  YouTubeMetadataResult
} from "../adapters/ports.js";
import { extractYouTubeVideoId } from "../../shared/youtube.js";
import {
  isUuid,
  requirePg,
  runPgTransaction,
  toPgJsonValue,
  type PgSql
} from "../db/pg-client.js";
import { toProjectDto, toSourceDto } from "../db/project-dtos.js";
import type { AnalyticsService } from "./analytics.js";
import { AppError } from "./errors.js";
import type { LedgerService } from "./ledger.js";
import type { TrialService } from "./trial.js";
import type { WorkspaceService } from "./workspace.js";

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
  splitRatio: z.string().min(1),
  framingTemplate: framingTemplateSchema.optional(),
  framingRevision: z.number().int().min(1).optional(),
  captionEnabled: z.boolean().optional(),
  bannerEnabled: z.boolean().optional(),
  requestedClipCount: z.number().int().min(1).max(20).nullable().optional()
});

const countRowSchema = z.object({
  cnt: z.coerce.number()
});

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
    splitRatio: workspace.splitRatio,
    framingTemplate: defaultFramingTemplate("single", workspace.aspectRatio, "off"),
    framingRevision: 1,
    captionEnabled: true,
    bannerEnabled: false,
    requestedClipCount: null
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
  const framingTemplate = stored.framingTemplate
    ? normalizeFramingTemplate(stored.framingTemplate)
    : defaultFramingTemplate("single", stored.aspectRatio, "off");
  const bannerEnabled =
    framingTemplate.layout === "stacked" ? Boolean(stored.bannerEnabled) : false;

  return {
    ...stored,
    resolvedDurationMinSec: resolvedMin,
    resolvedDurationMaxSec: resolvedMax,
    framingTemplate,
    framingRevision: stored.framingRevision ?? 1,
    captionEnabled: stored.captionEnabled ?? true,
    bannerEnabled,
    requestedClipCount: stored.requestedClipCount ?? null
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
    case "metadata_unavailable":
      return { status: 422, apiCode: "YOUTUBE_UNAVAILABLE", persistFailure: false };
    case "provider_access_rejected":
      return { status: 422, apiCode: "YOUTUBE_PROVIDER_ACCESS_REJECTED", persistFailure: false };
    case "provider_temporary_outage":
      return { status: 503, apiCode: "YOUTUBE_PROVIDER_TEMPORARILY_UNAVAILABLE", persistFailure: false };
    case "provider_network_failure":
      return { status: 502, apiCode: "YOUTUBE_PROVIDER_NETWORK_FAILURE", persistFailure: false };
    case "unsupported_video":
      return { status: 422, apiCode: "YOUTUBE_UNSUPPORTED_VIDEO", persistFailure: false };
    case "not_permitted":
      return { status: 403, apiCode: "YOUTUBE_SOURCE_NOT_PERMITTED", persistFailure: false };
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
  framingTemplate?: FramingTemplateV1;
  captionEnabled?: boolean;
  bannerEnabled?: boolean;
  requestedClipCount?: number | null;
}

export class SourceService {
  private readonly pg: PgSql | null;
  private readonly clock: Clock;
  private readonly youtubeMetadata: YouTubeMetadataPort;
  private readonly mediaUpload: MediaUploadPort;
  private readonly workspaces: WorkspaceService;
  private readonly ledger: LedgerService;
  private readonly analytics: AnalyticsService;
  private readonly trial: TrialService;

  constructor(
    pg: PgSql | null,
    clock: Clock,
    youtubeMetadata: YouTubeMetadataPort,
    mediaUpload: MediaUploadPort,
    workspaces: WorkspaceService,
    ledger: LedgerService,
    analytics: AnalyticsService,
    trial: TrialService,
    private readonly stagedYouTube?: StagedYouTubeIngest,
    private readonly sourceFrame?: SourceFramePort
  ) {
    this.pg = pg;
    this.clock = clock;
    this.youtubeMetadata = youtubeMetadata;
    this.mediaUpload = mediaUpload;
    this.workspaces = workspaces;
    this.ledger = ledger;
    this.analytics = analytics;
    this.trial = trial;
  }

  private async resolveWorkspace(
    userId: string,
    workspaceId: string
  ): Promise<WorkspaceDto> {
    const ws = await this.workspaces.findByIdForUser(workspaceId, userId);
    if (!ws) {
      throw new AppError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
    }
    return ws;
  }

  private async inspectYouTubeMetadata(url: string): Promise<YouTubeMetadataResult> {
    if (!this.stagedYouTube) return this.youtubeMetadata.inspectUrl(url);
    let link: URL;
    try {
      link = new URL(url);
    } catch {
      return { ok: false, code: "invalid_url", reason: "Enter a valid HTTPS YouTube link." };
    }
    const publisher = this.stagedYouTube.resolveSourceUrl?.(link);
    const videoId = this.stagedYouTube.resolveSourceUrl ? publisher?.videoId : extractYouTubeVideoId(url);
    if (link.protocol !== "https:" || link.username || link.password ||
        (!publisher && link.port) || !videoId || !/^[a-zA-Z0-9_-]{11}$/u.test(videoId)) {
      return { ok: false, code: "invalid_url", reason: this.stagedYouTube.resolveSourceUrl
        ? "Enter a YouTube link or a supported publisher source URL." : "Enter a valid HTTPS YouTube link." };
    }
    // Public-section discovery distinguishes provider access failures from a denied source grant.
    const canonicalUrl = publisher?.canonicalUrl ?? `https://www.youtube.com/watch?v=${videoId}`;
    let result = this.stagedYouTube.publicSections
      ? await this.stagedYouTube.metadata.inspectUrl(canonicalUrl) : undefined;
    if (result && !result.ok) return result;
    if (!publisher && !(await this.stagedYouTube.permission.isVideoPermitted(videoId))) {
      return { ok: false, code: "not_permitted", reason: "This video isn’t approved for import. Upload the original to continue." };
    }
    // The URL is canonicalized by the configured provider, never used as an arbitrary fetch target.
    result ??= await this.stagedYouTube.metadata.inspectUrl(canonicalUrl);
    if (result.ok && (result.videoId !== videoId || !Number.isSafeInteger(result.durationSec) ||
        result.durationSec <= 0 || result.durationSec > 86_400 || !result.title.trim() ||
        !URL.canParse(result.thumbnailUrl) || new URL(result.thumbnailUrl).protocol !== "https:")) {
      return { ok: false, code: "metadata_unavailable", reason: "The video metadata could not be verified. Upload the original to continue." };
    }
    return result;
  }

  async inspectYouTubeOnly(url: string): Promise<YouTubeInspectResultDto> {
    const trimmed = url.trim();
    const result = await this.inspectYouTubeMetadata(trimmed);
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

  get maxUploadBytes(): number | undefined {
    return this.mediaUpload.maxBytes;
  }

  get maxOriginalUploadBytes(): number | undefined {
    return this.mediaUpload.maxOriginalBytes;
  }

  async exportCapabilities(sourceId: string, userId: string): Promise<{ supports4k: boolean }> {
    const source = await this.getSourceById(sourceId, userId);
    await this.trial.assertSourceNotExpiredOrDeleted(sourceId, userId);
    return { supports4k: source.kind === "youtube" && Boolean(source.youtubeVideoId &&
      await this.youtubeMetadata.supports4k?.(source.youtubeVideoId)) };
  }

  async resolveSourcePreview(
    sourceId: string,
    userId: string
  ): Promise<{ path: string; sizeBytes: number; contentType: string } | null> {
    if (!this.mediaUpload.resolvePreviewPath || !isUuid(sourceId) || !isUuid(userId)) {
      return null;
    }
    const source = await this.getSourceById(sourceId, userId);
    await this.trial.assertSourceNotExpiredOrDeleted(source.id, userId);
    if ((source.kind !== "upload" && !this.youtubeMetadata.acquireMedia) || source.status !== "ready") {
      return null;
    }
    const [row] = await requirePg(this.pg)<Array<{ file_path: string | null }>>`
      SELECT file_path FROM sources
      WHERE id = ${sourceId} AND account_id = ${userId} AND deleted_at IS NULL
      LIMIT 1
    `;
    if (!row?.file_path) return null;
    return this.mediaUpload.resolvePreviewPath(row.file_path);
  }

  async loadReferenceFrame(
    sourceId: string,
    userId: string,
    fraction: 0.12 | 0.36 | 0.6 | 0.84,
    signal: AbortSignal,
    allowsPublisher: () => Promise<boolean>
  ): Promise<{ bytes: Uint8Array; timestampSec: number }> {
    const unsupported = () => new AppError(422, "REFERENCE_FRAME_UNAVAILABLE",
      "A reference frame is unavailable for this source. Try uploading the original video.");
    const source = await this.getSourceById(sourceId, userId);
    await this.trial.assertSourceNotExpiredOrDeleted(sourceId, userId);
    if (!this.sourceFrame || source.status !== "ready" ||
        !Number.isSafeInteger(source.durationSec) || source.durationSec <= 0) throw unsupported();

    const videoId = source.youtubeVideoId;
    const allowsLinkedSource = async () => Boolean(videoId && this.stagedYouTube &&
      (this.stagedYouTube.publicSections === true || await allowsPublisher()) && await this.stagedYouTube.permission.isVideoPermitted(videoId));
    const remoteYouTube = source.kind === "youtube" && !this.youtubeMetadata.acquireMedia;
    if (remoteYouTube && !(await allowsLinkedSource())) throw unsupported();
    if (!remoteYouTube) await this.assertMediaAvailable(sourceId, userId);

    const input = {
      sourceId, accountId: userId, workspaceId: source.workspaceId, durationSec: source.durationSec,
      timestampSec: source.durationSec * fraction, signal
    };
    signal.throwIfAborted();
    const result = await this.sourceFrame(remoteYouTube
      ? { ...input, kind: "youtube", videoId: videoId! }
      : { ...input, kind: "upload" });
    if (!result.ok) {
      if (result.code === "unavailable") throw unsupported();
      throw new AppError(503, "REFERENCE_FRAME_RETRYABLE", "Could not load the reference frame. Try again.");
    }
    const { bytes, timestampSec } = result;
    if (!Number.isFinite(timestampSec) || timestampSec < 0 ||
        timestampSec >= source.durationSec || bytes.length > SOURCE_REFERENCE_FRAME_MAX_BYTES ||
        bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) {
      throw new AppError(503, "REFERENCE_FRAME_RETRYABLE", "Could not load the reference frame. Try again.");
    }
    // Media may expire or linked-source permission may change while a frame is being decoded.
    await this.trial.assertSourceNotExpiredOrDeleted(sourceId, userId);
    if (remoteYouTube && !(await allowsLinkedSource())) throw unsupported();
    if (!remoteYouTube) await this.assertMediaAvailable(sourceId, userId);
    signal.throwIfAborted();
    return result;
  }

  async assertMediaAvailable(sourceId: string, userId: string): Promise<void> {
    if (!this.mediaUpload.exists && !this.stagedYouTube) return;
    const [row] = await requirePg(this.pg)<Array<{ kind: "upload" | "youtube"; file_path: string | null }>>`
      SELECT kind, file_path FROM sources WHERE id = ${sourceId} AND account_id = ${userId}
        AND status = 'ready' AND deleted_at IS NULL
    `;
    const local = row?.kind === "upload" || (row?.kind === "youtube" && Boolean(this.youtubeMetadata.acquireMedia));
    if (!local || (this.mediaUpload.exists &&
        (!row.file_path || !(await this.mediaUpload.exists(row.file_path))))) {
      throw new AppError(422, "SOURCE_MEDIA_UNAVAILABLE", "This source has no available video. Upload the original file to continue.", {
        fallbackAction: "manual_upload"
      });
    }
  }

  // Contact storage only after the source is expired or logically deleted. A
  // locked row prevents a concurrent plan upgrade from restoring purged media.
  async purgeInactiveMedia(sourceId: string | null = null): Promise<void> {
    const remove = this.mediaUpload.remove?.bind(this.mediaUpload);
    if (!remove) return;
    const sql = requirePg(this.pg);
    const rows = await sql<Array<{ id: string }>>`
      SELECT id FROM sources WHERE file_path LIKE 'media:%'
        AND (status = 'deleted' OR (status = 'expired' AND retention_expires_at <= ${this.clock.now().toISOString()}::timestamptz))
        AND (${sourceId}::uuid IS NULL OR id = ${sourceId}::uuid)
      ORDER BY seq LIMIT 100
    `;
    for (const row of rows) {
      await runPgTransaction(sql, async (tx) => {
        const [locked] = await tx<Array<{ file_path: string; status: string }>>`
          SELECT file_path, status FROM sources WHERE id = ${row.id} AND file_path LIKE 'media:%'
            AND (status = 'deleted' OR (status = 'expired' AND retention_expires_at <= ${this.clock.now().toISOString()}::timestamptz)) FOR UPDATE
        `;
        if (!locked) return;
        await remove(locked.file_path);
        await tx`DELETE FROM cached_transcripts WHERE source_id = ${row.id}`;
        await tx`
          UPDATE sources SET file_path = NULL,
            failure_code = CASE WHEN status = 'expired' THEN 'MEDIA_PURGED' ELSE failure_code END
          WHERE id = ${row.id}
        `;
      });
    }
  }

  async ingestYouTube(input: {
    userId: string;
    workspaceId: string;
    url: string;
    signal?: AbortSignal;
  }): Promise<SourceIngestResultDto> {
    if (!isUuid(input.userId)) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const workspace = await this.resolveWorkspace(input.userId, input.workspaceId);
    const trimmedUrl = input.url.trim();
    const result = await this.inspectYouTubeMetadata(trimmedUrl);
    const nowIso = this.clock.now().toISOString();
    const sql = requirePg(this.pg);

    if (!result.ok) {
      const mapped = mapYouTubeFailure(result.code);
      let failedSourceId: string | null = null;
      const videoId = extractYouTubeVideoId(trimmedUrl);

      if (mapped.persistFailure) {
        failedSourceId = randomUUID();
        await sql`
          INSERT INTO sources (
            id, workspace_id, account_id, kind, youtube_url, youtube_video_id,
            title, thumbnail_url, duration_sec, file_path, status,
            failure_code, failure_reason, created_at
          ) VALUES (
            ${failedSourceId},
            ${workspace.id},
            ${input.userId},
            'youtube',
            ${trimmedUrl},
            ${videoId},
            'Unavailable YouTube Video',
            NULL,
            0,
            NULL,
            'error',
            ${mapped.apiCode},
            ${result.reason},
            ${nowIso}
          )
        `;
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
    const isTrial = await this.trial.isTrialUser(input.userId);
    const trialExpiresAt = isTrial ? this.trial.getTrialExpiryForNewSource() : null;
    const paidSourceRetentionAt = isTrial
      ? null
      : addDaysIso(this.clock.now(), PAID_SOURCE_RETENTION_DAYS);
    const sourceRetentionAt = trialExpiresAt ?? paidSourceRetentionAt;
    const acquired = await this.youtubeMetadata.acquireMedia?.(result.videoId, input.signal);
    if (acquired && !acquired.ok) {
      const status = acquired.code === "original_busy" ? 429 : acquired.code === "insufficient_storage" ? 507 : 422;
      throw new AppError(status, "YOUTUBE_IMPORT_FAILED", acquired.reason, { fallbackAction: "manual_upload" });
    }
    const filePath = acquired?.filePath ?? null;
    const durationSec = acquired?.durationSec ?? result.durationSec;
    const defaultConfig = buildDefaultConfigFromWorkspace(workspace, durationSec);

    try {
      if (input.signal?.aborted) throw new AppError(422, "YOUTUBE_IMPORT_CANCELLED", "YouTube import was interrupted. Try again.");
      await this.resolveWorkspace(input.userId, input.workspaceId);
      await runPgTransaction(sql, async (tx) => {
        await tx`
          INSERT INTO sources (
            id, workspace_id, account_id, kind, youtube_url, youtube_video_id,
            title, thumbnail_url, duration_sec, file_path, status, retention_expires_at, created_at
          ) VALUES (
            ${sourceId},
            ${workspace.id},
            ${input.userId},
            'youtube',
            ${trimmedUrl},
            ${result.videoId},
            ${result.title},
            ${result.thumbnailUrl},
            ${durationSec},
            ${filePath},
            'ready',
            ${sourceRetentionAt},
            ${nowIso}
          )
        `;

        await tx`
          INSERT INTO projects (
            id, workspace_id, account_id, source_id, title, is_trial, status, config,
            expires_at, source_retention_expires_at, clip_retention_expires_at, created_at
          ) VALUES (
            ${projectId},
            ${workspace.id},
            ${input.userId},
            ${sourceId},
            ${result.title},
            ${isTrial},
            'configuring',
            ${tx.json(toPgJsonValue(defaultConfig))},
            ${trialExpiresAt},
            ${paidSourceRetentionAt},
            NULL,
            ${nowIso}
          )
        `;
      });
    } catch (error) {
      if (filePath) await this.mediaUpload.remove?.(filePath).catch(() => undefined);
      throw error;
    }

    const source = await this.getSourceById(sourceId, input.userId);
    const project = await this.getProjectRow(projectId, input.userId);
    await this.analytics.track({
      userId: input.userId,
      workspaceId: workspace.id,
      projectId: project.id,
      eventName: "source_loaded",
      properties: {
        sourceKind: source.kind,
        durationSec: source.durationSec
      }
    });
    const balance = await this.ledger.getBalanceSummary(input.userId);
    const costPreview = await this.ledger.estimateCost({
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
    if (!isUuid(input.userId)) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const workspace = await this.resolveWorkspace(input.userId, input.workspaceId);
    const nowIso = this.clock.now().toISOString();
    const sourceId = randomUUID();
    const projectId = randomUUID();
    const isTrial = await this.trial.isTrialUser(input.userId);
    const trialExpiresAt = isTrial ? this.trial.getTrialExpiryForNewSource() : null;
    const paidSourceRetentionAt = isTrial
      ? null
      : addDaysIso(this.clock.now(), PAID_SOURCE_RETENTION_DAYS);
    const sourceRetentionAt = trialExpiresAt ?? paidSourceRetentionAt;
    const sql = requirePg(this.pg);
    const result = await this.mediaUpload.inspectUpload(input.upload);
    if (!result.ok) {
      if (result.code === "original_busy") throw new AppError(429, "ORIGINAL_UPLOAD_BUSY", result.reason);
      if (result.code === "insufficient_storage") throw new AppError(507, "MEDIA_STORAGE_FULL", result.reason);
      throw new AppError(
        422,
        result.code === "unsupported_format" ? "UNSUPPORTED_FORMAT" : "INVALID_FILE",
        result.reason
      );
    }
    const defaultConfig = buildDefaultConfigFromWorkspace(workspace, result.durationSec);

    try {
      if (input.upload.original?.signal.aborted) {
        throw new AppError(422, "INVALID_FILE", "The original upload was interrupted.");
      }
      await runPgTransaction(sql, async (tx) => {
        await tx`
          INSERT INTO sources (
            id, workspace_id, account_id, kind, youtube_url, youtube_video_id,
            title, thumbnail_url, duration_sec, file_path, status, retention_expires_at, created_at
          ) VALUES (
            ${sourceId},
            ${workspace.id},
            ${input.userId},
            'upload',
            NULL,
            NULL,
            ${result.title},
            NULL,
            ${result.durationSec},
            ${result.filePath},
            'ready',
            ${sourceRetentionAt},
            ${nowIso}
          )
        `;

        await tx`
          INSERT INTO projects (
            id, workspace_id, account_id, source_id, title, is_trial, status, config,
            expires_at, source_retention_expires_at, clip_retention_expires_at, created_at
          ) VALUES (
            ${projectId},
            ${workspace.id},
            ${input.userId},
            ${sourceId},
            ${result.title},
            ${isTrial},
            'configuring',
            ${tx.json(toPgJsonValue(defaultConfig))},
            ${trialExpiresAt},
            ${paidSourceRetentionAt},
            NULL,
            ${nowIso}
          )
        `;
      });
    } catch (error) {
      if (result.filePath) await this.mediaUpload.remove?.(result.filePath).catch(() => undefined);
      throw error;
    }

    const source = await this.getSourceById(sourceId, input.userId);
    const project = await this.getProjectRow(projectId, input.userId);
    await this.analytics.track({
      userId: input.userId,
      workspaceId: workspace.id,
      projectId: project.id,
      eventName: "source_loaded",
      properties: {
        sourceKind: source.kind,
        durationSec: source.durationSec
      }
    });
    const balance = await this.ledger.getBalanceSummary(input.userId);
    const costPreview = await this.ledger.estimateCost({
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

  async getSourceById(sourceId: string, userId: string): Promise<SourceDto> {
    if (!isUuid(sourceId) || !isUuid(userId)) {
      throw new AppError(404, "SOURCE_NOT_FOUND", "Source video not found.");
    }
    await this.trial.syncExpiry(userId);
    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT * FROM sources
      WHERE id = ${sourceId} AND account_id = ${userId}
        AND deleted_at IS NULL AND status != 'deleted'
      LIMIT 1
    `;
    if (!rows[0]) {
      throw new AppError(404, "SOURCE_NOT_FOUND", "Source video not found.");
    }
    return toSourceDto(rows[0], this.clock.now().getTime());
  }

  private async getSourceForProjectRow(
    sourceId: string,
    userId: string
  ): Promise<SourceDto> {
    if (!isUuid(sourceId) || !isUuid(userId)) {
      throw new AppError(404, "SOURCE_NOT_FOUND", "Source video not found.");
    }
    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT * FROM sources
      WHERE id = ${sourceId} AND account_id = ${userId}
      LIMIT 1
    `;
    if (!rows[0]) {
      throw new AppError(404, "SOURCE_NOT_FOUND", "Source video not found.");
    }
    return toSourceDto(rows[0], this.clock.now().getTime());
  }

  private async getProjectRow(projectId: string, userId: string): Promise<ProjectDto> {
    if (!isUuid(projectId) || !isUuid(userId)) {
      throw new AppError(404, "PROJECT_NOT_FOUND", "Project not found.");
    }
    await this.trial.syncExpiry(userId);
    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT * FROM projects
      WHERE id = ${projectId} AND account_id = ${userId}
        AND status != 'deleted' AND deleted_at IS NULL
      LIMIT 1
    `;
    if (!rows[0]) {
      throw new AppError(404, "PROJECT_NOT_FOUND", "Project not found.");
    }
    return toProjectDto(rows[0], this.clock.now().getTime());
  }

  async listProjectsForUser(
    userId: string,
    workspaceId?: string
  ): Promise<ProjectDto[]> {
    if (!isUuid(userId)) {
      return [];
    }
    if (workspaceId !== undefined && !isUuid(workspaceId)) {
      return [];
    }
    await this.trial.syncExpiry(userId);
    const sql = requirePg(this.pg);
    const nowMs = this.clock.now().getTime();
    const rows = workspaceId
      ? await sql`
          SELECT * FROM projects
          WHERE account_id = ${userId} AND workspace_id = ${workspaceId}
            AND status != 'deleted' AND deleted_at IS NULL
          ORDER BY created_at DESC, seq DESC
        `
      : await sql`
          SELECT * FROM projects
          WHERE account_id = ${userId}
            AND status != 'deleted' AND deleted_at IS NULL
          ORDER BY created_at DESC, seq DESC
        `;
    return rows.map((row) => toProjectDto(row, nowMs));
  }

  async getProjectAndSource(projectId: string, userId: string): Promise<{ project: ProjectDto; source: SourceDto }> {
    const project = await this.getProjectRow(projectId, userId);
    const source = await this.getSourceForProjectRow(project.sourceId, userId);
    return { project, source };
  }

  async getProjectDetails(
    projectId: string,
    userId: string
  ): Promise<{
    project: ProjectDto;
    source: SourceDto;
    config: ProjectConfigDto;
    costPreview: ConfigureContextDto["costPreview"];
    balance: ConfigureContextDto["balance"];
  }> {
    const { project, source } = await this.getProjectAndSource(projectId, userId);
    const workspace = await this.resolveWorkspace(userId, project.workspaceId);
    const sql = requirePg(this.pg);

    const rawConfigRows = await sql`
      SELECT config FROM projects
      WHERE id = ${project.id} AND account_id = ${userId}
      LIMIT 1
    `;
    const rawConfig = rawConfigRows[0] as { config: unknown } | undefined;
    const unwrappedConfig = rawConfig?.config ? unwrapJson(rawConfig.config) : null;

    const config = unwrappedConfig
      ? resolveProjectConfig(storedConfigSchema.parse(unwrappedConfig), workspace)
      : buildDefaultConfigFromWorkspace(workspace, source.durationSec);

    const balance = await this.ledger.getBalanceSummary(userId);
    const costPreview = await this.ledger.estimateCost({
      userId,
      sourceId: source.id,
      language: config.language,
      timeframeStartSec: config.timeframeStartSec,
      timeframeEndSec: config.timeframeEndSec
    });

    return { project, source, config, costPreview, balance };
  }

  async getConfigureContext(input: {
    userId: string;
    activeWorkspaceId: string;
    projectId?: string;
    timeframeStartSec?: number;
    timeframeEndSec?: number;
    language?: string;
    trackView?: boolean;
  }): Promise<ConfigureContextDto> {
    let workspace = await this.resolveWorkspace(input.userId, input.activeWorkspaceId);
    let project: ProjectDto | null = null;
    let source: SourceDto | null = null;
    let config: ProjectConfigDto;

    if (input.projectId) {
      const details = await this.getProjectDetails(input.projectId, input.userId);
      project = details.project;
      source = details.source;
      workspace = await this.resolveWorkspace(input.userId, project.workspaceId);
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

    const balance = await this.ledger.getBalanceSummary(input.userId);
    const costPreview = await this.ledger.estimateCost({
      userId: input.userId,
      sourceId: source?.id ?? null,
      language: lang,
      timeframeStartSec: startSec,
      timeframeEndSec: endSec
    });

    if (input.trackView) {
      await this.analytics.track({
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

    const presets = await this.workspaces.listPresets(input.userId, workspace.id);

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

  async updateProjectConfig(input: {
    projectId: string;
    userId: string;
    patch: UpdateProjectConfigInput;
  }): Promise<{
    project: ProjectDto;
    source: SourceDto;
    config: ProjectConfigDto;
    costPreview: ConfigureContextDto["costPreview"];
    balance: ConfigureContextDto["balance"];
  }> {
    await this.trial.assertProjectNotExpired(input.projectId, input.userId);
    const project = await this.getProjectRow(input.projectId, input.userId);
    await this.trial.assertSourceNotExpiredOrDeleted(project.sourceId, input.userId);
    const source = await this.getSourceById(project.sourceId, input.userId);
    const workspace = await this.resolveWorkspace(input.userId, project.workspaceId);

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

    const sql = requirePg(this.pg);
    const existingConfigRows = await sql<Array<{ config: unknown }>>`
      SELECT config FROM projects
      WHERE id = ${project.id} AND account_id = ${input.userId}
      LIMIT 1
    `;
    const existingRaw = existingConfigRows[0]?.config ? unwrapJson(existingConfigRows[0].config) : null;
    const existingParsed = existingRaw ? storedConfigSchema.safeParse(existingRaw) : null;
    const previousConfig = existingParsed?.success
      ? resolveProjectConfig(existingParsed.data, workspace)
      : buildDefaultConfigFromWorkspace(workspace, source.durationSec);

    const requestedFraming = input.patch.framingTemplate;
    let nextFramingTemplate: FramingTemplateV1;
    if (requestedFraming !== undefined) {
      const validatedFraming = framingTemplateSchema.safeParse(requestedFraming);
      if (!validatedFraming.success) {
        throw new AppError(
          400,
          "INVALID_FRAMING",
          validatedFraming.error.issues[0]?.message ?? "Invalid framing template.",
          validatedFraming.error.flatten()
        );
      }
      const reference = validatedFraming.data.referenceFrame;
      if (reference && (reference.sourceId !== source.id || reference.timestampSec >= source.durationSec)) {
        throw new AppError(400, "INVALID_REFERENCE_FRAME", "The reference frame must belong to the selected source and be inside its duration.");
      }
      nextFramingTemplate = normalizeFramingTemplate(validatedFraming.data);
    } else {
      nextFramingTemplate =
        previousConfig.framingTemplate ??
        defaultFramingTemplate("single", input.patch.aspectRatio, "off");
    }

    const nextCaptionEnabled =
      input.patch.captionEnabled ?? previousConfig.captionEnabled ?? true;

    const requestedBanner =
      input.patch.bannerEnabled ?? previousConfig.bannerEnabled ?? false;
    if (requestedBanner && nextFramingTemplate.layout !== "stacked") {
      throw new AppError(
        400,
        "INVALID_BANNER",
        "The seam headline banner is only available in Two cams (stacked) mode."
      );
    }
    const nextBannerEnabled =
      nextFramingTemplate.layout === "stacked" ? Boolean(requestedBanner) : false;

    const nextRequestedClipCount =
      input.patch.requestedClipCount !== undefined
        ? input.patch.requestedClipCount
        : (previousConfig.requestedClipCount ?? null);
    if (
      nextRequestedClipCount !== null &&
      (!Number.isInteger(nextRequestedClipCount) ||
        nextRequestedClipCount < 1 ||
        nextRequestedClipCount > 20)
    ) {
      throw new AppError(
        400,
        "INVALID_CLIP_COUNT",
        "Requested clip count must be an integer between 1 and 20."
      );
    }

    const nextCaptionStyle = input.patch.captionStyle.trim() || workspace.captionStyle;
    const nextFontFamily = input.patch.fontFamily?.trim() || workspace.fontFamily;
    const nextPrimaryColor = input.patch.primaryColor?.trim() || workspace.primaryColor;
    const nextAccentColor = input.patch.accentColor?.trim() || workspace.accentColor;

    if (input.patch.splitScreenEnabled &&
      (input.patch.aspectRatio !== "9:16" || nextFramingTemplate.layout === "stacked" ||
        !canSaveBackgroundLayout(input.patch.splitScreenPreset, input.patch.splitRatio))) {
      throw new AppError(400, "INVALID_BACKGROUND_LAYOUT",
        "Choose a supported background loop and ratio with one camera and a 9:16 export.");
    }
    const previousBackground = readBackgroundLayout(previousConfig);
    const nextBackground = readBackgroundLayout(input.patch);
    const backgroundChanged = previousBackground?.preset !== nextBackground?.preset ||
      previousBackground?.ratio !== nextBackground?.ratio;

    const framingChanged =
      backgroundChanged ||
      !framingTemplatesEqual(previousConfig.framingTemplate, nextFramingTemplate, false) ||
      (previousConfig.captionEnabled ?? true) !== nextCaptionEnabled ||
      (previousConfig.bannerEnabled ?? false) !== nextBannerEnabled ||
      previousConfig.captionStyle !== nextCaptionStyle ||
      previousConfig.fontFamily !== nextFontFamily ||
      previousConfig.primaryColor !== nextPrimaryColor ||
      previousConfig.accentColor !== nextAccentColor ||
      previousConfig.aspectRatio !== input.patch.aspectRatio;

    const nextFramingRevision =
      (previousConfig.framingRevision ?? 1) + (framingChanged ? 1 : 0);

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
      captionStyle: nextCaptionStyle,
      fontFamily: nextFontFamily,
      primaryColor: nextPrimaryColor,
      accentColor: nextAccentColor,
      splitScreenEnabled: input.patch.splitScreenEnabled,
      splitScreenPreset: input.patch.splitScreenEnabled
        ? (nextBackground?.preset ?? null)
        : null,
      splitRatio: input.patch.splitRatio || workspace.splitRatio,
      framingTemplate: nextFramingTemplate,
      framingRevision: nextFramingRevision,
      captionEnabled: nextCaptionEnabled,
      bannerEnabled: nextBannerEnabled,
      requestedClipCount: nextRequestedClipCount
    };

    await runPgTransaction(sql, async (tx) => {
      await tx`
        UPDATE projects
        SET config = ${tx.json(toPgJsonValue(nextConfig))}
        WHERE id = ${project.id} AND account_id = ${input.userId}
      `;
      if (framingChanged) {
        // Keep ready MP4s downloadable until the creator explicitly re-renders.
        await tx`
          UPDATE clips
          SET needs_rerender = true
          WHERE project_id = ${project.id} AND deleted_at IS NULL
        `;
      }
    });

    await this.analytics.track({
      userId: input.userId,
      workspaceId: workspace.id,
      projectId: project.id,
      eventName: "framing_saved",
      properties: {
        sourceKind: source.kind,
        layout: nextFramingTemplate.layout,
        tracking: nextFramingTemplate.tracking,
        captionEnabled: nextCaptionEnabled,
        bannerEnabled: nextBannerEnabled,
        requestedClipCount: nextRequestedClipCount,
        framingRevision: nextFramingRevision
      }
    });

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
      nextConfig.splitScreenPreset !== workspace.splitScreenPreset ||
      nextConfig.splitRatio !== workspace.splitRatio;

    if (configDiffersFromWorkspace) {
      await this.workspaces.markProjectAltered({
        projectId: project.id,
        userId: input.userId,
        workspaceId: workspace.id
      });
    }

    const balance = await this.ledger.getBalanceSummary(input.userId);
    const costPreview = await this.ledger.estimateCost({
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

  async deleteSource(
    sourceId: string,
    userId: string
  ): Promise<{
    ok: true;
    deleted: true;
    sourceId: string;
    preservedPublishedPostsCount: number;
  }> {
    if (!isUuid(sourceId) || !isUuid(userId)) {
      throw new AppError(404, "SOURCE_NOT_FOUND", "Source video not found.");
    }
    const sql = requirePg(this.pg);
    const rows = await sql<Array<{ id: string }>>`
      SELECT id FROM sources
      WHERE id = ${sourceId} AND account_id = ${userId}
        AND deleted_at IS NULL AND status != 'deleted'
      LIMIT 1
    `;

    if (!rows[0]) {
      throw new AppError(404, "SOURCE_NOT_FOUND", "Source video not found.");
    }

    const nowIso = this.clock.now().toISOString();
    let preservedPublishedPostsCount = 0;

    await runPgTransaction(sql, async (tx) => {
      const publishedRows = await tx`
        SELECT COUNT(*)::int AS cnt
        FROM publish_jobs pj
        JOIN clips c ON c.id = pj.clip_id
        JOIN projects p ON p.id = c.project_id
        WHERE p.source_id = ${sourceId} AND p.account_id = ${userId} AND pj.status = 'published'
      `;
      preservedPublishedPostsCount = countRowSchema.parse(publishedRows[0]).cnt;

      await tx`
        UPDATE sources
        SET status = 'deleted',
            deleted_at = ${nowIso},
            file_path = CASE WHEN file_path LIKE 'media:%' THEN file_path ELSE NULL END
        WHERE id = ${sourceId} AND account_id = ${userId}
      `;

      await tx`
        DELETE FROM cached_transcripts WHERE source_id = ${sourceId}
      `;
    });

    await this.purgeInactiveMedia(sourceId);
    return {
      ok: true,
      deleted: true,
      sourceId,
      preservedPublishedPostsCount
    };
  }

  async deleteProject(
    projectId: string,
    userId: string
  ): Promise<{
    ok: true;
    deleted: true;
    projectId: string;
    preservedPublishedPostsCount: number;
  }> {
    if (!isUuid(projectId) || !isUuid(userId)) {
      throw new AppError(404, "PROJECT_NOT_FOUND", "Project not found.");
    }
    const sql = requirePg(this.pg);
    const rows = await sql<Array<{ id: string; source_id: string }>>`
      SELECT id, source_id FROM projects
      WHERE id = ${projectId} AND account_id = ${userId}
        AND deleted_at IS NULL AND status != 'deleted'
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) {
      throw new AppError(404, "PROJECT_NOT_FOUND", "Project not found.");
    }

    const nowIso = this.clock.now().toISOString();
    let preservedPublishedPostsCount = 0;

    await runPgTransaction(sql, async (tx) => {
      const publishedRows = await tx`
        SELECT COUNT(*)::int AS cnt
        FROM publish_jobs pj
        JOIN clips c ON c.id = pj.clip_id
        WHERE c.project_id = ${projectId} AND pj.status = 'published'
      `;
      preservedPublishedPostsCount = countRowSchema.parse(publishedRows[0]).cnt;

      // Remove only unpublished draft/scheduled/failed publish_jobs; never delete or alter published posts.
      await tx`
        DELETE FROM publish_jobs
        WHERE status != 'published'
          AND clip_id IN (SELECT id FROM clips WHERE project_id = ${projectId})
      `;

      await tx`
        UPDATE clips
        SET deleted_at = ${nowIso},
            media_bytes = NULL,
            media_url = NULL,
            vtt_content = NULL,
            caption_cues = '[]'::jsonb
        WHERE project_id = ${projectId} AND deleted_at IS NULL
      `;

      await tx`
        DELETE FROM candidate_moments WHERE project_id = ${projectId}
      `;

      await tx`
        DELETE FROM cached_transcripts WHERE source_id = ${row.source_id}
      `;

      await tx`
        UPDATE sources
        SET status = 'deleted',
            deleted_at = ${nowIso},
            file_path = CASE WHEN file_path LIKE 'media:%' THEN file_path ELSE NULL END
        WHERE id = ${row.source_id} AND account_id = ${userId}
      `;

      await tx`
        UPDATE projects
        SET status = 'deleted',
            deleted_at = ${nowIso},
            config = NULL
        WHERE id = ${projectId} AND account_id = ${userId}
      `;
    });

    await this.purgeInactiveMedia(row.source_id);
    return {
      ok: true,
      deleted: true,
      projectId,
      preservedPublishedPostsCount
    };
  }
}
