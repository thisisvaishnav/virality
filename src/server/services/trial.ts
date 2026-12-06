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
import { runInTransaction, type AppDatabase } from "../db/database.js";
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
  user_id: z.string(),
  email_normalized: z.string(),
  device_id_hash: z.string().nullable(),
  ip_hash: z.string().nullable(),
  attempt_used_at: z.string().nullable(),
  trial_expires_at: z.string().nullable(),
  created_at: z.string()
});

const userPlanRowSchema = z.object({
  id: z.string(),
  email: z.string(),
  plan: z.enum(PLAN_TIERS)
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
export class TrialService {
  private readonly db: AppDatabase;
  private readonly clock: Clock;

  constructor(db: AppDatabase, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  private getUserPlanRow(userId: string): z.infer<typeof userPlanRowSchema> | null {
    const raw = this.db
      .prepare(`SELECT id, email, plan FROM users WHERE id = ?`)
      .get(userId);
    return raw ? userPlanRowSchema.parse(raw) : null;
  }

  isTrialUser(userId: string): boolean {
    const user = this.getUserPlanRow(userId);
    return user?.plan === "free_trial";
  }

  private findConflictingConsumedGuard(input: {
    emailNormalized: string;
    deviceIdHash: string | null;
    ipHash: string | null;
    excludeUserId?: string;
  }): z.infer<typeof trialGuardRowSchema> | null {
    const conditions: string[] = ["email_normalized = ?"];
    const params: string[] = [input.emailNormalized];

    if (input.deviceIdHash) {
      conditions.push("device_id_hash = ?");
      params.push(input.deviceIdHash);
    }
    if (input.ipHash) {
      conditions.push("ip_hash = ?");
      params.push(input.ipHash);
    }

    const excludeSql = input.excludeUserId ? "AND user_id != ?" : "";
    if (input.excludeUserId) {
      params.push(input.excludeUserId);
    }

    const raw = this.db
      .prepare(
        `SELECT * FROM trial_guards
         WHERE attempt_used_at IS NOT NULL
           AND (${conditions.join(" OR ")})
           ${excludeSql}
         LIMIT 1`
      )
      .get(...params);

    return raw ? trialGuardRowSchema.parse(raw) : null;
  }

  assertSignupEligible(input: {
    email: string;
    fingerprint?: RequestFingerprint;
  }): void {
    const conflict = this.findConflictingConsumedGuard({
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

  recordVerifiedTrialAccount(input: {
    userId: string;
    email: string;
    fingerprint?: RequestFingerprint;
  }): void {
    const emailNormalized = normalizeTrialEmail(input.email);
    const deviceIdHash = input.fingerprint?.deviceIdHash ?? null;
    const ipHash = input.fingerprint?.ipHash ?? null;

    const conflict = this.findConflictingConsumedGuard({
      emailNormalized,
      deviceIdHash,
      ipHash,
      excludeUserId: input.userId
    });
    if (conflict) {
      throw new AppError(
        403,
        "TRIAL_ABUSE_GUARD",
        "A free trial has already been used from this email, device, or network. Upgrade to Pro or Agency to continue.",
        { feature: "trial_used" }
      );
    }

    const existing = this.db
      .prepare(`SELECT id FROM trial_guards WHERE user_id = ? LIMIT 1`)
      .get(input.userId) as { id: string } | undefined;

    const nowIso = this.clock.now().toISOString();
    if (existing) {
      this.db
        .prepare(
          `UPDATE trial_guards
           SET device_id_hash = COALESCE(device_id_hash, ?),
               ip_hash = COALESCE(ip_hash, ?)
           WHERE id = ?`
        )
        .run(deviceIdHash, ipHash, existing.id);
      return;
    }

    this.db
      .prepare(
        `INSERT INTO trial_guards (
          id, user_id, email_normalized, device_id_hash, ip_hash,
          attempt_used_at, trial_expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`
      )
      .run(randomUUID(), input.userId, emailNormalized, deviceIdHash, ipHash, nowIso);
  }

  private ensureGuardRow(
    userId: string,
    email: string,
    fingerprint?: RequestFingerprint
  ): z.infer<typeof trialGuardRowSchema> {
    const existingRaw = this.db
      .prepare(`SELECT * FROM trial_guards WHERE user_id = ? LIMIT 1`)
      .get(userId);
    if (existingRaw) {
      const existing = trialGuardRowSchema.parse(existingRaw);
      const nextDevice = existing.device_id_hash ?? fingerprint?.deviceIdHash ?? null;
      const nextIp = existing.ip_hash ?? fingerprint?.ipHash ?? null;
      if (nextDevice !== existing.device_id_hash || nextIp !== existing.ip_hash) {
        this.db
          .prepare(`UPDATE trial_guards SET device_id_hash = ?, ip_hash = ? WHERE id = ?`)
          .run(nextDevice, nextIp, existing.id);
        return { ...existing, device_id_hash: nextDevice, ip_hash: nextIp };
      }
      return existing;
    }

    const nowIso = this.clock.now().toISOString();
    const id = randomUUID();
    const emailNormalized = normalizeTrialEmail(email);
    const deviceIdHash = fingerprint?.deviceIdHash ?? null;
    const ipHash = fingerprint?.ipHash ?? null;

    this.db
      .prepare(
        `INSERT INTO trial_guards (
          id, user_id, email_normalized, device_id_hash, ip_hash,
          attempt_used_at, trial_expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`
      )
      .run(id, userId, emailNormalized, deviceIdHash, ipHash, nowIso);

    return {
      id,
      user_id: userId,
      email_normalized: emailNormalized,
      device_id_hash: deviceIdHash,
      ip_hash: ipHash,
      attempt_used_at: null,
      trial_expires_at: null,
      created_at: nowIso
    };
  }

  syncExpiry(userId?: string): void {
    const nowIso = this.clock.now().toISOString();

    const expiredProjects = userId
      ? (this.db
          .prepare(
            `SELECT p.id, p.source_id
             FROM projects p
             JOIN users u ON u.id = p.user_id
             LEFT JOIN trial_guards tg ON tg.user_id = p.user_id
             WHERE p.user_id = ?
               AND u.plan = 'free_trial'
               AND p.is_trial = 1
               AND p.status NOT IN ('deleted', 'expired')
               AND (
                 (p.expires_at IS NOT NULL AND p.expires_at <= ?)
                 OR (tg.trial_expires_at IS NOT NULL AND tg.trial_expires_at <= ?)
               )`
          )
          .all(userId, nowIso, nowIso) as Array<{ id: string; source_id: string }>)
      : (this.db
          .prepare(
            `SELECT p.id, p.source_id
             FROM projects p
             JOIN users u ON u.id = p.user_id
             LEFT JOIN trial_guards tg ON tg.user_id = p.user_id
             WHERE u.plan = 'free_trial'
               AND p.is_trial = 1
               AND p.status NOT IN ('deleted', 'expired')
               AND (
                 (p.expires_at IS NOT NULL AND p.expires_at <= ?)
                 OR (tg.trial_expires_at IS NOT NULL AND tg.trial_expires_at <= ?)
               )`
          )
          .all(nowIso, nowIso) as Array<{ id: string; source_id: string }>);

    if (expiredProjects.length > 0) {
      const markProjectExpired = this.db.prepare(
        `UPDATE projects SET status = 'expired' WHERE id = ? AND status NOT IN ('deleted', 'expired')`
      );
      const markSourceExpired = this.db.prepare(
        `UPDATE sources SET status = 'expired' WHERE id = ? AND status NOT IN ('deleted', 'expired')`
      );

      for (const row of expiredProjects) {
        markProjectExpired.run(row.id);
        markSourceExpired.run(row.source_id);
      }
    }

    // Paid retention enforcement:
    // 1) After 30 days, paid sources become 'expired' (leaving unexpired clips accessible up to 90 days)
    if (userId) {
      this.db
        .prepare(
          `UPDATE sources
           SET status = 'expired'
           WHERE user_id = ?
             AND status = 'ready'
             AND deleted_at IS NULL
             AND retention_expires_at IS NOT NULL
             AND retention_expires_at <= ?
             AND user_id IN (SELECT id FROM users WHERE plan IN ('pro', 'agency'))`
        )
        .run(userId, nowIso);

      // 2) After 90 days (once clips expire), paid projects also transition to 'expired'
      this.db
        .prepare(
          `UPDATE projects
           SET status = 'expired'
           WHERE user_id = ?
             AND status NOT IN ('deleted', 'expired')
             AND deleted_at IS NULL
             AND clip_retention_expires_at IS NOT NULL
             AND clip_retention_expires_at <= ?
             AND (source_retention_expires_at IS NULL OR source_retention_expires_at <= ?)
             AND user_id IN (SELECT id FROM users WHERE plan IN ('pro', 'agency'))`
        )
        .run(userId, nowIso, nowIso);
    } else {
      this.db
        .prepare(
          `UPDATE sources
           SET status = 'expired'
           WHERE status = 'ready'
             AND deleted_at IS NULL
             AND retention_expires_at IS NOT NULL
             AND retention_expires_at <= ?
             AND user_id IN (SELECT id FROM users WHERE plan IN ('pro', 'agency'))`
        )
        .run(nowIso);

      this.db
        .prepare(
          `UPDATE projects
           SET status = 'expired'
           WHERE status NOT IN ('deleted', 'expired')
             AND deleted_at IS NULL
             AND clip_retention_expires_at IS NOT NULL
             AND clip_retention_expires_at <= ?
             AND (source_retention_expires_at IS NULL OR source_retention_expires_at <= ?)
             AND user_id IN (SELECT id FROM users WHERE plan IN ('pro', 'agency'))`
        )
        .run(nowIso, nowIso);
    }
  }

  getTrialStatus(userId: string): TrialStatusDto {
    const user = this.getUserPlanRow(userId);
    if (!user) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }

    if (user.plan !== "free_trial") {
      this.syncExpiry(userId);
      const planDef = PLANS[user.plan];
      return {
        isTrialUser: false,
        hasUsedAttempt: false,
        attemptUsedAt: null,
        trialExpiresAt: null,
        isExpired: false,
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

    this.syncExpiry(userId);

    const rawGuard = this.db
      .prepare(`SELECT * FROM trial_guards WHERE user_id = ? LIMIT 1`)
      .get(userId);
    const guard = rawGuard ? trialGuardRowSchema.parse(rawGuard) : null;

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
      remainingHours,
      maxSourceMinutes: PLANS.free_trial.trialMaxSourceMinutes ?? 10,
      maxClipsPerRun: TRIAL_MAX_CLIPS_PER_RUN,
      retentionHours: TRIAL_RETENTION_HOURS,
      capabilities: {
        canAnalyze: attemptUsedAt === null && !isExpired,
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

  assertTrialAnalysisEligible(input: {
    userId: string;
    selectedDurationSec: number;
    fingerprint?: RequestFingerprint;
  }): void {
    const user = this.getUserPlanRow(input.userId);
    if (!user || user.plan !== "free_trial") {
      return;
    }

    this.syncExpiry(input.userId);
    const guard = this.ensureGuardRow(input.userId, user.email, input.fingerprint);

    const now = this.clock.now();
    if (guard.trial_expires_at && Date.parse(guard.trial_expires_at) <= now.getTime()) {
      throw new AppError(
        403,
        "TRIAL_EXPIRED",
        "Your 24-hour free trial has expired. Upgrade to Pro or Agency to analyze new videos; existing projects remain visible.",
        { feature: "expired" }
      );
    }

    if (guard.attempt_used_at !== null) {
      throw new AppError(
        403,
        "TRIAL_ATTEMPT_USED",
        "Free trial allows one clip-discovery attempt per account. Upgrade to Pro or Agency for monthly processing minutes.",
        { feature: "trial_used" }
      );
    }

    const conflict = this.findConflictingConsumedGuard({
      emailNormalized: guard.email_normalized,
      deviceIdHash: input.fingerprint?.deviceIdHash ?? guard.device_id_hash,
      ipHash: input.fingerprint?.ipHash ?? guard.ip_hash,
      excludeUserId: input.userId
    });
    if (conflict) {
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

  consumeTrialAttempt(input: {
    userId: string;
    projectId: string;
    sourceId: string;
    fingerprint?: RequestFingerprint;
  }): void {
    const user = this.getUserPlanRow(input.userId);
    if (!user || user.plan !== "free_trial") {
      return;
    }

    const guard = this.ensureGuardRow(input.userId, user.email, input.fingerprint);
    const now = this.clock.now();
    const nowIso = now.toISOString();
    const expiresAt = new Date(
      now.getTime() + TRIAL_RETENTION_HOURS * 3_600_000
    ).toISOString();

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE trial_guards
           SET attempt_used_at = ?,
               trial_expires_at = ?,
               device_id_hash = COALESCE(device_id_hash, ?),
               ip_hash = COALESCE(ip_hash, ?)
           WHERE id = ?`
        )
        .run(
          nowIso,
          expiresAt,
          input.fingerprint?.deviceIdHash ?? null,
          input.fingerprint?.ipHash ?? null,
          guard.id
        );

      this.db
        .prepare(`UPDATE projects SET expires_at = ? WHERE id = ? AND user_id = ?`)
        .run(expiresAt, input.projectId, input.userId);

      this.db
        .prepare(`UPDATE sources SET retention_expires_at = ? WHERE id = ? AND user_id = ?`)
        .run(expiresAt, input.sourceId, input.userId);
    });
  }

  restoreTrialAttemptOnFailure(input: {
    userId: string;
    projectId: string;
    sourceId: string;
  }): void {
    const user = this.getUserPlanRow(input.userId);
    if (!user || user.plan !== "free_trial") {
      return;
    }

    runInTransaction(this.db, () => {
      const completed = this.db
        .prepare(
          `SELECT 1 FROM analysis_jobs
           WHERE user_id = ? AND status = 'completed'
           LIMIT 1`
        )
        .get(input.userId);
      if (completed) {
        return;
      }

      this.db
        .prepare(
          `UPDATE trial_guards
           SET attempt_used_at = NULL,
               trial_expires_at = NULL
           WHERE user_id = ?`
        )
        .run(input.userId);

      this.db
        .prepare(`UPDATE projects SET expires_at = NULL WHERE id = ? AND user_id = ?`)
        .run(input.projectId, input.userId);

      this.db
        .prepare(`UPDATE sources SET retention_expires_at = NULL WHERE id = ? AND user_id = ?`)
        .run(input.sourceId, input.userId);
    });
  }

  assertAiMusicAllowed(input: { userId: string; aiMusic: boolean }): void {
    if (input.aiMusic && this.isTrialUser(input.userId)) {
      throw new AppError(
        403,
        "TRIAL_UPGRADE_REQUIRED",
        "AI Music requires Pro or Agency because background audio generation creates additional compute and licensing cost.",
        { feature: "ai_music" }
      );
    }
  }

  assertAndConsumeTrialAttempt(input: {
    userId: string;
    projectId: string;
    sourceId: string;
    selectedDurationSec: number;
    fingerprint?: RequestFingerprint;
  }): void {
    this.assertTrialAnalysisEligible(input);
    this.consumeTrialAttempt(input);
  }

  assertProjectNotExpired(projectId: string, userId: string): void {
    if (!this.isTrialUser(userId)) {
      return;
    }
    this.syncExpiry(userId);

    const row = this.db
      .prepare(`SELECT status, expires_at FROM projects WHERE id = ? AND user_id = ?`)
      .get(projectId, userId) as
      | { status: string; expires_at: string | null }
      | undefined;

    if (!row) {
      return;
    }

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

  assertSourceNotExpiredOrDeleted(sourceId: string, userId: string): void {
    this.syncExpiry(userId);

    const row = this.db
      .prepare(
        `SELECT s.status, s.retention_expires_at, s.deleted_at, u.plan
         FROM sources s
         JOIN users u ON u.id = s.user_id
         WHERE s.id = ? AND s.user_id = ?`
      )
      .get(sourceId, userId) as
      | {
          status: string;
          retention_expires_at: string | null;
          deleted_at: string | null;
          plan: string;
        }
      | undefined;

    if (!row) {
      throw new AppError(404, "SOURCE_NOT_FOUND", "Source video not found.");
    }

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

  assertClipNotExpired(clipId: string, projectId: string, userId: string): void {
    this.syncExpiry(userId);
    if (this.isTrialUser(userId)) {
      this.assertProjectNotExpired(projectId, userId);
      return;
    }

    const row = this.db
      .prepare(
        `SELECT c.retention_expires_at, c.deleted_at, p.status AS project_status
         FROM clips c
         JOIN projects p ON p.id = c.project_id
         WHERE c.id = ? AND p.id = ? AND p.user_id = ?`
      )
      .get(clipId, projectId, userId) as
      | {
          retention_expires_at: string | null;
          deleted_at: string | null;
          project_status: string;
        }
      | undefined;

    if (!row || row.deleted_at !== null || row.project_status === "deleted") {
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

  assertRenderCountAllowed(userId: string, clipCount: number): void {
    if (this.isTrialUser(userId) && clipCount > TRIAL_MAX_CLIPS_PER_RUN) {
      throw new AppError(
        403,
        "TRIAL_CLIP_LIMIT_EXCEEDED",
        "Free trial runs include up to 3 strong, diverse clips. Upgrade to Pro or Agency for up to 20 quality clips.",
        { maxClips: TRIAL_MAX_CLIPS_PER_RUN }
      );
    }
  }

  assertClipEditAllowed(input: {
    userId: string;
    currentCropOffsetX: number;
    nextCropOffsetX?: number;
    currentAppearance: ClipAppearanceDto;
    nextAppearance?: Partial<ClipAppearanceDto>;
  }): void {
    if (!this.isTrialUser(input.userId)) {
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

  assertDownloadOptionAllowed(input: {
    userId: string;
    requestedResolution?: string;
    requestedClean?: boolean;
  }): void {
    if (!this.isTrialUser(input.userId)) {
      return;
    }

    if (input.requestedResolution === "1080p") {
      throw new AppError(
        403,
        "TRIAL_UPGRADE_REQUIRED",
        "1080p HD export requires Pro or Agency. Free trial exports 720p watermarked clips.",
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

  assertPublishAllowed(userId: string): void {
    if (!this.isTrialUser(userId)) {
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
