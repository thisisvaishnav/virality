import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { PLANS } from "../../shared/plans.js";
import { computeRetentionMetrics } from "../../shared/retention.js";
import {
  PLAN_TIERS,
  type ClipAppearanceDto,
  type TrialStatusDto
} from "../../shared/types.js";
import type { Clock, ScoredCandidate } from "../adapters/ports.js";
import {
  isUuid,
  pgNullableTimestampSchema,
  pgTimestampSchema,
  requirePg,
  runPgTransaction,
  type PgQueryable,
  type PgSql
} from "../db/pg-client.js";
import { AppError } from "./errors.js";

export const TRIAL_MAX_SOURCE_SECONDS = 600;
export const TRIAL_MAX_CLIPS_PER_RUN = 3;
export const TRIAL_RETENTION_HOURS = 24;

export interface RequestFingerprint {
  deviceIdHash: string | null;
  ipHash: string | null;
}

const trialGuardRowSchema = z.object({
  id: z.string(),
  account_id: z.string(),
  email_normalized: z.string(),
  device_id_hash: z.string().nullable(),
  ip_hash: z.string().nullable(),
  attempt_used_at: pgNullableTimestampSchema,
  trial_expires_at: pgNullableTimestampSchema,
  created_at: pgTimestampSchema
});

const accountPlanRowSchema = z.object({
  id: z.string(),
  owner_email: z.string(),
  plan: z.enum(PLAN_TIERS),
  trial_ineligible: z.boolean()
});

function hashToken(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  return createHash("sha256").update(trimmed).digest("hex");
}

export function normalizeTrialEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function extractRequestFingerprint(
  getHeader: (name: string) => string | undefined
): RequestFingerprint {
  const deviceId = getHeader("x-device-id");
  const forwardedFor = getHeader("x-forwarded-for")?.split(",")[0];
  const ip = forwardedFor ?? getHeader("x-real-ip") ?? getHeader("cf-connecting-ip");

  return {
    deviceIdHash: hashToken(deviceId),
    ipHash: hashToken(ip)
  };
}

function tokenizeText(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3);
  return new Set(tokens);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) {
      intersection++;
    }
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function isNearDuplicateCandidate(a: ScoredCandidate, b: ScoredCandidate): boolean {
  const overlapStart = Math.max(a.startSec, b.startSec);
  const overlapEnd = Math.min(a.endSec, b.endSec);
  const overlap = Math.max(0, overlapEnd - overlapStart);

  if (overlap > 0) {
    const durA = Math.max(1, a.endSec - a.startSec);
    const durB = Math.max(1, b.endSec - b.startSec);
    const union = Math.max(a.endSec, b.endSec) - Math.min(a.startSec, b.startSec);
    const iou = union > 0 ? overlap / union : 0;
    const minCoverage = overlap / Math.min(durA, durB);

    if (iou >= 0.4 || minCoverage >= 0.5 || Math.abs(a.startSec - b.startSec) <= 15) {
      return true;
    }
  }

  const excerptSim = jaccardSimilarity(
    tokenizeText(a.transcriptExcerpt),
    tokenizeText(b.transcriptExcerpt)
  );
  const summarySim = jaccardSimilarity(tokenizeText(a.summary), tokenizeText(b.summary));

  const normExcerptA = a.transcriptExcerpt.trim().toLowerCase();
  const normExcerptB = b.transcriptExcerpt.trim().toLowerCase();
  if (normExcerptA.length > 10 && normExcerptA === normExcerptB) {
    return true;
  }

  return summarySim >= 0.85 && excerptSim >= 0.75;
}

/**
 * Owns free-trial eligibility, email + device/IP abuse guards, 10-minute source cap,
 * 3-clip diversity selection, locked capability checks, and 24-hour expiry transitions.
 */
function trialAttemptUsed(): AppError {
  return new AppError(403, "TRIAL_ATTEMPT_USED",
    "Free trial allows one clip-discovery attempt per account. Upgrade to Pro or Agency for monthly processing minutes.",
    { feature: "trial_used" });
}

export class TrialService {
  private readonly pg: PgSql | null;
  private readonly clock: Clock;

  constructor(pg: PgSql | null, clock: Clock) {
    this.pg = pg;
    this.clock = clock;
  }

  private async getAccountPlanRow(
    accountId: string,
    queryable?: PgQueryable
  ): Promise<z.infer<typeof accountPlanRowSchema> | null> {
    if (!isUuid(accountId)) {
      return null;
    }
    const q = queryable ?? requirePg(this.pg);
    const rows = await q`
      SELECT id, owner_email, plan, trial_ineligible
      FROM accounts
      WHERE id = ${accountId}
      LIMIT 1
    `;
    return rows[0] ? accountPlanRowSchema.parse(rows[0]) : null;
  }

  async isTrialUser(userId: string, queryable?: PgQueryable): Promise<boolean> {
    const account = await this.getAccountPlanRow(userId, queryable);
    return account?.plan === "free_trial";
  }

  private async findConflictingConsumedGuard(
    input: {
      emailNormalized: string;
      deviceIdHash: string | null;
      ipHash: string | null;
      excludeUserId?: string;
    },
    queryable?: PgQueryable
  ): Promise<z.infer<typeof trialGuardRowSchema> | null> {
    const q = queryable ?? requirePg(this.pg);
    const excludeId =
      input.excludeUserId && isUuid(input.excludeUserId) ? input.excludeUserId : null;

    const rows = await q`
      SELECT id, account_id, email_normalized, device_id_hash, ip_hash,
             attempt_used_at, trial_expires_at, created_at
      FROM trial_guards
      WHERE attempt_used_at IS NOT NULL
        AND (
          email_normalized = ${input.emailNormalized}
          OR (${input.deviceIdHash}::text IS NOT NULL AND device_id_hash = ${input.deviceIdHash})
          OR (${input.ipHash}::text IS NOT NULL AND ip_hash = ${input.ipHash})
        )
        ${excludeId ? q`AND account_id != ${excludeId}` : q``}
      LIMIT 1
    `;

    return rows[0] ? trialGuardRowSchema.parse(rows[0]) : null;
  }

  async assertSignupEligible(input: {
    email: string;
    fingerprint?: RequestFingerprint;
  }): Promise<void> {
    const conflict = await this.findConflictingConsumedGuard({
      emailNormalized: normalizeTrialEmail(input.email),
      deviceIdHash: input.fingerprint?.deviceIdHash ?? null,
      ipHash: input.fingerprint?.ipHash ?? null
    });

    if (conflict) {
      throw new AppError(
        403,
        "TRIAL_ABUSE_GUARD",
        "A free trial has already been used from this email, device, or network. Upgrade to Pro or Agency to continue.",
        { feature: "trial_used" }
      );
    }
  }

  async recordVerifiedTrialAccount(input: {
    userId: string;
    email: string;
    fingerprint?: RequestFingerprint;
  }): Promise<void> {
    if (!isUuid(input.userId)) {
      throw new AppError(404, "USER_NOT_FOUND", "Account not found.");
    }
    const sql = requirePg(this.pg);
    const emailNormalized = normalizeTrialEmail(input.email);
    const deviceIdHash = input.fingerprint?.deviceIdHash ?? null;
    const ipHash = input.fingerprint?.ipHash ?? null;

    const conflict = await this.findConflictingConsumedGuard({
      emailNormalized,
      deviceIdHash,
      ipHash,
      excludeUserId: input.userId
    });
    if (conflict) {
      await sql`
        UPDATE accounts SET trial_ineligible = true WHERE id = ${input.userId}
      `;
      throw new AppError(
        403,
        "TRIAL_ABUSE_GUARD",
        "A free trial has already been used from this email, device, or network. Upgrade to Pro or Agency to continue.",
        { feature: "trial_used" }
      );
    }

    const existing = await sql<Array<{ id: string }>>`
      SELECT id FROM trial_guards WHERE account_id = ${input.userId} LIMIT 1
    `;

    const nowIso = this.clock.now().toISOString();
    if (existing[0]) {
      await sql`
        UPDATE trial_guards
        SET device_id_hash = COALESCE(device_id_hash, ${deviceIdHash}),
            ip_hash = COALESCE(ip_hash, ${ipHash})
        WHERE id = ${existing[0].id}
      `;
      return;
    }

    await sql`
      INSERT INTO trial_guards (
        id, account_id, email_normalized, device_id_hash, ip_hash,
        attempt_used_at, trial_expires_at, created_at
      ) VALUES (
        ${randomUUID()}, ${input.userId}, ${emailNormalized}, ${deviceIdHash}, ${ipHash},
        NULL, NULL, ${nowIso}
      )
    `;
  }

  private async ensureGuardRow(
    queryable: PgQueryable,
    userId: string,
    email: string,
    fingerprint?: RequestFingerprint
  ): Promise<z.infer<typeof trialGuardRowSchema>> {
    const existingRows = await queryable`
      SELECT id, account_id, email_normalized, device_id_hash, ip_hash,
             attempt_used_at, trial_expires_at, created_at
      FROM trial_guards
      WHERE account_id = ${userId}
      LIMIT 1
    `;
    if (existingRows[0]) {
      const existing = trialGuardRowSchema.parse(existingRows[0]);
      const nextDevice = existing.device_id_hash ?? fingerprint?.deviceIdHash ?? null;
      const nextIp = existing.ip_hash ?? fingerprint?.ipHash ?? null;
      if (nextDevice !== existing.device_id_hash || nextIp !== existing.ip_hash) {
        await queryable`
          UPDATE trial_guards
          SET device_id_hash = ${nextDevice}, ip_hash = ${nextIp}
          WHERE id = ${existing.id}
        `;
        return { ...existing, device_id_hash: nextDevice, ip_hash: nextIp };
      }
      return existing;
    }

    const nowIso = this.clock.now().toISOString();
    const id = randomUUID();
    const emailNormalized = normalizeTrialEmail(email);
    const deviceIdHash = fingerprint?.deviceIdHash ?? null;
    const ipHash = fingerprint?.ipHash ?? null;

    await queryable`
      INSERT INTO trial_guards (
        id, account_id, email_normalized, device_id_hash, ip_hash,
        attempt_used_at, trial_expires_at, created_at
      ) VALUES (
        ${id}, ${userId}, ${emailNormalized}, ${deviceIdHash}, ${ipHash},
        NULL, NULL, ${nowIso}
      )
    `;

    return {
      id,
      account_id: userId,
      email_normalized: emailNormalized,
      device_id_hash: deviceIdHash,
      ip_hash: ipHash,
      attempt_used_at: null,
      trial_expires_at: null,
      created_at: nowIso
    };
  }

  async syncExpiry(userId?: string, queryable?: PgQueryable): Promise<void> {
    if (userId !== undefined && !isUuid(userId)) {
      return;
    }
    const q = queryable ?? requirePg(this.pg);
    const nowIso = this.clock.now().toISOString();

    const expiredProjects = userId
      ? await q<Array<{ id: string; source_id: string }>>`
          SELECT p.id, p.source_id
          FROM projects p
          JOIN accounts a ON a.id = p.account_id
          LEFT JOIN trial_guards tg ON tg.account_id = p.account_id
          WHERE p.account_id = ${userId}
            AND a.plan = 'free_trial'
            AND p.is_trial = true
            AND p.status NOT IN ('deleted', 'expired')
            AND (
              (p.expires_at IS NOT NULL AND p.expires_at <= ${nowIso}::timestamptz)
              OR (tg.trial_expires_at IS NOT NULL AND tg.trial_expires_at <= ${nowIso}::timestamptz)
            )
        `
      : await q<Array<{ id: string; source_id: string }>>`
          SELECT p.id, p.source_id
          FROM projects p
          JOIN accounts a ON a.id = p.account_id
          LEFT JOIN trial_guards tg ON tg.account_id = p.account_id
          WHERE a.plan = 'free_trial'
            AND p.is_trial = true
            AND p.status NOT IN ('deleted', 'expired')
            AND (
              (p.expires_at IS NOT NULL AND p.expires_at <= ${nowIso}::timestamptz)
              OR (tg.trial_expires_at IS NOT NULL AND tg.trial_expires_at <= ${nowIso}::timestamptz)
            )
        `;

    if (expiredProjects.length > 0) {
      const projectIds = expiredProjects.map((r) => r.id);
      const expired = await q<Array<{ source_id: string }>>`
        UPDATE projects p SET status = 'expired'
        WHERE p.id = ANY(${projectIds}::uuid[])
          AND p.is_trial AND p.status NOT IN ('deleted', 'expired')
          AND EXISTS (SELECT 1 FROM accounts a WHERE a.id = p.account_id AND a.plan = 'free_trial')
          AND (p.expires_at <= ${nowIso}::timestamptz OR EXISTS (
            SELECT 1 FROM trial_guards tg
            WHERE tg.account_id = p.account_id AND tg.trial_expires_at <= ${nowIso}::timestamptz
          ))
        RETURNING p.source_id
      `;
      if (expired.length > 0) {
        const sourceIds = expired.map((r) => r.source_id);
        await q`
          UPDATE sources s SET status = 'expired'
          WHERE s.id = ANY(${sourceIds}::uuid[])
            AND s.status NOT IN ('deleted', 'expired')
            AND EXISTS (SELECT 1 FROM accounts a WHERE a.id = s.account_id AND a.plan = 'free_trial')
            AND EXISTS (
              SELECT 1 FROM projects p WHERE p.source_id = s.id AND p.is_trial AND p.status = 'expired'
            )
        `;
      }
    }

    // Paid retention enforcement:
    // 1) After 30 days, paid sources become 'expired' (leaving unexpired clips accessible up to 90 days)
    if (userId) {
      await q`
        UPDATE sources
        SET status = 'expired'
        WHERE account_id = ${userId}
          AND status = 'ready'
          AND deleted_at IS NULL
          AND retention_expires_at IS NOT NULL
          AND retention_expires_at <= ${nowIso}::timestamptz
          AND account_id IN (SELECT id FROM accounts WHERE plan IN ('pro', 'agency'))
      `;

      // 2) After 90 days (once clips expire), paid projects also transition to 'expired'
      await q`
        UPDATE projects
        SET status = 'expired'
        WHERE account_id = ${userId}
          AND status NOT IN ('deleted', 'expired')
          AND deleted_at IS NULL
          AND clip_retention_expires_at IS NOT NULL
          AND clip_retention_expires_at <= ${nowIso}::timestamptz
          AND (source_retention_expires_at IS NULL OR source_retention_expires_at <= ${nowIso}::timestamptz)
          AND account_id IN (SELECT id FROM accounts WHERE plan IN ('pro', 'agency'))
      `;
    } else {
      await q`
        UPDATE sources
        SET status = 'expired'
        WHERE status = 'ready'
          AND deleted_at IS NULL
          AND retention_expires_at IS NOT NULL
          AND retention_expires_at <= ${nowIso}::timestamptz
          AND account_id IN (SELECT id FROM accounts WHERE plan IN ('pro', 'agency'))
      `;

      await q`
        UPDATE projects
        SET status = 'expired'
        WHERE status NOT IN ('deleted', 'expired')
          AND deleted_at IS NULL
          AND clip_retention_expires_at IS NOT NULL
          AND clip_retention_expires_at <= ${nowIso}::timestamptz
          AND (source_retention_expires_at IS NULL OR source_retention_expires_at <= ${nowIso}::timestamptz)
          AND account_id IN (SELECT id FROM accounts WHERE plan IN ('pro', 'agency'))
      `;
    }
  }

  async getTrialStatus(userId: string): Promise<TrialStatusDto> {
    const account = await this.getAccountPlanRow(userId);
    if (!account) {
      throw new AppError(404, "USER_NOT_FOUND", "Account not found.");
    }

    await this.syncExpiry(userId);

    if (account.plan !== "free_trial") {
      const planDef = PLANS[account.plan];
      return {
        isTrialUser: false,
        hasUsedAttempt: false,
        attemptUsedAt: null,
        trialExpiresAt: null,
        isExpired: false,
        trialIneligible: false,
        remainingHours: null,
        maxSourceMinutes: planDef.monthlyMinutes,
        maxClipsPerRun: planDef.maxClipsPerRun,
        retentionHours: (planDef.paidClipRetentionDays ?? 90) * 24,
        capabilities: {
          canAnalyze: true,
          canRender: true,
          canDownload: true,
          canEditBasic: true,
          canEditAdvanced: true,
          canUseAiMusic: true,
          canExport1080p: true,
          canCleanExport: true,
          canDirectPublish: true,
          canCreateWorkspace: true
        }
      };
    }

    const sql = requirePg(this.pg);
    const guardRows = await sql`
      SELECT id, account_id, email_normalized, device_id_hash, ip_hash,
             attempt_used_at, trial_expires_at, created_at
      FROM trial_guards
      WHERE account_id = ${userId}
      LIMIT 1
    `;
    const guard = guardRows[0] ? trialGuardRowSchema.parse(guardRows[0]) : null;

    const nowMs = this.clock.now().getTime();
    const attemptUsedAt = guard?.attempt_used_at ?? null;
    const trialExpiresAt = guard?.trial_expires_at ?? null;
    const isExpired = Boolean(trialExpiresAt && Date.parse(trialExpiresAt) <= nowMs);
    const remainingHours = trialExpiresAt
      ? Math.max(0, Math.ceil((Date.parse(trialExpiresAt) - nowMs) / 3_600_000))
      : null;

    return {
      isTrialUser: true,
      hasUsedAttempt: attemptUsedAt !== null,
      attemptUsedAt,
      trialExpiresAt,
      isExpired,
      trialIneligible: account.trial_ineligible,
      remainingHours,
      maxSourceMinutes: PLANS.free_trial.trialMaxSourceMinutes ?? 10,
      maxClipsPerRun: TRIAL_MAX_CLIPS_PER_RUN,
      retentionHours: TRIAL_RETENTION_HOURS,
      capabilities: {
        canAnalyze: attemptUsedAt === null && !isExpired && !account.trial_ineligible,
        canRender: !isExpired,
        canDownload: !isExpired,
        canEditBasic: !isExpired,
        canEditAdvanced: false,
        canUseAiMusic: false,
        canExport1080p: false,
        canCleanExport: false,
        canDirectPublish: false,
        canCreateWorkspace: true
      }
    };
  }

  getTrialExpiryForNewSource(): string {
    return new Date(
      this.clock.now().getTime() + TRIAL_RETENTION_HOURS * 3_600_000
    ).toISOString();
  }

  async assertTrialAnalysisEligible(input: {
    userId: string;
    selectedDurationSec: number;
    fingerprint?: RequestFingerprint;
    allowUsedAttempt?: boolean;
  }): Promise<void> {
    const account = await this.getAccountPlanRow(input.userId);
    if (!account || account.plan !== "free_trial") {
      return;
    }

    await this.syncExpiry(input.userId);

    if (account.trial_ineligible) {
      throw new AppError(
        403,
        "TRIAL_ABUSE_GUARD",
        "A free trial has already been used from this email, device, or network. Upgrade to Pro or Agency to continue.",
        { feature: "trial_used" }
      );
    }

    const sql = requirePg(this.pg);
    const guard = await this.ensureGuardRow(
      sql,
      input.userId,
      account.owner_email,
      input.fingerprint
    );

    const now = this.clock.now();
    if (guard.trial_expires_at && Date.parse(guard.trial_expires_at) <= now.getTime()) {
      throw new AppError(
        403,
        "TRIAL_EXPIRED",
        "Your 24-hour free trial has expired. Upgrade to Pro or Agency to analyze new videos; existing projects remain visible.",
        { feature: "expired" }
      );
    }

    if (!input.allowUsedAttempt && guard.attempt_used_at !== null) throw trialAttemptUsed();

    const conflict = await this.findConflictingConsumedGuard({
      emailNormalized: guard.email_normalized,
      deviceIdHash: input.fingerprint?.deviceIdHash ?? guard.device_id_hash,
      ipHash: input.fingerprint?.ipHash ?? guard.ip_hash,
      excludeUserId: input.userId
    });
    if (conflict) {
      await sql`
        UPDATE accounts SET trial_ineligible = true WHERE id = ${input.userId}
      `;
      throw new AppError(
        403,
        "TRIAL_ABUSE_GUARD",
        "A free trial has already been used from this email, device, or network. Upgrade to Pro or Agency to continue.",
        { feature: "trial_used" }
      );
    }

    if (input.selectedDurationSec > TRIAL_MAX_SOURCE_SECONDS) {
      throw new AppError(
        403,
        "TRIAL_SOURCE_CAP_EXCEEDED",
        "Free trial runs are capped at 10 source processing minutes (600 seconds). Trim the processing timeframe in Configure to 10 minutes or less, or upgrade to Pro or Agency for longer videos.",
        {
          feature: "source_cap",
          maxSourceSeconds: TRIAL_MAX_SOURCE_SECONDS,
          selectedDurationSec: input.selectedDurationSec
        }
      );
    }
  }

  async consumeTrialAttempt(
    input: {
      userId: string;
      projectId: string;
      sourceId: string;
      fingerprint?: RequestFingerprint;
      requireUnused?: boolean;
    },
    queryable?: PgQueryable
  ): Promise<void> {
    const account = await this.getAccountPlanRow(input.userId, queryable);
    if (!account || account.plan !== "free_trial") {
      return;
    }

    const sql = requirePg(this.pg);
    const execute = async (q: PgQueryable) => {
      const guard = await this.ensureGuardRow(
        q,
        input.userId,
        account.owner_email,
        input.fingerprint
      );
      if (input.requireUnused && guard.attempt_used_at !== null) throw trialAttemptUsed();
      const now = this.clock.now();
      const nowIso = now.toISOString();
      const expiresAt = new Date(
        now.getTime() + TRIAL_RETENTION_HOURS * 3_600_000
      ).toISOString();

      await q`
        UPDATE trial_guards
        SET attempt_used_at = ${nowIso},
            trial_expires_at = ${expiresAt},
            device_id_hash = COALESCE(device_id_hash, ${input.fingerprint?.deviceIdHash ?? null}),
            ip_hash = COALESCE(ip_hash, ${input.fingerprint?.ipHash ?? null})
        WHERE id = ${guard.id}
      `;

      if (isUuid(input.projectId)) {
        await q`
          UPDATE projects
          SET expires_at = ${expiresAt}
          WHERE id = ${input.projectId} AND account_id = ${input.userId}
        `;
      }

      if (isUuid(input.sourceId)) {
        await q`
          UPDATE sources
          SET retention_expires_at = ${expiresAt}
          WHERE id = ${input.sourceId} AND account_id = ${input.userId}
        `;
      }
    };

    if (queryable) {
      await execute(queryable);
    } else {
      await runPgTransaction(sql, execute);
    }
  }

  async restoreTrialAttemptOnFailure(
    input: {
      userId: string;
      projectId: string;
      sourceId: string;
    },
    queryable?: PgQueryable
  ): Promise<void> {
    const account = await this.getAccountPlanRow(input.userId, queryable);
    if (!account || account.plan !== "free_trial") {
      return;
    }

    const sql = requirePg(this.pg);
    const execute = async (q: PgQueryable) => {
      const completed = await q`
        SELECT 1 FROM analysis_jobs
        WHERE account_id = ${input.userId} AND status = 'completed'
        LIMIT 1
      `;
      if (completed[0]) {
        return;
      }

      await q`
        UPDATE trial_guards
        SET attempt_used_at = NULL,
            trial_expires_at = NULL
        WHERE account_id = ${input.userId}
      `;

      // A failed attempt restores trial eligibility, not indefinite retention
      // of an actual source file. Keep the original upload deadline.
      if (isUuid(input.sourceId)) {
        await q`
          UPDATE sources
          SET retention_expires_at = CASE
            WHEN file_path LIKE 'media:%' THEN created_at + make_interval(hours => ${TRIAL_RETENTION_HOURS}::int)
            ELSE NULL
          END
          WHERE id = ${input.sourceId} AND account_id = ${input.userId}
        `;
      }

      if (isUuid(input.projectId)) {
        await q`
          UPDATE projects p
          SET expires_at = (
            SELECT s.retention_expires_at FROM sources s
            WHERE s.id = p.source_id AND s.account_id = p.account_id AND s.file_path LIKE 'media:%'
          )
          WHERE p.id = ${input.projectId} AND p.account_id = ${input.userId}
        `;
      }
    };

    if (queryable) {
      await execute(queryable);
    } else {
      await runPgTransaction(sql, execute);
    }
  }

  async assertAiMusicAllowed(input: { userId: string; aiMusic: boolean }): Promise<void> {
    if (input.aiMusic && (await this.isTrialUser(input.userId))) {
      throw new AppError(
        403,
        "TRIAL_UPGRADE_REQUIRED",
        "AI Music requires Pro or Agency because background audio generation creates additional compute and licensing cost.",
        { feature: "ai_music" }
      );
    }
  }

  async assertAndConsumeTrialAttempt(input: {
    userId: string;
    projectId: string;
    sourceId: string;
    selectedDurationSec: number;
    fingerprint?: RequestFingerprint;
  }): Promise<void> {
    await this.assertTrialAnalysisEligible(input);
    await this.consumeTrialAttempt(input);
  }

  async assertProjectNotExpired(projectId: string, userId: string): Promise<void> {
    if (!isUuid(projectId) || !isUuid(userId)) {
      return;
    }
    if (!(await this.isTrialUser(userId))) {
      return;
    }
    await this.syncExpiry(userId);

    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT status, expires_at
      FROM projects
      WHERE id = ${projectId} AND account_id = ${userId}
      LIMIT 1
    `;
    const raw = rows[0];
    if (!raw) {
      return;
    }
    const row = z
      .object({ status: z.string(), expires_at: pgNullableTimestampSchema })
      .parse(raw);

    const nowMs = this.clock.now().getTime();
    const expired =
      row.status === "expired" ||
      (row.expires_at !== null && Date.parse(row.expires_at) <= nowMs);

    if (expired) {
      throw new AppError(
        403,
        "TRIAL_EXPIRED",
        "This 24-hour free trial project has expired. Upgrade to Pro or Agency to restore editing, rendering, downloads, and publishing.",
        { feature: "expired", projectId }
      );
    }
  }

  async assertSourceNotExpiredOrDeleted(sourceId: string, userId: string): Promise<void> {
    if (!isUuid(sourceId) || !isUuid(userId)) {
      throw new AppError(404, "SOURCE_NOT_FOUND", "Source video not found.");
    }
    await this.syncExpiry(userId);

    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT s.status, s.retention_expires_at, s.deleted_at, a.plan
      FROM sources s
      JOIN accounts a ON a.id = s.account_id
      WHERE s.id = ${sourceId} AND s.account_id = ${userId}
      LIMIT 1
    `;
    const raw = rows[0];
    if (!raw) {
      throw new AppError(404, "SOURCE_NOT_FOUND", "Source video not found.");
    }

    const row = z
      .object({
        status: z.string(),
        retention_expires_at: pgNullableTimestampSchema,
        deleted_at: pgNullableTimestampSchema,
        plan: z.string()
      })
      .parse(raw);

    if (row.status === "deleted" || row.deleted_at !== null) {
      throw new AppError(
        410,
        "SOURCE_DELETED",
        "This source video was deleted and can no longer be analyzed or rendered."
      );
    }

    const metrics = computeRetentionMetrics(
      row.retention_expires_at,
      this.clock.now().getTime(),
      row.status === "expired"
    );

    if (metrics.isExpired) {
      if (row.plan === "free_trial") {
        throw new AppError(
          403,
          "TRIAL_EXPIRED",
          "This 24-hour free trial project has expired. Upgrade to Pro or Agency to restore editing, rendering, downloads, and publishing.",
          { feature: "expired" }
        );
      }
      throw new AppError(
        403,
        "SOURCE_RETENTION_EXPIRED",
        "This source video exceeded its 30-day retention window and can no longer be analyzed or re-run. Unexpired clips remain available up to 90 days.",
        { feature: "source_expired", sourceId }
      );
    }
  }

  async assertClipNotExpired(
    clipId: string,
    projectId: string,
    userId: string
  ): Promise<void> {
    if (!isUuid(clipId) || !isUuid(projectId) || !isUuid(userId)) {
      throw new AppError(404, "CLIP_NOT_FOUND", "Clip not found.");
    }
    await this.syncExpiry(userId);
    if (await this.isTrialUser(userId)) {
      await this.assertProjectNotExpired(projectId, userId);
      return;
    }

    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT c.retention_expires_at, c.deleted_at, p.status AS project_status
      FROM clips c
      JOIN projects p ON p.id = c.project_id
      WHERE c.id = ${clipId} AND p.id = ${projectId} AND p.account_id = ${userId}
      LIMIT 1
    `;
    const raw = rows[0];
    if (!raw) {
      throw new AppError(404, "CLIP_NOT_FOUND", "Clip not found.");
    }

    const row = z
      .object({
        retention_expires_at: pgNullableTimestampSchema,
        deleted_at: pgNullableTimestampSchema,
        project_status: z.string()
      })
      .parse(raw);

    if (row.deleted_at !== null || row.project_status === "deleted") {
      throw new AppError(404, "CLIP_NOT_FOUND", "Clip not found.");
    }

    const metrics = computeRetentionMetrics(
      row.retention_expires_at,
      this.clock.now().getTime(),
      row.project_status === "expired"
    );

    if (metrics.isExpired) {
      throw new AppError(
        403,
        "CLIP_RETENTION_EXPIRED",
        "This clip exceeded its 90-day retention window and is no longer available for editing, download, or publishing.",
        { feature: "clip_expired", clipId, projectId }
      );
    }
  }

  async assertRenderCountAllowed(userId: string, clipCount: number): Promise<void> {
    if ((await this.isTrialUser(userId)) && clipCount > TRIAL_MAX_CLIPS_PER_RUN) {
      throw new AppError(
        403,
        "TRIAL_CLIP_LIMIT_EXCEEDED",
        "Free trial runs include up to 3 strong, diverse clips. Upgrade to Pro or Agency for up to 20 quality clips.",
        { maxClips: TRIAL_MAX_CLIPS_PER_RUN }
      );
    }
  }

  async assertClipEditAllowed(input: {
    userId: string;
    currentCropOffsetX: number;
    nextCropOffsetX?: number;
    currentAppearance: ClipAppearanceDto;
    nextAppearance?: Partial<ClipAppearanceDto>;
  }): Promise<void> {
    if (!(await this.isTrialUser(input.userId))) {
      return;
    }

    const cropChanged =
      input.nextCropOffsetX !== undefined &&
      input.nextCropOffsetX !== input.currentCropOffsetX;

    const app = input.nextAppearance;
    const appearanceChanged = Boolean(
      app &&
        ((app.captionStyle !== undefined &&
          app.captionStyle !== input.currentAppearance.captionStyle) ||
          (app.fontFamily !== undefined &&
            app.fontFamily !== input.currentAppearance.fontFamily) ||
          (app.primaryColor !== undefined &&
            app.primaryColor !== input.currentAppearance.primaryColor) ||
          (app.accentColor !== undefined &&
            app.accentColor !== input.currentAppearance.accentColor))
    );

    if (cropChanged || appearanceChanged) {
      throw new AppError(
        403,
        "TRIAL_UPGRADE_REQUIRED",
        "Crop reframing and custom caption styling require Pro or Agency. Free trial supports basic trim and caption text edits.",
        { feature: "edit" }
      );
    }
  }

  async assertDownloadOptionAllowed(input: {
    userId: string;
    requestedResolution?: string;
    requestedClean?: boolean;
  }): Promise<void> {
    if (!(await this.isTrialUser(input.userId))) {
      return;
    }

    if (input.requestedResolution === "1080p" || input.requestedResolution === "2160p") {
      throw new AppError(
        403,
        "TRIAL_UPGRADE_REQUIRED",
        "Higher-resolution exports require Pro or Agency. Free trial exports 720p watermarked clips.",
        { feature: "resolution_1080p" }
      );
    }

    if (input.requestedClean) {
      throw new AppError(
        403,
        "TRIAL_UPGRADE_REQUIRED",
        "Clean (no-watermark) export requires Pro or Agency.",
        { feature: "clean_export" }
      );
    }
  }

  async assertPublishAllowed(userId: string): Promise<void> {
    if (!(await this.isTrialUser(userId))) {
      return;
    }
    throw new AppError(
      403,
      "TRIAL_UPGRADE_REQUIRED",
      "Direct publishing to YouTube Shorts and Instagram Reels requires Pro or Agency.",
      { feature: "post" }
    );
  }

  selectDiverseTrialCandidates<T extends ScoredCandidate>(
    sortedQualifying: T[]
  ): T[] {
    const selected: T[] = [];
    for (const candidate of sortedQualifying) {
      if (selected.length >= TRIAL_MAX_CLIPS_PER_RUN) {
        break;
      }
      if (!selected.some((existing) => isNearDuplicateCandidate(existing, candidate))) {
        selected.push(candidate);
      }
    }
    return selected;
  }
}
