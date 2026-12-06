import { randomUUID } from "node:crypto";
import { z } from "zod";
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
  ScoredCandidate,
  TranscriptionScoringPort
} from "../adapters/ports.js";
import { runInTransaction, type AppDatabase } from "../db/database.js";
import type { AnalyticsService } from "./analytics.js";
import { AppError } from "./errors.js";
import type { LedgerService } from "./ledger.js";
import type { SourceService, UpdateProjectConfigInput } from "./source.js";

const MAX_CANDIDATES_PER_RUN = 20;
const MAX_WEAKER_CANDIDATES = 10;

// Internal numeric thresholds remain hidden from API responses and UI.
const HIDDEN_QUALITY_THRESHOLDS: Record<QualityMode, number> = {
  stricter: 78,
  balanced: 68,
  more_volume: 58
};

const analysisJobRowSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  workspace_id: z.string(),
  user_id: z.string(),
  timeframe_start_sec: z.number(),
  timeframe_end_sec: z.number(),
  reused_minutes: z.number(),
  billed_minutes: z.number(),
  status: z.string(),
  friendly_stage: z.string(),
  technical_detail: z.string().nullable(),
  progress_pct: z.number(),
  queue_tier: z.enum(["agency", "pro", "free"]),
  queue_position: z.number(),
  eta_seconds: z.number(),
  is_congested: z.number(),
  started_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  created_at: z.string()
});

const candidateMomentRowSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  job_id: z.string(),
  rank_order: z.number(),
  start_sec: z.number(),
  end_sec: z.number(),
  suggested_start_sec: z.number().nullable(),
  suggested_end_sec: z.number().nullable(),
  auto_fixed: z.number(),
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
  is_weaker_candidate: z.number(),
  selected: z.number(),
  transcript_excerpt: z.string()
});

const transcriptCueSchema = z.object({
  startSec: z.number(),
  endSec: z.number(),
  text: z.string()
});

function toAnalysisJobDto(raw: unknown): AnalysisJobDto {
  const row = analysisJobRowSchema.parse(raw);
  return {
    id: row.id,
    projectId: row.project_id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    timeframeStartSec: row.timeframe_start_sec,
    timeframeEndSec: row.timeframe_end_sec,
    reusedMinutes: row.reused_minutes,
    billedMinutes: row.billed_minutes,
    status: row.status,
    friendlyStage: row.friendly_stage,
    technicalDetail: row.technical_detail,
    progressPct: row.progress_pct,
    queueTier: row.queue_tier,
    queuePosition: row.queue_position,
    etaSeconds: row.eta_seconds,
    isCongested: row.is_congested === 1,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at
  };
}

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
    autoFixed: row.auto_fixed === 1,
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
    isWeakerCandidate: row.is_weaker_candidate === 1,
    selected: row.selected === 1,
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

function buildQualityFraming(
  config: ProjectConfigDto,
  qualifyingCount: number
): QualityFramingDto {
  return {
    maxClipsCeiling: MAX_CANDIDATES_PER_RUN,
    headline: "Up to 20 quality clips",
    qualityMode: config.qualityMode,
    clipType: config.clipType,
    zeroResultExplanation:
      qualifyingCount === 0
        ? buildZeroResultExplanation(config.qualityMode, config.clipType)
        : null,
    scoringNote:
      "Prioritized using hook, retention, emotion, clarity, and trend signals"
  };
}

export interface AnalyzeProjectOverrides {
  clipType?: ClipType;
  qualityMode?: QualityMode;
  timeframeStartSec?: number;
  timeframeEndSec?: number;
}

/**
 * Coordinates moment discovery, clip-type weighted scoring, quality filtering,
 * the 20-clip ceiling, smart boundary fixes, and Moment Review edits.
 */
export class AnalysisService {
  private readonly db: AppDatabase;
  private readonly clock: Clock;
  private readonly transcriptionScoring: TranscriptionScoringPort;
  private readonly sourceService: SourceService;
  private readonly ledger: LedgerService;
  private readonly analytics: AnalyticsService;

  constructor(
    db: AppDatabase,
    clock: Clock,
    transcriptionScoring: TranscriptionScoringPort,
    sourceService: SourceService,
    ledger: LedgerService,
    analytics: AnalyticsService
  ) {
    this.db = db;
    this.clock = clock;
    this.transcriptionScoring = transcriptionScoring;
    this.sourceService = sourceService;
    this.ledger = ledger;
    this.analytics = analytics;
  }

  private getQueueTierForUser(userId: string): "agency" | "pro" | "free" {
    const row = this.db
      .prepare(`SELECT plan FROM users WHERE id = ?`)
      .get(userId) as { plan: string } | undefined;
    if (row?.plan === "agency") return "agency";
    if (row?.plan === "pro") return "pro";
    return "free";
  }

  private getCachedCues(sourceId: string, language: string): TranscriptCueDto[] {
    const rows = this.db
      .prepare(
        `SELECT cues_json FROM cached_transcripts
         WHERE source_id = ? AND language = ?
         ORDER BY covered_start_sec ASC, created_at ASC`
      )
      .all(sourceId, language) as Array<{ cues_json: string }>;

    if (rows.length === 0) {
      return [];
    }
    const seen = new Set<string>();
    const merged: TranscriptCueDto[] = [];
    for (const row of rows) {
      const parsed = z.array(transcriptCueSchema).safeParse(JSON.parse(row.cues_json));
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

  /**
   * Runs moment analysis for a project and persists an analysis job plus
   * filtered, ranked candidate moments (strictly <= 20, never padded).
   * Enforces out-of-minutes safety (no surprise overages), reserves minutes
   * up front, settles on success, and refunds on Virality failures.
   */
  async analyzeProject(input: {
    projectId: string;
    userId: string;
    overrides?: AnalyzeProjectOverrides;
  }): Promise<ProjectMomentsResultDto> {
    let details = this.sourceService.getProjectDetails(input.projectId, input.userId);
    if (details.source.status !== "ready") {
      throw new AppError(
        422,
        "SOURCE_NOT_READY",
        "Source video is not ready for moment analysis."
      );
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
        captionStyle: details.config.captionStyle,
        fontFamily: details.config.fontFamily,
        primaryColor: details.config.primaryColor,
        accentColor: details.config.accentColor,
        splitScreenEnabled: details.config.splitScreenEnabled,
        splitScreenPreset: details.config.splitScreenPreset,
        splitRatio: details.config.splitRatio
      };
      this.sourceService.updateProjectConfig({
        projectId: input.projectId,
        userId: input.userId,
        patch: mergedPatch
      });
      details = this.sourceService.getProjectDetails(input.projectId, input.userId);
    }

    const { project, source, config, costPreview } = details;

    // Never trigger automatic overage charges when balance or trial cap is exceeded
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

    const jobId = randomUUID();
    const queueTier = this.getQueueTierForUser(input.userId);
    const billingMeta = this.ledger.reserveForJob({
      userId: input.userId,
      jobId,
      minutes: costPreview.billedMinutes
    });

    this.analytics.track({
      userId: input.userId,
      workspaceId: project.workspaceId,
      projectId: project.id,
      eventName: "generation_started",
      properties: {
        clipType: config.clipType,
        qualityMode: config.qualityMode,
        billedMinutes: costPreview.billedMinutes,
        reusedMinutes: costPreview.reusedMinutes
      }
    });

    const uncoveredSeconds = this.ledger.getUncoveredSeconds(
      source.id,
      config.language,
      config.timeframeStartSec,
      config.timeframeEndSec
    );
    const cachedCues =
      uncoveredSeconds === 0 ? this.getCachedCues(source.id, config.language) : [];

    let analysisOutput;
    try {
      analysisOutput = await this.transcriptionScoring.analyze({
        sourceId: source.id,
        youtubeVideoId: source.youtubeVideoId,
        title: source.title,
        timeframeStartSec: config.timeframeStartSec,
        timeframeEndSec: config.timeframeEndSec,
        clipType: config.clipType,
        qualityMode: config.qualityMode,
        language: config.language,
        durationMode: config.durationMode,
        durationMinSec: config.resolvedDurationMinSec,
        durationMaxSec: config.resolvedDurationMaxSec,
        cachedCues: cachedCues.length > 0 ? cachedCues : undefined
      });
    } catch (err) {
      const failIso = this.clock.now().toISOString();
      const failureMessage =
        err instanceof Error ? err.message : "Processing failed unexpectedly.";

      runInTransaction(this.db, () => {
        this.db
          .prepare(
            `INSERT INTO analysis_jobs (
              id, project_id, workspace_id, user_id, config_json,
              timeframe_start_sec, timeframe_end_sec, reused_minutes, billed_minutes,
              reserved_minutes, settled_minutes, billing_meta_json, status, friendly_stage,
              technical_detail, progress_pct, queue_tier, queue_position, eta_seconds,
              is_congested, failure_reason, started_at, completed_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'failed', 'Processing failed', ?, 0, ?, 0, 0, 0, ?, ?, ?, ?)`
          )
          .run(
            jobId,
            project.id,
            project.workspaceId,
            input.userId,
            JSON.stringify(config),
            config.timeframeStartSec,
            config.timeframeEndSec,
            costPreview.reusedMinutes,
            costPreview.billedMinutes,
            costPreview.billedMinutes,
            JSON.stringify(billingMeta),
            failureMessage,
            queueTier,
            failureMessage,
            failIso,
            failIso,
            failIso
          );

        if (costPreview.billedMinutes > 0) {
          this.ledger.refundJob({
            userId: input.userId,
            jobId,
            minutes: costPreview.billedMinutes,
            billingMeta,
            reason: "Automatic refund after Virality processing failure"
          });
        }

        this.analytics.track({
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
      });

      throw new AppError(500, "ANALYSIS_FAILED", failureMessage, {
        jobId,
        refundedMinutes: costPreview.billedMinutes
      });
    }

    const threshold = HIDDEN_QUALITY_THRESHOLDS[config.qualityMode];
    const sortedAll = [...analysisOutput.candidates].sort((a, b) => {
      if (b.overallScore !== a.overallScore) {
        return b.overallScore - a.overallScore;
      }
      return a.startSec - b.startSec;
    });

    const qualifying = sortedAll
      .filter((c) => !c.isWeakerCandidate && c.overallScore >= threshold)
      .slice(0, MAX_CANDIDATES_PER_RUN);

    const weaker =
      qualifying.length === 0
        ? sortedAll
            .filter((c) => c.isWeakerCandidate || c.overallScore < threshold)
            .slice(0, MAX_WEAKER_CANDIDATES)
        : [];

    const nowIso = this.clock.now().toISOString();

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO analysis_jobs (
            id, project_id, workspace_id, user_id, config_json,
            timeframe_start_sec, timeframe_end_sec, reused_minutes, billed_minutes,
            reserved_minutes, settled_minutes, billing_meta_json, status, friendly_stage,
            technical_detail, progress_pct, queue_tier, queue_position, eta_seconds,
            is_congested, started_at, completed_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', 'Moments ready', ?, 100, ?, 0, 0, 0, ?, ?, ?)`
        )
        .run(
          jobId,
          project.id,
          project.workspaceId,
          input.userId,
          JSON.stringify(config),
          config.timeframeStartSec,
          config.timeframeEndSec,
          costPreview.reusedMinutes,
          costPreview.billedMinutes,
          costPreview.billedMinutes,
          costPreview.billedMinutes,
          JSON.stringify(billingMeta),
          `ClipType=${config.clipType}; Quality=${config.qualityMode}; Candidates=${qualifying.length}`,
          queueTier,
          nowIso,
          nowIso,
          nowIso
        );

      if (costPreview.billedMinutes > 0) {
        this.ledger.settleJob({
          userId: input.userId,
          jobId,
          reservedMinutes: costPreview.billedMinutes,
          settledMinutes: costPreview.billedMinutes,
          billingMeta
        });
      }

      const insertMoment = this.db.prepare(
        `INSERT INTO candidate_moments (
          id, project_id, job_id, rank_order, start_sec, end_sec,
          suggested_start_sec, suggested_end_sec, auto_fixed, fix_confidence, fix_note,
          summary, one_line_reason, weak_trait_warning, overall_score, strength_label,
          hook_score, retention_score, emotion_score, clarity_score, trend_score,
          is_weaker_candidate, selected, transcript_excerpt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      const persistCandidate = (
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

        insertMoment.run(
          randomUUID(),
          project.id,
          jobId,
          rankOrder,
          candidate.startSec,
          candidate.endSec,
          suggestedStart,
          suggestedEnd,
          autoFixed ? 1 : 0,
          fixConfidence,
          candidate.fixNote,
          candidate.summary,
          candidate.oneLineReason,
          deriveWeakTraitWarning(candidate),
          clampedScore,
          candidate.strengthLabel || deriveStrengthLabel(clampedScore),
          Math.round(candidate.hookScore),
          Math.round(candidate.retentionScore),
          Math.round(candidate.emotionScore),
          Math.round(candidate.clarityScore),
          Math.round(candidate.trendScore),
          isWeaker ? 1 : 0,
          isWeaker ? 0 : 1,
          candidate.transcriptExcerpt
        );
      };

      qualifying.forEach((candidate, idx) => {
        persistCandidate(candidate, idx + 1, false);
      });
      weaker.forEach((candidate, idx) => {
        persistCandidate(candidate, idx + 1, true);
      });

      if (uncoveredSeconds > 0 && analysisOutput.cues.length > 0) {
        this.db
          .prepare(
            `INSERT INTO cached_transcripts (
              id, source_id, language, covered_start_sec, covered_end_sec, cues_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            randomUUID(),
            source.id,
            config.language,
            config.timeframeStartSec,
            config.timeframeEndSec,
            JSON.stringify(analysisOutput.cues),
            nowIso
          );
      }

      this.db
        .prepare(`UPDATE projects SET status = 'needs_review' WHERE id = ? AND user_id = ?`)
        .run(project.id, input.userId);
    });

    if (qualifying.some((c) => deriveStrengthLabel(c.overallScore) === "strong" || c.strengthLabel === "strong")) {
      this.analytics.track({
        userId: input.userId,
        workspaceId: project.workspaceId,
        projectId: project.id,
        eventName: "first_strong_moment_seen",
        properties: {
          jobId,
          strongCount: qualifying.length
        }
      });
    }

    return this.getProjectMoments(input.projectId, input.userId);
  }

  getProjectMoments(
    projectId: string,
    userId: string
  ): ProjectMomentsResultDto {
    const details = this.sourceService.getProjectDetails(projectId, userId);

    const rawJob = this.db
      .prepare(
        `SELECT * FROM analysis_jobs
         WHERE project_id = ? AND user_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT 1`
      )
      .get(projectId, userId);

    const job = rawJob ? toAnalysisJobDto(rawJob) : null;
    const allMoments = job
      ? this.db
          .prepare(
            `SELECT * FROM candidate_moments
             WHERE project_id = ? AND job_id = ?
             ORDER BY is_weaker_candidate ASC, rank_order ASC`
          )
          .all(projectId, job.id)
          .map(toCandidateMomentDto)
      : [];

    const moments = allMoments
      .filter((m) => !m.isWeakerCandidate)
      .slice(0, MAX_CANDIDATES_PER_RUN);
    const weakerMoments =
      moments.length === 0
        ? allMoments.filter((m) => m.isWeakerCandidate)
        : [];

    const cues = this.getCachedCues(details.source.id, details.config.language);

    return {
      project: details.project,
      source: details.source,
      config: details.config,
      job,
      moments,
      weakerMoments,
      qualityFraming: job
        ? buildQualityFraming(details.config, moments.length)
        : {
            maxClipsCeiling: MAX_CANDIDATES_PER_RUN,
            headline: "Up to 20 quality clips",
            qualityMode: details.config.qualityMode,
            clipType: details.config.clipType,
            zeroResultExplanation: null,
            scoringNote:
              "Prioritized using hook, retention, emotion, clarity, and trend signals"
          },
      transcriptCues: cues
    };
  }

  updateMoment(input: {
    projectId: string;
    momentId: string;
    userId: string;
    startSec?: number;
    endSec?: number;
    applySuggestedFix?: boolean;
    selected?: boolean;
  }): { moment: CandidateMomentDto } {
    const details = this.sourceService.getProjectDetails(input.projectId, input.userId);
    const raw = this.db
      .prepare(
        `SELECT * FROM candidate_moments WHERE id = ? AND project_id = ?`
      )
      .get(input.momentId, input.projectId);

    if (!raw) {
      throw new AppError(404, "MOMENT_NOT_FOUND", "Candidate moment not found.");
    }

    const current = toCandidateMomentDto(raw);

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

    this.db
      .prepare(
        `UPDATE candidate_moments
         SET start_sec = ?, end_sec = ?, suggested_start_sec = ?, suggested_end_sec = ?,
             auto_fixed = ?, fix_confidence = ?, fix_note = ?, selected = ?
         WHERE id = ? AND project_id = ?`
      )
      .run(
        nextStart,
        nextEnd,
        nextSuggestedStart,
        nextSuggestedEnd,
        nextAutoFixed ? 1 : 0,
        nextFixConfidence,
        nextFixNote,
        nextSelected ? 1 : 0,
        current.id,
        input.projectId
      );

    const updated = this.db
      .prepare(`SELECT * FROM candidate_moments WHERE id = ?`)
      .get(current.id);

    return { moment: toCandidateMomentDto(updated) };
  }

  bulkUpdateMoments(input: {
    projectId: string;
    userId: string;
    action: "select" | "reject" | "select_top_n" | "generate_top_n";
    momentIds?: string[];
    topN?: number;
  }): {
    action: string;
    updatedCount: number;
    selectedCount: number;
    moments: CandidateMomentDto[];
    weakerMoments: CandidateMomentDto[];
  } {
    const current = this.getProjectMoments(input.projectId, input.userId);
    if (!current.job) {
      throw new AppError(
        404,
        "ANALYSIS_NOT_FOUND",
        "Run moment analysis before updating moments."
      );
    }

    const jobId = current.job.id;
    let updatedCount = 0;

    runInTransaction(this.db, () => {
      if (input.action === "select" || input.action === "reject") {
        const ids = input.momentIds ?? [];
        if (ids.length === 0) {
          throw new AppError(
            400,
            "VALIDATION_ERROR",
            "Provide at least one moment ID for bulk selection."
          );
        }
        const selectedValue = input.action === "select" ? 1 : 0;
        const stmt = this.db.prepare(
          `UPDATE candidate_moments SET selected = ? WHERE id = ? AND project_id = ? AND job_id = ?`
        );
        for (const id of ids) {
          const res = stmt.run(selectedValue, id, input.projectId, jobId);
          updatedCount += Number(res.changes ?? 0);
        }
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
        const qualifyingIds = new Set(qualifying.map((m) => m.id));

        this.db
          .prepare(
            `UPDATE candidate_moments SET selected = 0 WHERE project_id = ? AND job_id = ?`
          )
          .run(input.projectId, jobId);

        const selectStmt = this.db.prepare(
          `UPDATE candidate_moments SET selected = 1 WHERE id = ? AND project_id = ? AND job_id = ?`
        );
        for (const id of qualifyingIds) {
          const res = selectStmt.run(id, input.projectId, jobId);
          updatedCount += Number(res.changes ?? 0);
        }
      }
    });

    const refreshed = this.getProjectMoments(input.projectId, input.userId);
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
