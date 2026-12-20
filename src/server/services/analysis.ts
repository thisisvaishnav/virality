import { randomUUID } from "node:crypto";
import { z } from "zod";
import { FREE_TRIAL_LIMITS } from "../../shared/plans.js";
import type { FramingTemplateV1 } from "../../shared/framing.js";
import {
  CLIP_TYPE_LABELS,
  FIX_CONFIDENCES,
  QUALITY_MODE_LABELS,
  STRENGTH_LABELS,
  type AnalysisJobDto,
  type CandidateMomentDto,
  type ClipType,
  type ProjectConfigDto,
  type ProjectMomentsResultDto,
  type QualityFramingDto,
  type QualityMode,
  type StrengthLabel,
  type TranscriptCueDto
} from "../../shared/types.js";
import type {
  Clock,
  EmailPort,
  ScoredCandidate,
  TranscriptionScoringPort,
  TranscriptionScoringResult,
  TranscriptInterval,
  YouTubeAudioTranscriptionPort,
  YouTubeCaptionsPort
} from "../adapters/ports.js";
import {
  isUuid,
  requirePg,
  runPgTransaction,
  toPgJsonValue,
  type PgQueryable,
  type PgSql
} from "../db/pg-client.js";
import { toAnalysisJobDto } from "../db/analysis-job-dto.js";
import type { makeAuthorizedYouTubeSourceLookup } from "../adapters/node-source-resolver.js";
import { loadYouTubeTranscript } from "./youtube-transcript.js";
import type { AnalyticsService } from "./analytics.js";
import { AppError } from "./errors.js";
import type { JobBillingMeta, LedgerService } from "./ledger.js";
import type { SourceService, UpdateProjectConfigInput } from "./source.js";
import type { RequestFingerprint, TrialService } from "./trial.js";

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

async function markProjectAlteredPg(
  tx: PgQueryable,
  input: { projectId: string; userId: string; workspaceId: string }
): Promise<void> {
  await tx`
    UPDATE projects
    SET user_altered_run = true
    WHERE id = ${input.projectId} AND account_id = ${input.userId}
  `;
  await tx`
    UPDATE workspaces
    SET unchanged_runs_count = 0,
        auto_generate_suggested_at = CASE
          WHEN auto_generate_enabled = false THEN NULL
          ELSE auto_generate_suggested_at
        END
    WHERE id = ${input.workspaceId} AND account_id = ${input.userId}
  `;
}

const MAX_CANDIDATES_PER_RUN = 20;
const MAX_WEAKER_CANDIDATES = 10;

// Internal numeric thresholds remain hidden from API responses and UI.
const HIDDEN_QUALITY_THRESHOLDS: Record<QualityMode, number> = {
  stricter: 78,
  balanced: 68,
  more_volume: 58
};

const candidateMomentRowSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  job_id: z.string(),
  rank_order: z.number(),
  start_sec: z.number(),
  end_sec: z.number(),
  suggested_start_sec: z.number().nullable(),
  suggested_end_sec: z.number().nullable(),
  auto_fixed: z.boolean(),
  fix_confidence: z.enum(FIX_CONFIDENCES),
  fix_note: z.string().nullable(),
  summary: z.string(),
  one_line_reason: z.string(),
  weak_trait_warning: z.string().nullable(),
  overall_score: z.number(),
  strength_label: z.enum(STRENGTH_LABELS),
  hook_score: z.number(),
  retention_score: z.number(),
  emotion_score: z.number(),
  clarity_score: z.number(),
  trend_score: z.number(),
  is_weaker_candidate: z.boolean(),
  selected: z.boolean(),
  transcript_excerpt: z.string()
});

const transcriptCueSchema = z.object({
  startSec: z.number(),
  endSec: z.number(),
  text: z.string()
});

function toCandidateMomentDto(raw: unknown): CandidateMomentDto {
  const row = candidateMomentRowSchema.parse(raw);
  return {
    id: row.id,
    projectId: row.project_id,
    jobId: row.job_id,
    rankOrder: row.rank_order,
    startSec: row.start_sec,
    endSec: row.end_sec,
    predictedLengthSec: Math.max(0, Math.round(row.end_sec - row.start_sec)),
    suggestedStartSec: row.suggested_start_sec,
    suggestedEndSec: row.suggested_end_sec,
    autoFixed: row.auto_fixed,
    fixConfidence: row.fix_confidence,
    fixNote: row.fix_note,
    summary: row.summary,
    oneLineReason: row.one_line_reason,
    weakTraitWarning: row.weak_trait_warning,
    overallScore: row.overall_score,
    strengthLabel: row.strength_label,
    subScores: {
      hook: row.hook_score,
      retention: row.retention_score,
      emotion: row.emotion_score,
      clarity: row.clarity_score,
      trendRelevance: row.trend_score
    },
    isWeakerCandidate: row.is_weaker_candidate,
    selected: row.selected,
    transcriptExcerpt: row.transcript_excerpt
  };
}

function deriveStrengthLabel(score: number): StrengthLabel {
  if (score >= 80) return "strong";
  if (score >= 65) return "medium";
  return "weak";
}

function deriveWeakTraitWarning(candidate: ScoredCandidate): string | null {
  if (candidate.weakTraitWarning) {
    return candidate.weakTraitWarning;
  }
  const traits: Array<{ name: string; score: number }> = [
    { name: "hook", score: candidate.hookScore },
    { name: "retention", score: candidate.retentionScore },
    { name: "emotion", score: candidate.emotionScore },
    { name: "context", score: candidate.clarityScore },
    { name: "trend fit", score: candidate.trendScore }
  ];
  const strongest = [...traits].sort((a, b) => b.score - a.score)[0]!;
  const weakest = [...traits].sort((a, b) => a.score - b.score)[0]!;
  if (strongest.score >= 75 && weakest.score <= 55) {
    const cap = strongest.name.charAt(0).toUpperCase() + strongest.name.slice(1);
    return `Strong ${cap}, weak ${weakest.name}`;
  }
  return null;
}

function buildZeroResultExplanation(qualityMode: QualityMode, clipType: ClipType): string {
  const modeLabel = QUALITY_MODE_LABELS[qualityMode];
  const typeLabel = CLIP_TYPE_LABELS[clipType];
  return `No moments met the ${modeLabel} quality bar for ${typeLabel} in the selected timeframe. Virality never pads weak segments—inspect weaker candidates below or switch to More volume in Configure.`;
}

function buildFewerResultsExplanation(
  requestedCount: number,
  qualifyingCount: number,
  qualityMode: QualityMode
): string {
  const modeLabel = QUALITY_MODE_LABELS[qualityMode];
  return `You requested up to ${requestedCount} shorts, and ${qualifyingCount} distinct moment${qualifyingCount === 1 ? "" : "s"} cleared the ${modeLabel} quality bar in the selected timeframe. Virality never pads batches with weak or overlapping segments.`;
}

function selectDistinctCandidates(candidates: ScoredCandidate[]): ScoredCandidate[] {
  const selected: ScoredCandidate[] = [];
  for (const candidate of candidates) {
    const overlapsExisting = selected.some((existing) => {
      const overlap = Math.max(
        0,
        Math.min(existing.endSec, candidate.endSec) -
          Math.max(existing.startSec, candidate.startSec)
      );
      if (overlap <= 0) return false;
      const minDur = Math.max(
        1,
        Math.min(existing.endSec - existing.startSec, candidate.endSec - candidate.startSec)
      );
      const union = Math.max(existing.endSec, candidate.endSec) - Math.min(existing.startSec, candidate.startSec);
      const iou = union > 0 ? overlap / union : 0;
      return iou >= 0.65 || overlap / minDur >= 0.8;
    });
    if (!overlapsExisting) {
      selected.push(candidate);
    }
  }
  return selected;
}

function buildQualityFraming(
  config: ProjectConfigDto,
  qualifyingCount: number,
  isTrial: boolean
): QualityFramingDto {
  const maxClipsCeiling = isTrial ? FREE_TRIAL_LIMITS.maxClipsPerRun : MAX_CANDIDATES_PER_RUN;
  const requestedCount =
    config.requestedClipCount !== undefined && config.requestedClipCount !== null
      ? Math.min(config.requestedClipCount, maxClipsCeiling)
      : null;
  const fewerResultsExplanation =
    requestedCount !== null && qualifyingCount > 0 && qualifyingCount < requestedCount
      ? buildFewerResultsExplanation(requestedCount, qualifyingCount, config.qualityMode)
      : null;
  return {
    maxClipsCeiling,
    requestedCount,
    returnedCount: qualifyingCount,
    headline: requestedCount !== null
      ? `Up to ${requestedCount} ${isTrial ? "trial " : ""}shorts requested`
      : isTrial
        ? `Up to ${FREE_TRIAL_LIMITS.maxClipsPerRun} diverse trial clips`
        : "Up to 20 quality clips",
    qualityMode: config.qualityMode,
    clipType: config.clipType,
    zeroResultExplanation:
      qualifyingCount === 0
        ? buildZeroResultExplanation(config.qualityMode, config.clipType)
        : null,
    fewerResultsExplanation,
    scoringNote:
      "Prioritized using hook, retention, emotion, clarity, and trend signals"
  };
}

export interface AnalyzeProjectOverrides {
  clipType?: ClipType;
  qualityMode?: QualityMode;
  timeframeStartSec?: number;
  timeframeEndSec?: number;
  framingTemplate?: FramingTemplateV1;
  captionEnabled?: boolean;
  captionStyle?: string;
  bannerEnabled?: boolean;
  requestedClipCount?: number | null;
}


export interface PreparedAnalysisContext {
  project: ProjectMomentsResultDto["project"];
  source: ProjectMomentsResultDto["source"];
  config: ProjectConfigDto;
  costPreview: Awaited<ReturnType<SourceService["getProjectDetails"]>>["costPreview"];
  queueTier: "agency" | "pro" | "free";
  uncoveredSeconds: number;
  cachedCues: TranscriptCueDto[];
}

interface StagedYouTubeAnalysis {
  resolve: ReturnType<typeof makeAuthorizedYouTubeSourceLookup>;
  captions: YouTubeCaptionsPort;
  audio?: YouTubeAudioTranscriptionPort;
}

export type AnalysisOutput = TranscriptionScoringResult & { newCoverage?: TranscriptInterval[] };

export class AnalysisService {
  private readonly pg: PgSql | null;
  private readonly clock: Clock;
  private readonly transcriptionScoring: TranscriptionScoringPort;
  private readonly sourceService: SourceService;
  private readonly ledger: LedgerService;
  private readonly analytics: AnalyticsService;
  private readonly trial: TrialService;
  private readonly emailPort?: EmailPort;

  constructor(
    pg: PgSql | null,
    clock: Clock,
    transcriptionScoring: TranscriptionScoringPort,
    sourceService: SourceService,
    ledger: LedgerService,
    analytics: AnalyticsService,
    trial: TrialService,
    emailPort?: EmailPort,
    private readonly stagedYouTube?: StagedYouTubeAnalysis
  ) {
    this.pg = pg;
    this.clock = clock;
    this.transcriptionScoring = transcriptionScoring;
    this.sourceService = sourceService;
    this.ledger = ledger;
    this.analytics = analytics;
    this.trial = trial;
    this.emailPort = emailPort;
  }

  async getQueueTierForUser(userId: string): Promise<"agency" | "pro" | "free"> {
    if (!isUuid(userId)) {
      return "free";
    }
    const sql = requirePg(this.pg);
    const rows = await sql<Array<{ plan: string }>>`
      SELECT plan FROM accounts WHERE id = ${userId} LIMIT 1
    `;
    const plan = rows[0]?.plan;
    if (plan === "agency") return "agency";
    if (plan === "pro") return "pro";
    return "free";
  }

  async getCachedCues(sourceId: string, language: string): Promise<TranscriptCueDto[]> {
    if (!isUuid(sourceId)) {
      return [];
    }
    const sql = requirePg(this.pg);
    const rows = await sql<Array<{ cues: unknown }>>`
      SELECT cues
      FROM cached_transcripts
      WHERE source_id = ${sourceId} AND language = ${language}
      ORDER BY covered_start_sec ASC, created_at ASC
    `;

    if (rows.length === 0) {
      return [];
    }
    const seen = new Set<string>();
    const merged: TranscriptCueDto[] = [];
    for (const row of rows) {
      const parsed = z.array(transcriptCueSchema).safeParse(unwrapJson(row.cues));
      if (!parsed.success) continue;
      for (const cue of parsed.data) {
        const key = `${cue.startSec}:${cue.endSec}:${cue.text}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(cue);
        }
      }
    }
    return merged.sort((a, b) => a.startSec - b.startSec);
  }

  usesStagedYouTubeTranscript(sourceKind: PreparedAnalysisContext["source"]["kind"]): boolean {
    return sourceKind === "youtube" && this.stagedYouTube !== undefined;
  }

  usesStagedYouTubeAudio(sourceKind: PreparedAnalysisContext["source"]["kind"]): boolean {
    return sourceKind === "youtube" && this.stagedYouTube?.audio !== undefined;
  }

  get hasStagedYouTubeAudio(): boolean {
    return this.stagedYouTube?.audio !== undefined;
  }

  refreshAnalysisCost(context: PreparedAnalysisContext, tx: PgQueryable) {
    const { language, timeframeStartSec, timeframeEndSec } = context.config;
    return this.ledger.estimateCost({
      userId: context.project.userId, sourceId: context.source.id, language, timeframeStartSec, timeframeEndSec
    }, tx);
  }

  private async requireAuthorizedYouTube(
    details: Pick<PreparedAnalysisContext, "project" | "source">,
    staged: StagedYouTubeAnalysis
  ) {
    const source = await staged.resolve({
      sourceId: details.source.id,
      accountId: details.project.userId,
      workspaceId: details.project.workspaceId
    });
    if (!source) {
      throw new AppError(403, "YOUTUBE_NOT_PERMITTED", "This YouTube source is unavailable or no longer approved. Upload the original file to continue.", {
        fallbackAction: "manual_upload"
      });
    }
    return source;
  }

  async prepareAnalysisContext(input: {
    projectId: string;
    userId: string;
    overrides?: AnalyzeProjectOverrides;
    fingerprint?: RequestFingerprint;
    validateTrial?: boolean;
    reuseActiveTrialAttempt?: boolean;
  }): Promise<PreparedAnalysisContext> {
    if (input.validateTrial !== false) {
      await this.trial.assertProjectNotExpired(input.projectId, input.userId);
    }
    let details = await this.sourceService.getProjectDetails(input.projectId, input.userId);
    await this.trial.assertSourceNotExpiredOrDeleted(details.source.id, input.userId);
    if (details.source.status !== "ready") {
      throw new AppError(
        422,
        "SOURCE_NOT_READY",
        "Source video is not ready for moment analysis."
      );
    }

    const staged = details.source.kind === "youtube" ? this.stagedYouTube : undefined;
    if (staged) await this.requireAuthorizedYouTube(details, staged);
    else await this.sourceService.assertMediaAvailable(details.source.id, input.userId);

    const effectiveStartSec =
      input.overrides?.timeframeStartSec ?? details.config.timeframeStartSec;
    const effectiveEndSec =
      input.overrides?.timeframeEndSec ?? details.config.timeframeEndSec;
    const effectiveDurationSec = Math.max(0, effectiveEndSec - effectiveStartSec);

    if (input.validateTrial !== false) {
      try {
        await this.trial.assertTrialAnalysisEligible({
          userId: input.userId,
          selectedDurationSec: effectiveDurationSec,
          fingerprint: input.fingerprint,
          allowUsedAttempt: input.reuseActiveTrialAttempt && this.usesStagedYouTubeAudio(details.source.kind)
        });
      } catch (err) {
        if (err instanceof AppError && err.code === "TRIAL_SOURCE_CAP_EXCEEDED") {
          const capCostPreview = await this.ledger.estimateCost({
            userId: input.userId,
            sourceId: details.source.id,
            language: details.config.language,
            timeframeStartSec: effectiveStartSec,
            timeframeEndSec: effectiveEndSec
          });
          throw new AppError(err.status, err.code, err.message, {
            ...(typeof err.details === "object" && err.details !== null ? err.details : {}),
            costPreview: capCostPreview,
            options: capCostPreview.outOfMinutes
          });
        }
        throw err;
      }
    }

    if (input.overrides) {
      const mergedPatch: UpdateProjectConfigInput = {
        clipType: input.overrides.clipType ?? details.config.clipType,
        durationMode: details.config.durationMode,
        durationMinSec: details.config.durationMinSec,
        durationMaxSec: details.config.durationMaxSec,
        aspectRatio: details.config.aspectRatio,
        language: details.config.language,
        qualityMode: input.overrides.qualityMode ?? details.config.qualityMode,
        timeframeStartSec:
          input.overrides.timeframeStartSec ?? details.config.timeframeStartSec,
        timeframeEndSec:
          input.overrides.timeframeEndSec ?? details.config.timeframeEndSec,
        autoHook: details.config.autoHook,
        smartReframing: details.config.smartReframing,
        aiMusic: details.config.aiMusic,
        captionStyle: input.overrides.captionStyle ?? details.config.captionStyle,
        fontFamily: details.config.fontFamily,
        primaryColor: details.config.primaryColor,
        accentColor: details.config.accentColor,
        splitScreenEnabled: details.config.splitScreenEnabled,
        splitScreenPreset: details.config.splitScreenPreset,
        splitRatio: details.config.splitRatio,
        framingTemplate: input.overrides.framingTemplate ?? details.config.framingTemplate,
        captionEnabled: input.overrides.captionEnabled ?? details.config.captionEnabled,
        bannerEnabled: input.overrides.bannerEnabled ?? details.config.bannerEnabled,
        requestedClipCount:
          input.overrides.requestedClipCount !== undefined
            ? input.overrides.requestedClipCount
            : details.config.requestedClipCount
      };
      await this.sourceService.updateProjectConfig({
        projectId: input.projectId,
        userId: input.userId,
        patch: mergedPatch
      });
      details = await this.sourceService.getProjectDetails(input.projectId, input.userId);
    }

    if (input.validateTrial !== false) {
      await this.trial.assertAiMusicAllowed({
        userId: input.userId,
        aiMusic: details.config.aiMusic
      });
    }

    const uncoveredSeconds = await this.ledger.getUncoveredSeconds(
      details.source.id,
      details.config.language,
      details.config.timeframeStartSec,
      details.config.timeframeEndSec
    );
    const queueTier = await this.getQueueTierForUser(input.userId);
    const cachedCues =
      !staged && uncoveredSeconds === 0
        ? await this.getCachedCues(details.source.id, details.config.language)
        : [];

    return {
      project: details.project,
      source: details.source,
      config: details.config,
      costPreview: details.costPreview,
      queueTier,
      uncoveredSeconds,
      cachedCues
    };
  }

  assertWithinBalance(costPreview: PreparedAnalysisContext["costPreview"]): void {
    if (costPreview.exceedsBalance || costPreview.exceedsTrialCap) {
      const code =
        costPreview.exceedsTrialCap && !costPreview.exceedsBalance
          ? "TRIAL_CAP_EXCEEDED"
          : "OUT_OF_MINUTES";
      const message = costPreview.exceedsTrialCap
        ? "Selected timeframe exceeds the 10-minute Free Trial source cap. Trim the timeframe or upgrade to Pro."
        : "Selected timeframe exceeds your remaining minute balance. Trim the timeframe, buy a top-up pack, or upgrade.";
      throw new AppError(402, code, message, {
        costPreview,
        options: costPreview.outOfMinutes
      });
    }
  }

  async reserveMinutesForJob(
    userId: string,
    jobId: string,
    billedMinutes: number,
    tx?: PgQueryable
  ): Promise<JobBillingMeta> {
    return this.ledger.reserveForJob({ userId, jobId, minutes: billedMinutes, tx });
  }

  async settleMinutesForJob(
    userId: string,
    jobId: string,
    billedMinutes: number,
    billingMeta: JobBillingMeta,
    tx?: PgQueryable
  ): Promise<void> {
    if (billedMinutes > 0) {
      await this.ledger.settleJob({
        userId,
        jobId,
        reservedMinutes: billedMinutes,
        settledMinutes: billedMinutes,
        billingMeta,
        tx
      });
    }
  }

  async refundMinutesForJob(
    userId: string,
    jobId: string,
    billedMinutes: number,
    billingMeta: JobBillingMeta,
    reason: string,
    tx?: PgQueryable
  ): Promise<void> {
    if (billedMinutes > 0) {
      await this.ledger.refundJob({
        userId,
        jobId,
        minutes: billedMinutes,
        billingMeta,
        reason,
        tx
      });
    }
  }

  async executeTranscriptionScoring(
    context: PreparedAnalysisContext,
    signal?: AbortSignal,
    onProgress?: (fraction: number) => Promise<void>
  ): Promise<AnalysisOutput> {
    const staged = context.source.kind === "youtube" ? this.stagedYouTube : undefined;
    let youtubeTranscript: { durationSec: number; cues: TranscriptCueDto[] } | undefined;
    let newCoverage: TranscriptInterval[] | undefined;
    if (staged) {
      signal?.throwIfAborted();
      const source = await this.requireAuthorizedYouTube(context, staged);
      const { language, timeframeStartSec: startSec, timeframeEndSec: endSec } = context.config;
      if (startSec < 0 || endSec <= startSec || endSec > source.durationSec) {
        throw new AppError(422, "INVALID_TIMEFRAME", "The selected time range is outside the source video.");
      }
      const sql = requirePg(this.pg);
      const rows = await sql<Array<{ start_sec: number; end_sec: number; cues: unknown }>>`
        SELECT covered_start_sec AS start_sec, covered_end_sec AS end_sec, cues
        FROM cached_transcripts
        WHERE source_id = ${context.source.id} AND language = ${language}
          AND covered_start_sec < ${endSec} AND covered_end_sec > ${startSec}
        ORDER BY covered_start_sec, covered_end_sec, created_at, id
      `;
      const audio = staged.audio;
      const transcript = await loadYouTubeTranscript({
        source, language, window: { startSec, endSec }, signal, captions: staged.captions,
        transcribeMissing: audio ? async (windows) => {
          await this.requireAuthorizedYouTube(context, staged);
          return audio.transcribe({ source, sourceId: context.source.id, language, windows, signal, onProgress });
        } : undefined,
        cachedIntervals: rows.map(row => ({ startSec: row.start_sec, endSec: row.end_sec, cues: unwrapJson(row.cues) }))
      });
      if (transcript.missingIntervals.length) {
        throw new AppError(422, "YOUTUBE_TRANSCRIPT_INCOMPLETE", audio
          ? "No usable audio-only track is available for the missing captions. Upload the original file to continue."
          : "Captions do not cover the selected time range. Upload the original file to continue.", {
          missingIntervals: transcript.missingIntervals,
          fallbackAction: "manual_upload"
        });
      }
      youtubeTranscript = { durationSec: source.durationSec, cues: transcript.cues };
      newCoverage = transcript.additions;
    }

    const result = await this.transcriptionScoring.analyze({
      sourceId: context.source.id,
      accountId: context.project.userId,
      workspaceId: context.project.workspaceId,
      youtubeVideoId: context.source.youtubeVideoId,
      title: context.source.title,
      timeframeStartSec: context.config.timeframeStartSec,
      timeframeEndSec: context.config.timeframeEndSec,
      clipType: context.config.clipType,
      qualityMode: context.config.qualityMode,
      language: context.config.language,
      durationMode: context.config.durationMode,
      durationMinSec: context.config.resolvedDurationMinSec,
      durationMaxSec: context.config.resolvedDurationMaxSec,
      signal,
      onProgress,
      cachedCues: context.cachedCues.length > 0 ? context.cachedCues : undefined,
      youtubeTranscript
    });
    return newCoverage ? { ...result, newCoverage } : result;
  }

  async consumeTrialAttemptForContext(
    context: PreparedAnalysisContext,
    fingerprint?: RequestFingerprint,
    tx?: PgQueryable,
    requireUnused = false
  ): Promise<void> {
    await this.trial.consumeTrialAttempt({
      userId: context.project.userId,
      projectId: context.project.id,
      sourceId: context.source.id,
      fingerprint, requireUnused
    }, tx);
  }

  async filterAndRankCandidates(
    analysisOutput: TranscriptionScoringResult,
    qualityMode: QualityMode,
    userId?: string,
    requestedClipCount?: number | null
  ): Promise<{ qualifying: ScoredCandidate[]; weaker: ScoredCandidate[] }> {
    const threshold = HIDDEN_QUALITY_THRESHOLDS[qualityMode];
    const sortedAll = [...analysisOutput.candidates].sort((a, b) => {
      if (b.overallScore !== a.overallScore) {
        return b.overallScore - a.overallScore;
      }
      return a.startSec - b.startSec;
    });

    const isTrial = userId ? await this.trial.isTrialUser(userId) : false;
    const planCap = isTrial ? FREE_TRIAL_LIMITS.maxClipsPerRun : MAX_CANDIDATES_PER_RUN;
    const limit =
      requestedClipCount !== undefined && requestedClipCount !== null
        ? Math.max(1, Math.min(planCap, requestedClipCount))
        : planCap;

    const filteredQualifying = sortedAll.filter(
      (c) => !c.isWeakerCandidate && c.overallScore >= threshold
    );
    const qualifying = isTrial
      ? this.trial.selectDiverseTrialCandidates(filteredQualifying).slice(0, limit)
      : selectDistinctCandidates(filteredQualifying).slice(0, limit);

    const weaker =
      qualifying.length === 0
        ? sortedAll
            .filter((c) => c.isWeakerCandidate || c.overallScore < threshold)
            .slice(0, MAX_WEAKER_CANDIDATES)
        : [];

    return { qualifying, weaker };
  }

  async persistCandidatesAndCache(
    input: {
      jobId: string;
      context: PreparedAnalysisContext;
      analysisOutput: AnalysisOutput;
      qualifying: ScoredCandidate[];
      weaker: ScoredCandidate[];
      nowIso: string;
    },
    tx: PgQueryable
  ): Promise<void> {
    const { jobId, context, analysisOutput, qualifying, weaker, nowIso } = input;

    // Deletion and expiry must win over a media result produced while the job was in flight.
    const [activeSource] = await tx<Array<{ id: string }>>`
      SELECT id FROM sources WHERE id = ${context.source.id} AND account_id = ${context.project.userId}
        AND workspace_id = ${context.project.workspaceId} AND status = 'ready' AND deleted_at IS NULL
        AND (retention_expires_at IS NULL OR retention_expires_at > ${nowIso}::timestamptz)
      FOR UPDATE
    `;
    const [activeProject] = await tx<Array<{ id: string }>>`
      SELECT id FROM projects WHERE id = ${context.project.id} AND account_id = ${context.project.userId}
        AND workspace_id = ${context.project.workspaceId} AND source_id = ${context.source.id} AND status NOT IN ('expired', 'deleted') AND deleted_at IS NULL
        AND (expires_at IS NULL OR expires_at > ${nowIso}::timestamptz)
      FOR UPDATE
    `;
    if (!activeSource || !activeProject) {
      throw new AppError(410, "SOURCE_MEDIA_UNAVAILABLE", "The source or project is no longer available.");
    }

    const persistCandidate = async (
      candidate: ScoredCandidate,
      rankOrder: number,
      isWeaker: boolean
    ) => {
      const clampedScore = Math.max(0, Math.min(100, Math.round(candidate.overallScore)));
      const fixConfidence = candidate.fixConfidence;
      const autoFixed = fixConfidence === "high" ? true : candidate.autoFixed;
      const suggestedStart =
        fixConfidence === "low" ? candidate.suggestedStartSec : null;
      const suggestedEnd =
        fixConfidence === "low" ? candidate.suggestedEndSec : null;

      await tx`
        INSERT INTO candidate_moments (
          id, project_id, job_id, rank_order, start_sec, end_sec,
          suggested_start_sec, suggested_end_sec, auto_fixed, fix_confidence, fix_note,
          summary, one_line_reason, weak_trait_warning, overall_score, strength_label,
          hook_score, retention_score, emotion_score, clarity_score, trend_score,
          is_weaker_candidate, selected, transcript_excerpt
        ) VALUES (
          ${randomUUID()},
          ${context.project.id},
          ${jobId},
          ${rankOrder},
          ${candidate.startSec},
          ${candidate.endSec},
          ${suggestedStart},
          ${suggestedEnd},
          ${autoFixed},
          ${fixConfidence},
          ${candidate.fixNote},
          ${candidate.summary},
          ${candidate.oneLineReason},
          ${deriveWeakTraitWarning(candidate)},
          ${clampedScore},
          ${candidate.strengthLabel || deriveStrengthLabel(clampedScore)},
          ${Math.round(candidate.hookScore)},
          ${Math.round(candidate.retentionScore)},
          ${Math.round(candidate.emotionScore)},
          ${Math.round(candidate.clarityScore)},
          ${Math.round(candidate.trendScore)},
          ${isWeaker},
          ${!isWeaker},
          ${candidate.transcriptExcerpt}
        )
      `;
    };

    for (let idx = 0; idx < qualifying.length; idx++) {
      await persistCandidate(qualifying[idx]!, idx + 1, false);
    }
    for (let idx = 0; idx < weaker.length; idx++) {
      await persistCandidate(weaker[idx]!, idx + 1, true);
    }

    const coverage = analysisOutput.newCoverage ?? (
      context.uncoveredSeconds > 0 && analysisOutput.cues.length > 0
        ? [{ startSec: context.config.timeframeStartSec, endSec: context.config.timeframeEndSec, cues: analysisOutput.cues }]
        : []
    );
    for (const interval of coverage) {
      await tx`
        INSERT INTO cached_transcripts (
          id, source_id, language, covered_start_sec, covered_end_sec, cues, created_at
        ) VALUES (
          ${randomUUID()},
          ${context.source.id},
          ${context.config.language},
          ${interval.startSec},
          ${interval.endSec},
          ${tx.json(toPgJsonValue(interval.cues))},
          ${nowIso}
        )
      `;
    }

    await tx`
      UPDATE projects
      SET status = 'needs_review'
      WHERE id = ${context.project.id} AND account_id = ${context.project.userId}
    `;
  }

  private async trackFirstStrongMomentSeenIfNeeded(input: {
    userId: string;
    workspaceId: string;
    projectId: string;
    jobId: string;
    strongCount: number;
  }): Promise<void> {
    if (input.strongCount <= 0 || !isUuid(input.projectId)) {
      return;
    }
    const sql = requirePg(this.pg);
    const existing = await sql`
      SELECT 1 FROM analytics_events
      WHERE project_id = ${input.projectId} AND event_name = 'first_strong_moment_seen'
      LIMIT 1
    `;
    if (existing[0]) {
      return;
    }
    await this.analytics.track({
      userId: input.userId,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      eventName: "first_strong_moment_seen",
      properties: {
        jobId: input.jobId,
        strongCount: input.strongCount
      }
    });
  }

  async restoreTrialAttemptOnFailure(input: {
    userId: string;
    projectId: string;
    sourceId: string;
  }): Promise<void> {
    await this.trial.restoreTrialAttemptOnFailure(input);
  }

  async notifyJobCompleted(input: {
    jobId: string;
    context: PreparedAnalysisContext;
    qualifying: ScoredCandidate[];
  }): Promise<void> {
    const { context, qualifying } = input;

    if (this.emailPort && isUuid(context.project.userId)) {
      const sql = requirePg(this.pg);
      const userRows = await sql<Array<{ email: string }>>`
        SELECT owner_email AS email FROM accounts WHERE id = ${context.project.userId} LIMIT 1
      `;
      if (userRows[0]?.email) {
        await this.emailPort.sendJobCompleteEmail({
          to: userRows[0].email,
          projectId: context.project.id,
          projectTitle: context.project.title,
          projectUrl: `/dashboard/projects/${context.project.id}`,
          clipCount: qualifying.length
        });
      }
    }
  }

  /**
   * Runs moment analysis synchronously for a project and persists an analysis job plus
   * filtered, ranked candidate moments (strictly <= 20, never padded).
   * Enforces out-of-minutes safety, reserves minutes up front, settles on success,
   * and refunds automatically on Virality-caused failures.
   */
  async analyzeProject(input: {
    projectId: string;
    userId: string;
    overrides?: AnalyzeProjectOverrides;
    fingerprint?: RequestFingerprint;
  }): Promise<ProjectMomentsResultDto> {
    const context = await this.prepareAnalysisContext(input);
    const { project, config, costPreview, queueTier } = context;
    const sql = requirePg(this.pg);

    this.assertWithinBalance(costPreview);

    const jobId = randomUUID();
    const billingMeta = await runPgTransaction(sql, (tx) =>
      this.reserveMinutesForJob(input.userId, jobId, costPreview.billedMinutes, tx)
    );
    await this.consumeTrialAttemptForContext(context, input.fingerprint);
    await this.analytics.track({
      userId: input.userId,
      workspaceId: project.workspaceId,
      projectId: project.id,
      eventName: "generation_started",
      properties: {
        sourceKind: context.source.kind,
        layout: config.framingTemplate?.layout ?? "single",
        tracking: config.framingTemplate?.tracking ?? "off",
        captionEnabled: config.captionEnabled ?? true,
        bannerEnabled: config.bannerEnabled ?? false,
        requestedCount: config.requestedClipCount ?? null,
        clipType: config.clipType,
        qualityMode: config.qualityMode,
        billedMinutes: costPreview.billedMinutes,
        reusedMinutes: costPreview.reusedMinutes
      }
    });

    let analysisOutput: AnalysisOutput;
    try {
      analysisOutput = await this.executeTranscriptionScoring(context);
    } catch (err) {
      const failIso = this.clock.now().toISOString();
      const failureMessage =
        err instanceof Error ? err.message : "Processing failed unexpectedly.";

      await runPgTransaction(sql, async (tx) => {
        await tx`
          INSERT INTO analysis_jobs (
            id, project_id, workspace_id, account_id, config,
            timeframe_start_sec, timeframe_end_sec, reused_minutes, billed_minutes,
            reserved_minutes, settled_minutes, billing_meta, status, friendly_stage,
            technical_detail, progress_pct, queue_tier, queue_position, eta_seconds,
            is_congested, failure_reason, started_at, completed_at, created_at
          ) VALUES (
            ${jobId},
            ${project.id},
            ${project.workspaceId},
            ${input.userId},
            ${tx.json(toPgJsonValue(config))},
            ${config.timeframeStartSec},
            ${config.timeframeEndSec},
            ${costPreview.reusedMinutes},
            ${costPreview.billedMinutes},
            ${costPreview.billedMinutes},
            0,
            ${tx.json(toPgJsonValue(billingMeta))},
            'failed',
            'Processing failed',
            ${failureMessage},
            0,
            ${queueTier},
            0,
            0,
            false,
            ${failureMessage},
            ${failIso},
            ${failIso},
            ${failIso}
          )
        `;

        await this.refundMinutesForJob(
          input.userId,
          jobId,
          costPreview.billedMinutes,
          billingMeta,
          "Automatic refund after Virality processing failure",
          tx
        );
      });

      await this.trial.restoreTrialAttemptOnFailure({
        userId: input.userId,
        projectId: project.id,
        sourceId: context.source.id
      });

      await this.analytics.track({
        userId: input.userId,
        workspaceId: project.workspaceId,
        projectId: project.id,
        eventName: "processing_failed",
        properties: {
          jobId,
          stage: "analysis",
          refundedMinutes: costPreview.billedMinutes,
          reason: failureMessage
        }
      });

      const transcriptDetails = err instanceof AppError && err.code === "YOUTUBE_TRANSCRIPT_INCOMPLETE"
        ? err.details : undefined;
      throw new AppError(500, "ANALYSIS_FAILED", failureMessage, {
        ...(typeof transcriptDetails === "object" && transcriptDetails !== null ? transcriptDetails : {}),
        jobId,
        refundedMinutes: costPreview.billedMinutes
      });
    }

    const { qualifying, weaker } = await this.filterAndRankCandidates(
      analysisOutput,
      config.qualityMode,
      input.userId,
      config.requestedClipCount
    );

    const nowIso = this.clock.now().toISOString();

    try {
      await runPgTransaction(sql, async (tx) => {
        await tx`
          INSERT INTO analysis_jobs (
            id, project_id, workspace_id, account_id, config,
            timeframe_start_sec, timeframe_end_sec, reused_minutes, billed_minutes,
            reserved_minutes, settled_minutes, billing_meta, status, friendly_stage,
            technical_detail, progress_pct, queue_tier, queue_position, eta_seconds,
            is_congested, started_at, completed_at, created_at
          ) VALUES (
            ${jobId},
            ${project.id},
            ${project.workspaceId},
            ${input.userId},
            ${tx.json(toPgJsonValue(config))},
            ${config.timeframeStartSec},
            ${config.timeframeEndSec},
            ${costPreview.reusedMinutes},
            ${costPreview.billedMinutes},
            ${costPreview.billedMinutes},
            ${costPreview.billedMinutes},
            ${tx.json(toPgJsonValue(billingMeta))},
            'completed',
            'Moments ready',
            ${`ClipType=${config.clipType}; Quality=${config.qualityMode}; Candidates=${qualifying.length}`},
            100,
            ${queueTier},
            0,
            0,
            false,
            ${nowIso},
            ${nowIso},
            ${nowIso}
          )
        `;

        await this.settleMinutesForJob(
          input.userId,
          jobId,
          costPreview.billedMinutes,
          billingMeta,
          tx
        );

        await this.persistCandidatesAndCache(
          {
            jobId,
            context,
            analysisOutput,
            qualifying,
            weaker,
            nowIso
          },
          tx
        );
      });
    } catch (error) {
      if (error instanceof AppError && error.code === "SOURCE_MEDIA_UNAVAILABLE") {
        await runPgTransaction(sql, (tx) =>
          this.refundMinutesForJob(input.userId, jobId, costPreview.billedMinutes, billingMeta, "Source expired or was deleted before results were stored", tx)
        );
        await this.restoreTrialAttemptOnFailure({
          userId: input.userId, projectId: project.id, sourceId: context.source.id
        });
      }
      throw error;
    }

    await this.notifyJobCompleted({ jobId, context, qualifying });

    return await this.getProjectMoments(input.projectId, input.userId);
  }

  async getProjectMoments(
    projectId: string,
    userId: string,
    selectedJobId?: string
  ): Promise<ProjectMomentsResultDto> {
    const details = await this.sourceService.getProjectDetails(projectId, userId);
    if (details.source.kind === "youtube" && this.stagedYouTube) {
      await this.requireAuthorizedYouTube(details, this.stagedYouTube);
    }
    const sql = requirePg(this.pg);

    const jobRows = await sql`
      SELECT * FROM analysis_jobs
      WHERE project_id = ${projectId} AND account_id = ${userId}
        AND (${selectedJobId ?? null}::uuid IS NULL OR id = ${selectedJobId ?? null}::uuid)
      ORDER BY created_at DESC, seq DESC
      LIMIT 1
    `;
    const job = jobRows[0] ? toAnalysisJobDto(jobRows[0]) : null;

    const allMoments = job
      ? (
          await sql`
            SELECT * FROM candidate_moments
            WHERE project_id = ${projectId} AND job_id = ${job.id}
            ORDER BY is_weaker_candidate ASC, rank_order ASC
          `
        ).map(toCandidateMomentDto)
      : [];

    const isTrial = await this.trial.isTrialUser(userId);
    const clipLimit = isTrial ? FREE_TRIAL_LIMITS.maxClipsPerRun : MAX_CANDIDATES_PER_RUN;
    const moments = allMoments
      .filter((m) => !m.isWeakerCandidate)
      .slice(0, clipLimit);
    const weakerMoments =
      moments.length === 0
        ? allMoments.filter((m) => m.isWeakerCandidate)
        : [];

    const cues = await this.getCachedCues(details.source.id, details.config.language);

    if (job && job.status === "completed") {
      const strongCount = moments.filter((m) => m.strengthLabel === "strong").length;
      await this.trackFirstStrongMomentSeenIfNeeded({
        userId,
        workspaceId: details.project.workspaceId,
        projectId,
        jobId: job.id,
        strongCount
      });
      const existingShown = await sql`
        SELECT 1 FROM analytics_events
        WHERE project_id = ${projectId} AND event_name = 'candidates_shown'
          AND properties->>'jobId' = ${job.id}
        LIMIT 1
      `;
      if (!existingShown[0]) {
        await this.analytics.track({
          userId,
          workspaceId: details.project.workspaceId,
          projectId,
          eventName: "candidates_shown",
          properties: {
            jobId: job.id,
            sourceKind: details.source.kind,
            layout: details.config.framingTemplate?.layout ?? "single",
            requestedCount: details.config.requestedClipCount ?? null,
            returnedCount: moments.length
          }
        });
      }
    }

    const rerenderRows = await sql<Array<{ cnt: number }>>`
      SELECT COUNT(*)::int AS cnt FROM clips
      WHERE project_id = ${projectId} AND deleted_at IS NULL AND needs_rerender = true
    `;
    const needsRerenderCount = Number(rerenderRows[0]?.cnt ?? 0);

    return {
      projectFramingRevision: details.config.framingRevision ?? 1,
      needsRerenderCount,
      project: details.project,
      source: details.source,
      config: details.config,
      job,
      moments,
      weakerMoments,
      qualityFraming: job
        ? buildQualityFraming(details.config, moments.length, isTrial)
        : {
            maxClipsCeiling: clipLimit,
            requestedCount: details.config.requestedClipCount ?? null,
            returnedCount: 0,
            headline: isTrial ? `Up to ${FREE_TRIAL_LIMITS.maxClipsPerRun} diverse trial clips` : "Up to 20 quality clips",
            qualityMode: details.config.qualityMode,
            clipType: details.config.clipType,
            zeroResultExplanation: null,
            fewerResultsExplanation: null,
            scoringNote:
              "Prioritized using hook, retention, emotion, clarity, and trend signals"
          },
      transcriptCues: cues
    };
  }

  async updateMoment(input: {
    projectId: string;
    momentId: string;
    userId: string;
    startSec?: number;
    endSec?: number;
    applySuggestedFix?: boolean;
    selected?: boolean;
  }): Promise<{ moment: CandidateMomentDto }> {
    await this.trial.assertProjectNotExpired(input.projectId, input.userId);
    const details = await this.sourceService.getProjectDetails(input.projectId, input.userId);
    if (!isUuid(input.momentId)) {
      throw new AppError(404, "MOMENT_NOT_FOUND", "Candidate moment not found.");
    }
    const sql = requirePg(this.pg);

    const rows = await sql`
      SELECT * FROM candidate_moments
      WHERE id = ${input.momentId} AND project_id = ${input.projectId}
      LIMIT 1
    `;
    if (!rows[0]) {
      throw new AppError(404, "MOMENT_NOT_FOUND", "Candidate moment not found.");
    }

    const current = toCandidateMomentDto(rows[0]);

    let nextStart = current.startSec;
    let nextEnd = current.endSec;
    let nextSuggestedStart = current.suggestedStartSec;
    let nextSuggestedEnd = current.suggestedEndSec;
    let nextAutoFixed = current.autoFixed;
    let nextFixConfidence = current.fixConfidence;
    let nextFixNote = current.fixNote;

    if (input.applySuggestedFix) {
      if (current.suggestedStartSec === null || current.suggestedEndSec === null) {
        throw new AppError(
          400,
          "NO_SUGGESTED_FIX",
          "This moment does not have a pending suggested trim."
        );
      }
      nextStart = current.suggestedStartSec;
      nextEnd = current.suggestedEndSec;
      nextSuggestedStart = null;
      nextSuggestedEnd = null;
      nextAutoFixed = true;
      nextFixConfidence = "high";
      nextFixNote = current.fixNote
        ? `Applied suggestion: ${current.fixNote}`
        : "Applied suggested boundary adjustment.";
    }

    if (input.startSec !== undefined) {
      nextStart = input.startSec;
    }
    if (input.endSec !== undefined) {
      nextEnd = input.endSec;
    }

    const maxDuration = details.source.durationSec;
    if (nextStart < 0 || nextEnd <= nextStart) {
      throw new AppError(
        400,
        "INVALID_BOUNDARIES",
        "Moment end time must be greater than start time."
      );
    }
    if (maxDuration > 0 && nextEnd > maxDuration) {
      throw new AppError(
        400,
        "INVALID_BOUNDARIES",
        `Moment end time cannot exceed source duration (${maxDuration}s).`
      );
    }

    const nextSelected =
      input.selected !== undefined ? input.selected : current.selected;

    const updatedRows = await runPgTransaction(sql, async (tx) => {
      const updated = await tx`
        UPDATE candidate_moments
        SET start_sec = ${nextStart},
            end_sec = ${nextEnd},
            suggested_start_sec = ${nextSuggestedStart},
            suggested_end_sec = ${nextSuggestedEnd},
            auto_fixed = ${nextAutoFixed},
            fix_confidence = ${nextFixConfidence},
            fix_note = ${nextFixNote},
            selected = ${nextSelected}
        WHERE id = ${current.id} AND project_id = ${input.projectId}
        RETURNING *
      `;

      if (
        input.startSec !== undefined ||
        input.endSec !== undefined ||
        input.applySuggestedFix ||
        input.selected !== undefined
      ) {
        await markProjectAlteredPg(tx, {
          projectId: input.projectId,
          userId: input.userId,
          workspaceId: details.project.workspaceId
        });
      }

      return updated;
    });

    return { moment: toCandidateMomentDto(updatedRows[0]) };
  }

  async bulkUpdateMoments(input: {
    projectId: string;
    userId: string;
    action: "select" | "reject" | "select_top_n" | "generate_top_n";
    momentIds?: string[];
    topN?: number;
  }): Promise<{
    action: string;
    updatedCount: number;
    selectedCount: number;
    moments: CandidateMomentDto[];
    weakerMoments: CandidateMomentDto[];
  }> {
    await this.trial.assertProjectNotExpired(input.projectId, input.userId);
    const current = await this.getProjectMoments(input.projectId, input.userId);
    if (!current.job) {
      throw new AppError(
        404,
        "ANALYSIS_NOT_FOUND",
        "Run moment analysis before updating moments."
      );
    }

    const jobId = current.job.id;
    const sql = requirePg(this.pg);
    let updatedCount = 0;

    await runPgTransaction(sql, async (tx) => {
      if (input.action === "select" || input.action === "reject") {
        const ids = input.momentIds ?? [];
        if (ids.length === 0) {
          throw new AppError(
            400,
            "VALIDATION_ERROR",
            "Provide at least one moment ID for bulk selection."
          );
        }
        const selectedValue = input.action === "select";
        const validIds = ids.filter((id) => isUuid(id));
        if (validIds.length > 0) {
          const res = await tx<Array<{ id: string }>>`
            UPDATE candidate_moments
            SET selected = ${selectedValue}
            WHERE id = ANY(${validIds}::uuid[])
              AND project_id = ${input.projectId}
              AND job_id = ${jobId}
            RETURNING id
          `;
          updatedCount += res.length;
        }
        await markProjectAlteredPg(tx, {
          projectId: input.projectId,
          userId: input.userId,
          workspaceId: current.project.workspaceId
        });
      } else {
        const topN = Math.floor(input.topN ?? 0);
        if (topN < 1 || topN > MAX_CANDIDATES_PER_RUN) {
          throw new AppError(
            400,
            "INVALID_TOP_N",
            "Top N must be between 1 and 20."
          );
        }
        const qualifying = current.moments.slice(0, topN);
        const qualifyingIds = qualifying.map((m) => m.id).filter((id) => isUuid(id));

        await tx`
          UPDATE candidate_moments
          SET selected = false
          WHERE project_id = ${input.projectId} AND job_id = ${jobId}
        `;

        if (qualifyingIds.length > 0) {
          const res = await tx<Array<{ id: string }>>`
            UPDATE candidate_moments
            SET selected = true
            WHERE id = ANY(${qualifyingIds}::uuid[])
              AND project_id = ${input.projectId}
              AND job_id = ${jobId}
            RETURNING id
          `;
          updatedCount += res.length;
        }
      }
    });

    const refreshed = await this.getProjectMoments(input.projectId, input.userId);
    const selectedCount =
      refreshed.moments.filter((m) => m.selected).length +
      refreshed.weakerMoments.filter((m) => m.selected).length;

    return {
      action: input.action,
      updatedCount,
      selectedCount,
      moments: refreshed.moments,
      weakerMoments: refreshed.weakerMoments
    };
  }
}
