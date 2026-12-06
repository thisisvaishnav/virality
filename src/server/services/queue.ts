import { randomUUID } from "node:crypto";
import type {
  AnalysisJobDto,
  EnqueueAnalysisResultDto,
  JobStatusResponseDto,
  QueueTier,
  SessionActorDto
} from "../../shared/types.js";
import { resolveActorPreferencesTarget } from "./auth.js";
import type { Clock, TranscriptionScoringResult } from "../adapters/ports.js";
import { runInTransaction, type AppDatabase } from "../db/database.js";
import {
  toAnalysisJobDto,
  type AnalysisService,
  type AnalyzeProjectOverrides
} from "./analysis.js";
import type { AnalyticsService } from "./analytics.js";
import { AppError } from "./errors.js";
import type { JobBillingMeta } from "./ledger.js";
import type { SourceService } from "./source.js";
import type { RequestFingerprint } from "./trial.js";

export interface QueueOptions {
  autoStart?: boolean;
  congestionThreshold?: number;
  stageDelayMs?: number;
  forceCongested?: boolean;
}

interface StageSpec {
  status: "fetching" | "preparing" | "transcribing" | "scoring" | "rendering";
  friendlyStage: string;
  progressPct: number;
  remainingFactor: number;
}

const PIPELINE_STAGES: readonly StageSpec[] = [
  {
    status: "fetching",
    friendlyStage: "Fetching video",
    progressPct: 15,
    remainingFactor: 0.85
  },
  {
    status: "preparing",
    friendlyStage: "Preparing",
    progressPct: 35,
    remainingFactor: 0.65
  },
  {
    status: "transcribing",
    friendlyStage: "Listening to the audio",
    progressPct: 60,
    remainingFactor: 0.4
  },
  {
    status: "scoring",
    friendlyStage: "Finding the best moments",
    progressPct: 82,
    remainingFactor: 0.18
  },
  {
    status: "rendering",
    friendlyStage: "Preparing clips",
    progressPct: 95,
    remainingFactor: 0.05
  }
];

const ACTIVE_STATUSES = ["fetching", "preparing", "transcribing", "scoring", "rendering"];

const REMAINING_FACTOR_BY_STATUS: Record<string, number> = {
  queued: 1,
  fetching: 0.85,
  preparing: 0.65,
  transcribing: 0.4,
  scoring: 0.18,
  rendering: 0.05,
  completed: 0,
  failed: 0
};

function computeBaseEtaSeconds(timeframeStartSec: number, timeframeEndSec: number): number {
  const span = Math.max(30, timeframeEndSec - timeframeStartSec);
  return Math.max(15, Math.ceil(span / 12));
}

function buildCongestionNotice(job: AnalysisJobDto): string | null {
  if (!job.isCongested || job.status === "completed" || job.status === "failed") {
    return null;
  }
  if (job.queueTier === "agency") {
    return "High demand right now — Agency priority is active so your job stays at the front of the queue.";
  }
  if (job.queueTier === "pro") {
    return "High demand right now — Pro priority places your job ahead of free-tier traffic.";
  }
  return "High demand right now — paid Pro and Agency jobs are prioritized ahead of free queue traffic. Your ETA updates automatically.";
}

/**
 * Manages background analysis jobs, congestion-aware priority scheduling
 * (`Agency > Pro > Free`), real stage transitions, ETA recalculation, and
 * completion notifications.
 */
export class QueueService {
  private readonly db: AppDatabase;
  private readonly clock: Clock;
  private readonly analysisService: AnalysisService;
  private readonly sourceService: SourceService;
  private readonly analytics: AnalyticsService;

  private readonly autoStart: boolean;
  private readonly congestionThreshold: number;
  private readonly stageDelayMs: number;
  private forceCongested: boolean;

  private closed = false;
  private processing = false;
  private currentLoopPromise: Promise<void> | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingTimerResolve: (() => void) | null = null;
  private onAnalysisCompleted?: (input: {
    projectId: string;
    userId: string;
    workspaceId: string;
    isTrial: boolean;
    qualifyingCount: number;
  }) => void;

  constructor(
    db: AppDatabase,
    clock: Clock,
    analysisService: AnalysisService,
    sourceService: SourceService,
    analytics: AnalyticsService,
    options: QueueOptions = {}
  ) {
    this.db = db;
    this.clock = clock;
    this.analysisService = analysisService;
    this.sourceService = sourceService;
    this.analytics = analytics;
    this.autoStart = options.autoStart ?? true;
    this.congestionThreshold = Math.max(2, options.congestionThreshold ?? 2);
    this.stageDelayMs = Math.max(0, options.stageDelayMs ?? 30);
    this.forceCongested = options.forceCongested ?? false;
  }

  setForceCongested(congested: boolean): void {
    this.forceCongested = congested;
    if (!this.closed) {
      this.recalculateQueueMetrics();
    }
  }

  setOnAnalysisCompleted(
    handler: (input: {
      projectId: string;
      userId: string;
      workspaceId: string;
      isTrial: boolean;
      qualifyingCount: number;
    }) => void
  ): void {
    this.onAnalysisCompleted = handler;
  }

  getStageDelayMsForTier(_tier: QueueTier, _isCongested: boolean): number {
    // Pro and Agency always run at identical speed; priority governs queue order under congestion.
    return this.stageDelayMs;
  }

  private waitDelay(ms: number): Promise<void> {
    if (ms <= 0 || this.closed) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.pendingTimerResolve = resolve;
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        this.pendingTimerResolve = null;
        resolve();
      }, ms);
    });
  }

  stop(): void {
    this.closed = true;
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.pendingTimerResolve) {
      this.pendingTimerResolve();
      this.pendingTimerResolve = null;
    }
  }

  /**
   * Recomputes congestion state, priority queue positions (`agency > pro > free`),
   * and honest ETA estimates across all queued and active jobs.
   */
  recalculateQueueMetrics(): void {
    if (this.closed) {
      return;
    }

    const activeRows = this.db
      .prepare(
        `SELECT * FROM analysis_jobs
         WHERE status IN (${ACTIVE_STATUSES.map(() => "?").join(",")})
         ORDER BY started_at ASC, rowid ASC`
      )
      .all(...ACTIVE_STATUSES);

    const queuedRows = this.db
      .prepare(
        `SELECT * FROM analysis_jobs
         WHERE status = 'queued'
         ORDER BY
           CASE queue_tier WHEN 'agency' THEN 3 WHEN 'pro' THEN 2 ELSE 1 END DESC,
           created_at ASC,
           rowid ASC`
      )
      .all();

    const activeJobs = activeRows.map(toAnalysisJobDto);
    const queuedJobs = queuedRows.map(toAnalysisJobDto);
    const totalPending = activeJobs.length + queuedJobs.length;
    const isCongested = this.forceCongested || totalPending >= this.congestionThreshold;

    let activeRemainingSec = 0;
    const updateActiveStmt = this.db.prepare(
      `UPDATE analysis_jobs SET queue_position = 0, eta_seconds = ?, is_congested = ? WHERE id = ?`
    );

    for (const job of activeJobs) {
      const baseSec = computeBaseEtaSeconds(job.timeframeStartSec, job.timeframeEndSec);
      const factor = REMAINING_FACTOR_BY_STATUS[job.status] ?? 0.5;
      const remaining = Math.max(1, Math.round(baseSec * factor));
      activeRemainingSec += remaining;
      updateActiveStmt.run(remaining, isCongested ? 1 : 0, job.id);
    }

    let aheadSec = activeRemainingSec;
    const updateQueuedStmt = this.db.prepare(
      `UPDATE analysis_jobs SET queue_position = ?, eta_seconds = ?, is_congested = ? WHERE id = ?`
    );

    queuedJobs.forEach((job, index) => {
      const baseSec = computeBaseEtaSeconds(job.timeframeStartSec, job.timeframeEndSec);
      const congestionPenalty = isCongested && job.queueTier === "free" ? 15 : 0;
      const eta = aheadSec + baseSec + congestionPenalty;
      updateQueuedStmt.run(index + 1, eta, isCongested ? 1 : 0, job.id);
      aheadSec += baseSec;
    });
  }

  enqueueJob(input: {
    projectId: string;
    userId: string;
    overrides?: AnalyzeProjectOverrides;
    fingerprint?: RequestFingerprint;
  }): EnqueueAnalysisResultDto {
    const context = this.analysisService.prepareAnalysisContext(input);
    const { project, config, costPreview, queueTier } = context;

    this.analysisService.assertWithinBalance(costPreview);

    const jobId = randomUUID();
    const nowIso = this.clock.now().toISOString();
    const initialEta = computeBaseEtaSeconds(
      config.timeframeStartSec,
      config.timeframeEndSec
    );

    runInTransaction(this.db, () => {
      const billingMeta = this.analysisService.reserveMinutesForJob(
        input.userId,
        jobId,
        costPreview.billedMinutes
      );
      this.analysisService.consumeTrialAttemptForContext(context, input.fingerprint);

      this.analytics.track({
        userId: input.userId,
        workspaceId: project.workspaceId,
        projectId: project.id,
        eventName: "generation_started",
        properties: {
          clipType: config.clipType,
          qualityMode: config.qualityMode,
          billedMinutes: costPreview.billedMinutes,
          reusedMinutes: costPreview.reusedMinutes,
          async: true
        }
      });

      this.db
        .prepare(
          `INSERT INTO analysis_jobs (
            id, project_id, workspace_id, user_id, config_json,
            timeframe_start_sec, timeframe_end_sec, reused_minutes, billed_minutes,
            reserved_minutes, settled_minutes, billing_meta_json, status, friendly_stage,
            technical_detail, progress_pct, queue_tier, queue_position, eta_seconds,
            is_congested, failure_reason, started_at, completed_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'queued', 'Queued', ?, 0, ?, 1, ?, 0, NULL, NULL, NULL, ?)`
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
          `Queued for ${config.clipType} (${config.qualityMode}); Timeframe=${config.timeframeStartSec}s-${config.timeframeEndSec}s`,
          queueTier,
          initialEta,
          nowIso
        );

      this.db
        .prepare(`UPDATE projects SET status = 'queued' WHERE id = ? AND user_id = ?`)
        .run(project.id, input.userId);
    });

    this.recalculateQueueMetrics();

    const core = this.loadJobCore(jobId, input.userId);

    if (this.autoStart) {
      this.startBackgroundProcessing();
    }

    return {
      job: core.job,
      project: core.project,
      source: core.source,
      congestionNotice: core.congestionNotice
    };
  }

  private loadJobCore(
    jobId: string,
    userId: string
  ): Pick<JobStatusResponseDto, "job" | "project" | "source" | "congestionNotice"> {
    const rawJob = this.db
      .prepare(`SELECT * FROM analysis_jobs WHERE id = ? AND user_id = ?`)
      .get(jobId, userId);

    if (!rawJob) {
      throw new AppError(404, "JOB_NOT_FOUND", "Processing job not found.");
    }

    const job = toAnalysisJobDto(rawJob);
    const details = this.sourceService.getProjectDetails(job.projectId, userId);
    return {
      job,
      project: details.project,
      source: details.source,
      congestionNotice: buildCongestionNotice(job)
    };
  }

  getJobStatus(jobId: string, actor: SessionActorDto): JobStatusResponseDto {
    const target = resolveActorPreferencesTarget(actor);
    const core = this.loadJobCore(jobId, target.userId);
    const prefRow =
      target.type === "member"
        ? (this.db
            .prepare(`SELECT hide_waiting_game FROM team_seats WHERE id = ? AND account_user_id = ?`)
            .get(target.seatId, target.userId) as { hide_waiting_game: number } | undefined)
        : (this.db
            .prepare(`SELECT hide_waiting_game FROM users WHERE id = ?`)
            .get(target.userId) as { hide_waiting_game: number } | undefined);

    return {
      ...core,
      hideWaitingGame: prefRow?.hide_waiting_game === 1
    };
  }

  listJobsForUser(userId: string, workspaceId?: string): AnalysisJobDto[] {
    const rows = workspaceId
      ? this.db
          .prepare(
            `SELECT aj.* FROM analysis_jobs aj
             JOIN projects p ON p.id = aj.project_id
             WHERE aj.user_id = ? AND aj.workspace_id = ?
               AND p.deleted_at IS NULL AND p.status != 'deleted'
             ORDER BY aj.created_at DESC, aj.rowid DESC`
          )
          .all(userId, workspaceId)
      : this.db
          .prepare(
            `SELECT aj.* FROM analysis_jobs aj
             JOIN projects p ON p.id = aj.project_id
             WHERE aj.user_id = ?
               AND p.deleted_at IS NULL AND p.status != 'deleted'
             ORDER BY aj.created_at DESC, aj.rowid DESC`
          )
          .all(userId);

    return rows.map(toAnalysisJobDto);
  }

  private pickNextQueuedJob(): AnalysisJobDto | null {
    if (this.closed) {
      return null;
    }
    const raw = this.db
      .prepare(
        `SELECT aj.* FROM analysis_jobs aj
         JOIN projects p ON p.id = aj.project_id
         WHERE aj.status = 'queued'
           AND p.deleted_at IS NULL AND p.status != 'deleted'
         ORDER BY
           CASE aj.queue_tier WHEN 'agency' THEN 3 WHEN 'pro' THEN 2 ELSE 1 END DESC,
           aj.created_at ASC,
           aj.rowid ASC
         LIMIT 1`
      )
      .get();
    return raw ? toAnalysisJobDto(raw) : null;
  }

  private buildStageTechnicalDetail(
    stage: StageSpec["status"],
    job: AnalysisJobDto,
    sourceKind: string,
    sourceDurationSec: number,
    clipType: string,
    qualityMode: string,
    language: string,
    hasCachedCues: boolean,
    qualifyingCount: number
  ): string {
    switch (stage) {
      case "fetching":
        return `Stage=fetching; Source=${sourceKind}; Duration=${sourceDurationSec}s; Tier=${job.queueTier}`;
      case "preparing":
        return `Stage=preparing; Window=${job.timeframeStartSec}s-${job.timeframeEndSec}s; Cache=${hasCachedCues ? "hit" : "miss"}`;
      case "transcribing":
        return `Stage=transcribing; Language=${language}; Segments=${hasCachedCues ? "reused" : "fresh"}`;
      case "scoring":
        return `Stage=scoring; ClipType=${clipType}; Quality=${qualityMode}; Ceiling=20`;
      case "rendering":
        return `Stage=rendering; Persisting=${qualifyingCount} ranked moments`;
    }
  }

  async runJobById(jobId: string): Promise<void> {
    if (this.closed) {
      return;
    }

    const raw = this.db
      .prepare(`SELECT * FROM analysis_jobs WHERE id = ?`)
      .get(jobId) as (Record<string, unknown> & {
        reserved_minutes?: number;
        billing_meta_json?: string | null;
      }) | undefined;
    if (!raw) {
      return;
    }

    const job = toAnalysisJobDto(raw);
    const reservedMinutes = raw.reserved_minutes ?? job.billedMinutes;
    const billingMeta: JobBillingMeta = raw.billing_meta_json
      ? (JSON.parse(raw.billing_meta_json) as JobBillingMeta)
      : { monthlyReserved: reservedMinutes, topupAllocations: [], renderRefundedMinutes: 0 };

    const context = this.analysisService.prepareAnalysisContext({
      projectId: job.projectId,
      userId: job.userId,
      validateTrial: false
    });

    const startedAt = this.clock.now().toISOString();
    this.db
      .prepare(
        `UPDATE analysis_jobs SET started_at = COALESCE(started_at, ?) WHERE id = ?`
      )
      .run(startedAt, job.id);
    this.db
      .prepare(`UPDATE projects SET status = 'processing' WHERE id = ? AND user_id = ?`)
      .run(job.projectId, job.userId);

    const delayMs = this.getStageDelayMsForTier(job.queueTier, job.isCongested);

    let analysisOutput: TranscriptionScoringResult | null = null;
    let qualifying: ReturnType<AnalysisService["filterAndRankCandidates"]>["qualifying"] = [];
    let weaker: ReturnType<AnalysisService["filterAndRankCandidates"]>["weaker"] = [];

    try {
      for (const stage of PIPELINE_STAGES) {
        if (this.closed) {
          return;
        }

        const detail = this.buildStageTechnicalDetail(
          stage.status,
          job,
          context.source.kind,
          context.source.durationSec,
          context.config.clipType,
          context.config.qualityMode,
          context.config.language,
          context.cachedCues.length > 0,
          qualifying.length
        );

        this.db
          .prepare(
            `UPDATE analysis_jobs
             SET status = ?, friendly_stage = ?, technical_detail = ?, progress_pct = ?
             WHERE id = ?`
          )
          .run(stage.status, stage.friendlyStage, detail, stage.progressPct, job.id);

        this.recalculateQueueMetrics();

        if (stage.status === "transcribing") {
          analysisOutput = await this.analysisService.executeTranscriptionScoring(context);
        } else if (stage.status === "scoring" && analysisOutput) {
          const filtered = this.analysisService.filterAndRankCandidates(
            analysisOutput,
            context.config.qualityMode,
            context.project.userId
          );
          qualifying = filtered.qualifying;
          weaker = filtered.weaker;
        } else if (stage.status === "rendering" && analysisOutput) {
          const nowIso = this.clock.now().toISOString();
          runInTransaction(this.db, () => {
            this.analysisService.persistCandidatesAndCache({
              jobId: job.id,
              context,
              analysisOutput: analysisOutput!,
              qualifying,
              weaker,
              nowIso
            });
          });
        }

        await this.waitDelay(delayMs);
      }

      if (this.closed) {
        return;
      }

      const completedAt = this.clock.now().toISOString();
      runInTransaction(this.db, () => {
        this.db
          .prepare(
            `UPDATE analysis_jobs
             SET status = 'completed', friendly_stage = 'Moments ready',
                 technical_detail = ?, progress_pct = 100, queue_position = 0,
                 eta_seconds = 0, is_congested = 0, settled_minutes = ?, completed_at = ?
             WHERE id = ?`
          )
          .run(
            `ClipType=${context.config.clipType}; Quality=${context.config.qualityMode}; Candidates=${qualifying.length}`,
            reservedMinutes,
            completedAt,
            job.id
          );

        this.analysisService.settleMinutesForJob(
          job.userId,
          job.id,
          reservedMinutes,
          billingMeta
        );
      });

      this.recalculateQueueMetrics();
      await this.analysisService.notifyJobCompleted({
        jobId: job.id,
        context,
        qualifying
      });

      this.onAnalysisCompleted?.({
        projectId: context.project.id,
        userId: context.project.userId,
        workspaceId: context.project.workspaceId,
        isTrial: context.project.isTrial,
        qualifyingCount: qualifying.length
      });
    } catch (err: unknown) {
      if (this.closed) {
        return;
      }
      const reason =
        err instanceof Error ? err.message : "Unexpected processing failure.";
      const failedAt = this.clock.now().toISOString();
      runInTransaction(this.db, () => {
        this.db
          .prepare(
            `UPDATE analysis_jobs
             SET status = 'failed', friendly_stage = 'Processing failed',
                 failure_reason = ?, queue_position = 0, eta_seconds = 0,
                 settled_minutes = 0, completed_at = ?
             WHERE id = ?`
          )
          .run(reason, failedAt, job.id);

        this.analysisService.refundMinutesForJob(
          job.userId,
          job.id,
          reservedMinutes,
          billingMeta,
          "Automatic refund after Virality background processing failure"
        );

        this.analysisService.restoreTrialAttemptOnFailure({
          userId: job.userId,
          projectId: job.projectId,
          sourceId: context.source.id
        });

        this.analytics.track({
          userId: job.userId,
          workspaceId: job.workspaceId,
          projectId: job.projectId,
          eventName: "processing_failed",
          properties: {
            jobId: job.id,
            refundedMinutes: reservedMinutes,
            reason
          }
        });
      });
      this.recalculateQueueMetrics();
    }
  }

  /**
   * Processes the next highest-priority queued job (if any) and returns its ID.
   */
  async stepNextJob(): Promise<string | null> {
    const next = this.pickNextQueuedJob();
    if (!next) {
      return null;
    }
    await this.runJobById(next.id);
    return next.id;
  }

  /**
   * Drains all currently queued jobs in priority order (`Agency > Pro > Free`)
   * and returns the list of processed job IDs in execution order.
   */
  async drain(): Promise<string[]> {
    const order: string[] = [];
    while (!this.closed) {
      const processedId = await this.stepNextJob();
      if (!processedId) {
        break;
      }
      order.push(processedId);
    }
    return order;
  }

  startBackgroundProcessing(): void {
    if (this.processing || this.closed) {
      return;
    }
    this.processing = true;
    this.currentLoopPromise = this.drain()
      .catch(() => {
        // Errors are recorded per-job on analysis_jobs.failure_reason
      })
      .finally(() => {
        this.processing = false;
        this.currentLoopPromise = null;
        if (!this.closed && this.pickNextQueuedJob()) {
          this.startBackgroundProcessing();
        }
      })
      .then(() => undefined);
  }

  async waitForIdle(): Promise<void> {
    if (this.currentLoopPromise) {
      await this.currentLoopPromise;
    }
  }
}
