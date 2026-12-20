import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  AnalysisJobDto,
  EnqueueAnalysisResultDto,
  JobStatusResponseDto,
  QueueTier
} from "../../shared/types.js";
import type { Clock } from "../adapters/ports.js";
import {
  isUuid,
  requirePg,
  runPgTransaction,
  toPgJsonValue,
  type PgSql
} from "../db/pg-client.js";
import { toAnalysisJobDto } from "../db/analysis-job-dto.js";
import { toProjectDto, toSourceDto } from "../db/project-dtos.js";
import type { AnalysisService, AnalysisOutput, AnalyzeProjectOverrides } from "./analysis.js";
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

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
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
  private readonly pg: PgSql | null;
  private readonly clock: Clock;
  private readonly analysisService: AnalysisService;
  private readonly sourceService: SourceService;
  private readonly analytics: AnalyticsService;

  private readonly autoStart: boolean;
  private readonly congestionThreshold: number;
  private readonly stageDelayMs: number;
  private forceCongested: boolean;

  private closed = false;
  private readonly processingAbort = new AbortController();
  private processing = false;
  private currentLoopPromise: Promise<void> | null = null;
  private readonly postEnqueueTasks = new Set<Promise<void>>();
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingTimerResolve: (() => void) | null = null;
  private onAnalysisCompleted?: (input: {
    projectId: string;
    userId: string;
    workspaceId: string;
    isTrial: boolean;
    qualifyingCount: number;
  }) => void | Promise<void>;

  constructor(
    pg: PgSql | null,
    clock: Clock,
    analysisService: AnalysisService,
    sourceService: SourceService,
    analytics: AnalyticsService,
    options: QueueOptions = {}
  ) {
    this.pg = pg;
    this.clock = clock;
    this.analysisService = analysisService;
    this.sourceService = sourceService;
    this.analytics = analytics;
    this.autoStart = options.autoStart ?? true;
    this.congestionThreshold = Math.max(2, options.congestionThreshold ?? 2);
    this.stageDelayMs = Math.max(0, options.stageDelayMs ?? 30);
    this.forceCongested = options.forceCongested ?? false;
  }

  async setForceCongested(congested: boolean): Promise<void> {
    this.forceCongested = congested;
    if (!this.closed) {
      await this.recalculateQueueMetrics();
    }
  }

  setOnAnalysisCompleted(
    handler: (input: {
      projectId: string;
      userId: string;
      workspaceId: string;
      isTrial: boolean;
      qualifyingCount: number;
    }) => void | Promise<void>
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
    this.processingAbort.abort();
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.pendingTimerResolve) {
      this.pendingTimerResolve();
      this.pendingTimerResolve = null;
    }
  }

  private async getQueueEstimates(sql: PgSql) {
    const rows = await sql<Array<{
      id: string;
      status: string;
      queue_tier: QueueTier;
      timeframe_start_sec: number;
      timeframe_end_sec: number;
    }>>`
      SELECT id, status, queue_tier, timeframe_start_sec, timeframe_end_sec
      FROM analysis_jobs
      WHERE status = 'queued' OR status = ANY(${ACTIVE_STATUSES}::text[])
      ORDER BY (status = 'queued'), CASE queue_tier WHEN 'agency' THEN 3 WHEN 'pro' THEN 2 ELSE 1 END DESC,
        created_at ASC, seq ASC
    `;
    const isCongested = this.forceCongested || rows.length >= this.congestionThreshold;
    let aheadSec = 0;
    let position = 0;
    return rows.map((row) => {
      const baseSec = computeBaseEtaSeconds(row.timeframe_start_sec, row.timeframe_end_sec);
      const queued = row.status === "queued";
      const remaining = queued ? baseSec : Math.max(1, Math.round(baseSec * (REMAINING_FACTOR_BY_STATUS[row.status] ?? 0.5)));
      const queuePosition = queued ? ++position : 0;
      const etaSeconds = queued
        ? aheadSec + remaining + (isCongested && row.queue_tier === "free" ? 15 : 0)
        : remaining;
      aheadSec += remaining;
      return { id: row.id, status: row.status, queuePosition, etaSeconds, isCongested };
    });
  }

  async recalculateQueueMetrics(): Promise<void> {
    if (this.closed || !this.pg) return;
    const sql = this.pg;
    try {
      const estimates = await this.getQueueEstimates(sql);
      if (this.closed || estimates.length === 0) return;
      await sql`
        WITH estimates AS (
          SELECT * FROM jsonb_to_recordset(${sql.json(toPgJsonValue(estimates))}::jsonb)
          AS e(id uuid, status text, "queuePosition" int, "etaSeconds" int, "isCongested" boolean)
        ),
        unlocked AS (
          SELECT j.id, e.status, e."queuePosition", e."etaSeconds", e."isCongested"
          FROM analysis_jobs j JOIN estimates e ON j.id = e.id AND j.status = e.status
          FOR UPDATE OF j SKIP LOCKED
        )
        UPDATE analysis_jobs j SET queue_position = u."queuePosition",
          eta_seconds = u."etaSeconds", is_congested = u."isCongested"
        FROM unlocked u WHERE j.id = u.id AND j.status = u.status
      `;
    } catch (error) {
      if (!this.closed) throw error;
    }
  }

  private async getAcceptedJob(jobId: string, projectId: string, userId: string): Promise<EnqueueAnalysisResultDto | null> {
    const sql = requirePg(this.pg);
    const [row] = await sql`
      SELECT * FROM analysis_jobs WHERE id = ${jobId} AND project_id = ${projectId} AND account_id = ${userId}
    `;
    if (!row) return null;
    const job = toAnalysisJobDto(row);
    const { project, source } = await this.sourceService.getProjectAndSource(projectId, userId);
    this.resumeQueuedWork(job);
    return { job, project, source, congestionNotice: buildCongestionNotice(job) };
  }

  async enqueueJob(input: {
    projectId: string;
    userId: string;
    overrides?: AnalyzeProjectOverrides;
    fingerprint?: RequestFingerprint;
    requestId?: string;
  }): Promise<EnqueueAnalysisResultDto> {
    const replay = () => input.requestId ? this.getAcceptedJob(input.requestId, input.projectId, input.userId) : null;
    const prior = await replay();
    if (prior) return prior;
    const context = await this.analysisService.prepareAnalysisContext({ ...input, reuseActiveTrialAttempt: true }).then((value) => {
      if (!this.analysisService.usesStagedYouTubeAudio(value.source.kind)) {
        this.analysisService.assertWithinBalance(value.costPreview);
      }
      return value;
    }).catch(async (error: unknown) => {
      const committed = await replay();
      if (committed) return committed;
      throw error;
    });
    if ("job" in context) return context;
    const { project, config, queueTier } = context;
    const coalesce = this.analysisService.usesStagedYouTubeAudio(context.source.kind);
    const jobId = input.requestId ?? randomUUID();
    const nowIso = this.clock.now().toISOString();
    const initialEta = computeBaseEtaSeconds(
      config.timeframeStartSec,
      config.timeframeEndSec
    );
    const sql = requirePg(this.pg);

    const accepted = await runPgTransaction(sql, async (tx) => {
      if (input.requestId || coalesce) {
        await tx`SELECT id FROM projects WHERE id = ${project.id} AND account_id = ${input.userId} FOR UPDATE`;
      }
      if (input.requestId) {
        const [existing] = await tx`SELECT id FROM analysis_jobs WHERE id = ${jobId} AND project_id = ${project.id} AND account_id = ${input.userId}`;
        if (existing) return null;
      }
      if (coalesce) {
        const [active] = await tx`
          SELECT * FROM analysis_jobs
          WHERE project_id = ${project.id} AND account_id = ${input.userId}
            AND workspace_id = ${project.workspaceId} AND config = ${tx.json(toPgJsonValue(config))}::jsonb
            AND status = ANY(${['queued', ...ACTIVE_STATUSES]}::text[])
          ORDER BY seq LIMIT 1
        `;
        if (active) {
          const job = toAnalysisJobDto(active);
          return { result: { job, project, source: context.source, congestionNotice: buildCongestionNotice(job) },
            costPreview: null };
        }
      }
      // A previous worker may have completed and persisted coverage while we waited.
      const costPreview = coalesce ? await this.analysisService.refreshAnalysisCost(context, tx) : context.costPreview;
      if (coalesce) this.analysisService.assertWithinBalance(costPreview);
      const billingMeta = await this.analysisService.reserveMinutesForJob(
        input.userId,
        jobId,
        costPreview.billedMinutes,
        tx
      );

      const [jobRow] = await tx`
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
          'queued',
          'Queued',
          ${`Queued for ${config.clipType} (${config.qualityMode}); Timeframe=${config.timeframeStartSec}s-${config.timeframeEndSec}s`},
          0,
          ${queueTier},
          1,
          ${initialEta},
          false,
          NULL,
          NULL,
          NULL,
          ${nowIso}
        ) RETURNING *
      `;

      await this.analysisService.consumeTrialAttemptForContext(context, input.fingerprint, tx, coalesce);
      const [projectRow] = await tx`
        UPDATE projects
        SET status = 'queued'
        WHERE id = ${project.id} AND account_id = ${input.userId}
        RETURNING *
      `;
      const [sourceRow] = await tx`
        SELECT * FROM sources WHERE id = ${context.source.id} AND account_id = ${input.userId}
      `;
      const now = this.clock.now().getTime();
      const job = toAnalysisJobDto(jobRow);
      return {
        result: {
          job,
          project: toProjectDto(projectRow, now),
          source: toSourceDto(sourceRow, now),
          congestionNotice: buildCongestionNotice(job)
        },
        costPreview
      };
    });

    if (!accepted) {
      const committed = await replay();
      if (committed) return committed;
      throw new AppError(409, "JOB_NOT_FOUND", "The original job is no longer available.");
    }
    if (this.autoStart) {
      this.startBackgroundProcessing();
    }
    const { costPreview } = accepted;
    if (!costPreview) return accepted.result;
    this.trackPostEnqueue("analytics", () => this.analytics.track({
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
        reusedMinutes: costPreview.reusedMinutes,
        async: true
      }
    }));
    this.trackPostEnqueue("metrics", () => this.recalculateQueueMetrics());

    return accepted.result;
  }

  async waitForStagedAnalysis(job: AnalysisJobDto, signal?: AbortSignal): Promise<AnalysisJobDto> {
    const timeout = AbortSignal.timeout(31 * 60_000);
    const wait = AbortSignal.any([timeout, this.processingAbort.signal, ...(signal ? [signal] : [])]);
    if (!this.autoStart) await this.drain();
    const sql = requirePg(this.pg);
    while (true) {
      wait.throwIfAborted();
      const [row] = await sql`SELECT * FROM analysis_jobs WHERE id = ${job.id} AND account_id = ${job.userId}`;
      if (!row) throw new AppError(404, "JOB_NOT_FOUND", "Processing job not found.");
      const current = toAnalysisJobDto(row);
      if (current.status === "completed" || current.status === "failed") return current;
      await sleep(100, undefined, { signal: wait });
    }
  }

  private trackPostEnqueue(name: string, work: () => Promise<unknown>): void {
    const task = work().then(() => undefined, (error: unknown) => {
      console.warn("Queue post-enqueue task failed", { task: name, errorType: error instanceof Error ? error.name : "unknown" });
    }).finally(() => this.postEnqueueTasks.delete(task));
    this.postEnqueueTasks.add(task);
  }

  resumeQueuedWork(job: AnalysisJobDto): void {
    if (this.autoStart && job.status === "queued") this.startBackgroundProcessing();
  }

  async getJobStatus(
    jobId: string,
    userId: string,
    seatId: string | null = null
  ): Promise<JobStatusResponseDto> {
    if (!isUuid(jobId) || !isUuid(userId)) {
      throw new AppError(404, "JOB_NOT_FOUND", "Processing job not found.");
    }
    const sql = requirePg(this.pg);

    const jobRows = await sql`
      SELECT * FROM analysis_jobs
      WHERE id = ${jobId} AND account_id = ${userId}
      LIMIT 1
    `;
    const rawJob = jobRows[0];
    if (!rawJob) {
      throw new AppError(404, "JOB_NOT_FOUND", "Processing job not found.");
    }

    let job = toAnalysisJobDto(rawJob);
    if (job.status === "queued" || ACTIVE_STATUSES.includes(job.status)) {
      const estimate = (await this.getQueueEstimates(sql)).find((entry) => entry.id === job.id && entry.status === job.status);
      if (estimate) {
        const { queuePosition, etaSeconds, isCongested } = estimate;
        job = { ...job, queuePosition, etaSeconds, isCongested };
      }
    }
    const details = await this.sourceService.getProjectAndSource(job.projectId, userId);

    let hideWaitingGame = false;
    if (seatId !== null && isUuid(seatId)) {
      const seatPrefRows = await sql<Array<{ hide_waiting_game: boolean }>>`
        SELECT hide_waiting_game
        FROM account_seats
        WHERE id = ${seatId} AND account_id = ${userId}
        LIMIT 1
      `;
      hideWaitingGame = seatPrefRows[0]?.hide_waiting_game === true;
    } else {
      const accountPrefRows = await sql<Array<{ hide_waiting_game: boolean }>>`
        SELECT hide_waiting_game
        FROM accounts
        WHERE id = ${userId}
        LIMIT 1
      `;
      hideWaitingGame = accountPrefRows[0]?.hide_waiting_game === true;
    }

    return {
      job,
      project: details.project,
      source: details.source,
      hideWaitingGame,
      congestionNotice: buildCongestionNotice(job)
    };
  }

  async listJobsForUser(
    userId: string,
    workspaceId?: string
  ): Promise<AnalysisJobDto[]> {
    if (!isUuid(userId)) {
      return [];
    }
    if (workspaceId !== undefined && !isUuid(workspaceId)) {
      return [];
    }
    const sql = requirePg(this.pg);

    const rows = workspaceId
      ? await sql`
          SELECT aj.*
          FROM analysis_jobs aj
          JOIN projects p ON p.id = aj.project_id
          WHERE aj.account_id = ${userId}
            AND aj.workspace_id = ${workspaceId}
            AND p.deleted_at IS NULL
            AND p.status != 'deleted'
          ORDER BY aj.created_at DESC, aj.seq DESC
        `
      : await sql`
          SELECT aj.*
          FROM analysis_jobs aj
          JOIN projects p ON p.id = aj.project_id
          WHERE aj.account_id = ${userId}
            AND p.deleted_at IS NULL
            AND p.status != 'deleted'
          ORDER BY aj.created_at DESC, aj.seq DESC
        `;

    return rows.map(toAnalysisJobDto);
  }

  private async pickNextQueuedJob(): Promise<AnalysisJobDto | null> {
    if (this.closed || !this.pg) {
      return null;
    }
    try {
      const rows = await this.pg`
        SELECT aj.*
        FROM analysis_jobs aj
        JOIN projects p ON p.id = aj.project_id
        WHERE aj.status = 'queued'
          AND p.deleted_at IS NULL
          AND p.status != 'deleted'
        ORDER BY
          CASE aj.queue_tier WHEN 'agency' THEN 3 WHEN 'pro' THEN 2 ELSE 1 END DESC,
          aj.created_at ASC,
          aj.seq ASC
        LIMIT 1
      `;
      return rows[0] ? toAnalysisJobDto(rows[0]) : null;
    } catch {
      return null;
    }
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
    if (this.closed || !this.pg || !isUuid(jobId)) {
      return;
    }
    const sql = this.pg;

    const rows = await sql`
      SELECT aj.*, p.source_id AS processing_source_id FROM analysis_jobs aj
      JOIN projects p ON p.id = aj.project_id AND p.account_id = aj.account_id
      WHERE aj.id = ${jobId} AND aj.status = 'queued' LIMIT 1
    `;
    const raw = rows[0] as
      | (Record<string, unknown> & {
          reserved_minutes?: number;
          billing_meta?: unknown;
          processing_source_id: string;
        })
      | undefined;
    if (!raw || this.closed) {
      return;
    }

    const job = toAnalysisJobDto(raw);
    const reservedMinutes = raw.reserved_minutes ?? job.billedMinutes;
    const unwrappedMeta = raw.billing_meta ? unwrapJson(raw.billing_meta) : null;
    const billingMeta: JobBillingMeta = unwrappedMeta
      ? (unwrappedMeta as JobBillingMeta)
      : { monthlyReserved: reservedMinutes, topupAllocations: [], renderRefundedMinutes: 0 };

    const delayMs = this.getStageDelayMsForTier(job.queueTier, job.isCongested);

    let analysisOutput: AnalysisOutput | null = null;
    type FilteredCandidates = Awaited<
      ReturnType<AnalysisService["filterAndRankCandidates"]>
    >;
    let qualifying: FilteredCandidates["qualifying"] = [];
    let weaker: FilteredCandidates["weaker"] = [];

    let settled = false;
    try {
      const claimed = await sql`
        UPDATE analysis_jobs
        SET started_at = COALESCE(started_at, ${this.clock.now().toISOString()}),
            status = 'fetching'
        WHERE id = ${job.id} AND status = 'queued'
        RETURNING id
      `;
      if (claimed.length === 0) return;
      this.processingAbort.signal.throwIfAborted();
      const context = await this.analysisService.prepareAnalysisContext({
        projectId: job.projectId, userId: job.userId, validateTrial: false
      });
      if (this.analysisService.usesStagedYouTubeAudio(context.source.kind)) {
        const snapshot = unwrapJson(raw.config) as Record<string, unknown> | null;
        if (!snapshot || Object.entries(context.config).some(([key, value]) => canonicalJson(snapshot[key]) !== canonicalJson(value))) {
          throw new Error("The clip settings changed before analysis started. Start a new analysis with the current settings.");
        }
      }
      this.processingAbort.signal.throwIfAborted();
      await sql`
        UPDATE projects SET status = 'processing'
        WHERE id = ${job.projectId} AND account_id = ${job.userId}
          AND status IN ('queued', 'processing')
      `;
      for (const stage of PIPELINE_STAGES) {
        this.processingAbort.signal.throwIfAborted();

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

        const stagedTranscript = this.analysisService.usesStagedYouTubeTranscript(context.source.kind);
        const friendlyStage = stagedTranscript && stage.status === "fetching" ? "Checking captions"
          : stagedTranscript && stage.status === "rendering" ? "Saving moments" : stage.friendlyStage;
        await sql`
          UPDATE analysis_jobs
          SET status = ${stage.status},
              friendly_stage = ${friendlyStage},
              technical_detail = ${detail},
              progress_pct = ${stage.progressPct}
          WHERE id = ${job.id}
        `;

        await this.recalculateQueueMetrics();

        if (stage.status === "transcribing") {
          analysisOutput =
            await this.analysisService.executeTranscriptionScoring(
              context, this.processingAbort.signal, async (fraction) => {
                this.processingAbort.signal.throwIfAborted();
                if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) return;
                const nextProgress = stage.progressPct + Math.floor(fraction * 21);
                await sql`
                  UPDATE analysis_jobs
                  SET progress_pct = GREATEST(progress_pct, ${nextProgress})
                  WHERE id = ${job.id} AND status = 'transcribing'
                `;
              }
            );
        } else if (stage.status === "scoring" && analysisOutput) {
          const filtered = await this.analysisService.filterAndRankCandidates(
            analysisOutput,
            context.config.qualityMode,
            context.project.userId,
            context.config.requestedClipCount
          );
          qualifying = filtered.qualifying;
          weaker = filtered.weaker;
        }

        await this.waitDelay(delayMs);
      }

      this.processingAbort.signal.throwIfAborted();

      const completedAt = this.clock.now().toISOString();
      const output = analysisOutput;
      if (!output) throw new Error("Analysis did not return a result.");
      await runPgTransaction(sql, async (tx) => {
        await this.analysisService.persistCandidatesAndCache({
          jobId: job.id, context, analysisOutput: output, qualifying, weaker, nowIso: completedAt
        }, tx);
        await tx`
          UPDATE analysis_jobs
          SET status = 'completed',
              friendly_stage = 'Moments ready',
              technical_detail = ${`ClipType=${context.config.clipType}; Quality=${context.config.qualityMode}; Candidates=${qualifying.length}`},
              progress_pct = 100,
              queue_position = 0,
              eta_seconds = 0,
              is_congested = false,
              settled_minutes = ${reservedMinutes},
              completed_at = ${completedAt}
          WHERE id = ${job.id}
        `;

        await this.analysisService.settleMinutesForJob(
          job.userId,
          job.id,
          reservedMinutes,
          billingMeta,
          tx
        );
      });

      settled = true;
      await this.recalculateQueueMetrics();
      if (this.closed) {
        return;
      }
      await this.analysisService.notifyJobCompleted({
        jobId: job.id,
        context,
        qualifying
      });

      if (this.analysisService.usesStagedYouTubeTranscript(context.source.kind)) return;
      await this.onAnalysisCompleted?.({
        projectId: context.project.id,
        userId: context.project.userId,
        workspaceId: context.project.workspaceId,
        isTrial: context.project.isTrial,
        qualifyingCount: qualifying.length
      });
    } catch (err: unknown) {
      if (settled) {
        console.warn("Analysis completed, but a post-completion action failed.");
        return;
      }
      const reason = this.processingAbort.signal.aborted ? "Analysis was cancelled during local shutdown."
        : err instanceof Error ? err.message : "Unexpected processing failure.";
      const failedAt = this.clock.now().toISOString();
      try {
        const failed = await runPgTransaction(sql, async (tx) => {
          const updated = await tx`
            UPDATE analysis_jobs
            SET status = 'failed',
                friendly_stage = 'Processing failed',
                failure_reason = ${reason},
                queue_position = 0,
                eta_seconds = 0,
                settled_minutes = 0,
                completed_at = ${failedAt}
            WHERE id = ${job.id} AND status NOT IN ('completed', 'failed')
            RETURNING id
          `;
          if (updated.length === 0) return false;

          await this.analysisService.refundMinutesForJob(
            job.userId,
            job.id,
            reservedMinutes,
            billingMeta,
            "Automatic refund after Virality background processing failure",
            tx
          );
          return true;
        });
        if (!failed) return;

        await this.analysisService.restoreTrialAttemptOnFailure({
          userId: job.userId,
          projectId: job.projectId,
          sourceId: raw.processing_source_id
        });

        await this.analytics.track({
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
        await this.recalculateQueueMetrics();
      } catch {
        // Ignore if closed during failure cleanup
      }
    }
  }

  /**
   * Processes the next highest-priority queued job (if any) and returns its ID.
   */
  /** Run under the single native worker lease, before accepting new requests. */
  async recoverInterruptedJobs(): Promise<void> {
    const sql = requirePg(this.pg);
    await sql`
      UPDATE analysis_jobs
      SET status = 'queued', friendly_stage = 'Waiting to restart',
          technical_detail = NULL, started_at = NULL, queue_position = 0,
          eta_seconds = 0, progress_pct = 0
      WHERE status = ANY(${ACTIVE_STATUSES}::text[])
    `;
    await this.recalculateQueueMetrics();
  }

  async stepNextJob(): Promise<string | null> {
    const next = await this.pickNextQueuedJob();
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
      .finally(async () => {
        this.processing = false;
        this.currentLoopPromise = null;
        if (!this.closed && (await this.pickNextQueuedJob())) {
          this.startBackgroundProcessing();
        }
      })
      .then(() => undefined);
  }

  async waitForIdle(): Promise<void> {
    await Promise.all([this.currentLoopPromise, ...this.postEnqueueTasks]);
  }
}
