import { randomUUID } from "node:crypto";
import { z } from "zod";
import { DEFAULT_WORKSPACE_CONFIG, PLANS } from "../../shared/plans.js";
import { extractYouTubeVideoId } from "../../shared/youtube.js";
import {
  ASPECT_RATIOS,
  BILLING_INTERVALS,
  CLIP_TYPES,
  DURATION_MODES,
  PLAN_TIERS,
  QUALITY_MODES,
  SEAT_STATUSES,
  SOCIAL_PLATFORMS,
  type AuthSessionDto,
  type PendingSource,
  type PostingSchedulePreferencesDto,
  type SessionActorDto,
  type SocialConnectionDto,
  type TrialStatusDto,
  type UserDto,
  type VerifyEmailResultDto,
  type WorkspaceDto
} from "../../shared/types.js";
import type { AuthAdminPort, Clock, VerifiedJwtClaims } from "../adapters/ports.js";
import { runPgTransaction, type PgQueryable, type PgSql } from "../db/pg-client.js";
import { AppError } from "./errors.js";
import type { RequestFingerprint } from "./trial.js";

const TRIAL_MAX_CLIPS_PER_RUN = 3;
const TRIAL_RETENTION_HOURS = 24;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const timestampSchema = z
  .union([z.date(), z.string()])
  .transform((val) => (val instanceof Date ? val.toISOString() : val));

const nullableTimestampSchema = timestampSchema.nullable();

const postingScheduleSchema = z.object({
  timezone: z.string().trim().min(1).max(64).default("UTC"),
  preferredDays: z.array(z.string().trim().min(1).max(16)).max(7).default([]),
  preferredTimes: z.array(z.string().trim().min(1).max(16)).max(12).default([]),
  cadenceNote: z.string().trim().max(240).default("")
});

const accountRowSchema = z.object({
  id: z.string(),
  owner_auth_user_id: z.string(),
  owner_email: z.string(),
  active_workspace_id: z.string().nullable(),
  plan: z.enum(PLAN_TIERS),
  billing_interval: z.enum(BILLING_INTERVALS).nullable(),
  billing_cycle_start: nullableTimestampSchema,
  billing_cycle_end: nullableTimestampSchema,
  extra_seats: z.number(),
  hide_waiting_game: z.boolean(),
  trial_ineligible: z.boolean(),
  created_at: timestampSchema
});

const accountSeatRowSchema = z.object({
  id: z.string(),
  account_id: z.string(),
  auth_user_id: z.string().nullable(),
  email: z.string(),
  name: z.string(),
  status: z.enum(SEAT_STATUSES),
  active_workspace_id: z.string().nullable(),
  hide_waiting_game: z.boolean()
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
  posting_schedule: z.unknown().nullable(),
  auto_generate_suggested_at: nullableTimestampSchema,
  auto_generate_enabled: z.boolean(),
  unchanged_runs_count: z.number(),
  created_at: timestampSchema
});

const socialConnectionRowSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  platform: z.enum(SOCIAL_PLATFORMS),
  account_label: z.string(),
  handle: z.string(),
  connected_at: timestampSchema
});

const trialGuardRowSchema = z.object({
  attempt_used_at: nullableTimestampSchema,
  trial_expires_at: nullableTimestampSchema
});

function parsePostingSchedule(raw: unknown): PostingSchedulePreferencesDto | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const value = typeof raw === "string" ? safeJsonParse(raw) : raw;
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = postingScheduleSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function toUserDto(
  account: z.infer<typeof accountRowSchema>,
  hideWaitingGameOverride?: boolean
): UserDto {
  return {
    id: account.id,
    email: account.owner_email,
    emailVerified: true,
    plan: account.plan,
    billingInterval: account.billing_interval,
    billingCycleStart: account.billing_cycle_start,
    billingCycleEnd: account.billing_cycle_end,
    extraSeats: account.extra_seats,
    hideWaitingGame: hideWaitingGameOverride ?? account.hide_waiting_game,
    trialIneligible: account.trial_ineligible,
    createdAt: account.created_at
  };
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

export class PgAuthService {
  private readonly sql: PgSql;
  private readonly clock: Clock;
  private readonly authAdmin: AuthAdminPort | null;

  constructor(sql: PgSql, clock: Clock, authAdmin: AuthAdminPort | null = null) {
    this.sql = sql;
    this.clock = clock;
    this.authAdmin = authAdmin;
  }

  private async ensureDefaultWorkspace(
    queryable: PgQueryable,
    accountId: string
  ): Promise<WorkspaceDto> {
    const existingRows = await queryable`
      SELECT * FROM workspaces
      WHERE account_id = ${accountId} AND is_default = true
      ORDER BY created_at ASC, seq ASC
      LIMIT 1
    `;
    if (existingRows[0]) {
      return toWorkspaceDto(existingRows[0]);
    }

    const nowIso = this.clock.now().toISOString();
    const cfg = DEFAULT_WORKSPACE_CONFIG;
    const inserted = await queryable`
      INSERT INTO workspaces (
        account_id, name, creator_name, is_default,
        caption_style, font_family, primary_color, accent_color, logo_url, watermark_enabled,
        default_clip_type, aspect_ratio, duration_mode, duration_min_sec, duration_max_sec,
        language, quality_mode, auto_hook, smart_reframing, ai_music,
        split_screen_enabled, split_screen_preset, split_ratio, created_at
      ) VALUES (
        ${accountId}, ${cfg.name}, ${cfg.creatorName}, true,
        ${cfg.captionStyle}, ${cfg.fontFamily}, ${cfg.primaryColor}, ${cfg.accentColor}, ${cfg.logoUrl}, ${cfg.watermarkEnabled},
        ${cfg.defaultClipType}, ${cfg.aspectRatio}, ${cfg.durationMode}, ${cfg.durationMinSec}, ${cfg.durationMaxSec},
        ${cfg.language}, ${cfg.qualityMode}, ${cfg.autoHook}, ${cfg.smartReframing}, ${cfg.aiMusic},
        ${cfg.splitScreenEnabled}, ${cfg.splitScreenPreset}, ${cfg.splitRatio}, ${nowIso}
      )
      RETURNING *
    `;
    const workspace = toWorkspaceDto(inserted[0]);
    await queryable`
      UPDATE accounts
      SET active_workspace_id = COALESCE(active_workspace_id, ${workspace.id})
      WHERE id = ${accountId}
    `;
    return workspace;
  }

  private async computeTrialStatus(
    account: z.infer<typeof accountRowSchema>
  ): Promise<TrialStatusDto> {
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

    const guardRows = await this.sql`
      SELECT attempt_used_at, trial_expires_at
      FROM trial_guards
      WHERE account_id = ${account.id}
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

  /**
   * Resolves the Account Owner or active Member Actor from Postgres on every request.
   * Throws `403 SEAT_SUSPENDED` immediately if the Identity belongs to a suspended Seat.
   */
  async resolveActorByAuthUserId(authUserId: string): Promise<AuthSessionDto | null> {
    const ownerRows = await this.sql`
      SELECT * FROM accounts WHERE owner_auth_user_id = ${authUserId} LIMIT 1
    `;

    let account: z.infer<typeof accountRowSchema>;
    let actor: SessionActorDto;
    let user: UserDto;
    let preferredWorkspaceId: string | null;

    if (ownerRows[0]) {
      account = accountRowSchema.parse(ownerRows[0]);
      user = toUserDto(account);
      actor = {
        type: "owner",
        userId: account.id,
        authUserId,
        seatId: null,
        email: account.owner_email,
        name: "Account Owner",
        isOwner: true
      };
      preferredWorkspaceId = account.active_workspace_id;
    } else {
      const seatRows = await this.sql`
        SELECT id, account_id, auth_user_id, email, name, status, active_workspace_id, hide_waiting_game
        FROM account_seats
        WHERE auth_user_id = ${authUserId}
        LIMIT 1
      `;
      if (!seatRows[0]) {
        return null;
      }

      const seat = accountSeatRowSchema.parse(seatRows[0]);
      if (seat.status === "suspended") {
        throw new AppError(
          403,
          "SEAT_SUSPENDED",
          "Your team seat is currently suspended. Ask the account owner to reactivate Agency seats."
        );
      }
      if (seat.status !== "active") {
        return null;
      }

      const accountRows = await this.sql`
        SELECT * FROM accounts WHERE id = ${seat.account_id} LIMIT 1
      `;
      if (!accountRows[0]) {
        return null;
      }
      account = accountRowSchema.parse(accountRows[0]);
      user = toUserDto(account, seat.hide_waiting_game);
      actor = {
        type: "member",
        userId: account.id,
        authUserId,
        seatId: seat.id,
        email: seat.email,
        name: seat.name,
        isOwner: false
      };
      preferredWorkspaceId = seat.active_workspace_id ?? account.active_workspace_id;
    }

    const wsRows = await this.sql`
      SELECT * FROM workspaces
      WHERE account_id = ${account.id}
      ORDER BY is_default DESC, created_at ASC, seq ASC
    `;
    let workspaces = wsRows.map((row) => toWorkspaceDto(row));
    if (workspaces.length === 0) {
      const defaultWs = await runPgTransaction(this.sql, (tx) =>
        this.ensureDefaultWorkspace(tx, account.id)
      );
      workspaces = [defaultWs];
    }

    const activeWorkspace =
      (preferredWorkspaceId
        ? workspaces.find((ws) => ws.id === preferredWorkspaceId)
        : undefined) ?? workspaces[0]!;

    const connectionRows = await this.sql`
      SELECT id, workspace_id, platform, account_label, handle, connected_at
      FROM social_connections
      WHERE workspace_id = ${activeWorkspace.id}
      ORDER BY connected_at ASC, seq ASC
    `;

    const trial = await this.computeTrialStatus(account);

    return {
      user,
      actor,
      activeWorkspace,
      workspaces,
      pendingSource: null,
      trial,
      activeWorkspaceConnections: connectionRows.map((row) => toSocialConnectionDto(row))
    };
  }

  private async attributeLandingPasteTx(
    tx: PgQueryable,
    input: { accountId: string; workspaceId: string; videoId: string | null }
  ): Promise<void> {
    const candidates = input.videoId
      ? await tx<Array<{ id: string }>>`
          SELECT id FROM analytics_events
          WHERE event_name = 'landing_video_pasted'
            AND account_id IS NULL
            AND properties->>'videoId' = ${input.videoId}
          ORDER BY created_at DESC, seq DESC
          LIMIT 1
        `
      : await tx<Array<{ id: string }>>`
          SELECT id FROM analytics_events
          WHERE event_name = 'landing_video_pasted'
            AND account_id IS NULL
          ORDER BY created_at DESC, seq DESC
          LIMIT 1
        `;

    const target = candidates[0];
    if (!target) {
      return;
    }

    await tx`
      UPDATE analytics_events
      SET account_id = ${input.accountId},
          workspace_id = COALESCE(workspace_id, ${input.workspaceId})
      WHERE id = ${target.id} AND account_id IS NULL
    `;
  }

  /**
   * Lazily and idempotently provisions an Account, default Workspace, `trial_guards`
   * row, and optional `pending_source` attribution on first authenticated request.
   */
  async bootstrap(input: {
    claims: VerifiedJwtClaims;
    pendingSource?: PendingSource | null;
    fingerprint?: RequestFingerprint;
  }): Promise<VerifyEmailResultDto> {
    const { claims } = input;
    if (!claims.emailVerified) {
      throw new AppError(
        403,
        "EMAIL_NOT_VERIFIED",
        "Verify your email address before continuing."
      );
    }

    let resolvedEmail = claims.email?.trim().toLowerCase() ?? "";
    if (this.authAdmin) {
      const authUser = await this.authAdmin.getUserById(claims.authUserId);
      if (!authUser) {
        throw new AppError(401, "UNAUTHORIZED", "Authenticated identity not found.");
      }
      if (authUser.emailConfirmedAt === null) {
        throw new AppError(
          403,
          "EMAIL_NOT_VERIFIED",
          "Verify your email address before continuing."
        );
      }
      resolvedEmail = authUser.email.trim().toLowerCase() || resolvedEmail;
    }

    if (!resolvedEmail) {
      throw new AppError(400, "VALIDATION_ERROR", "Authenticated identity is missing an email address.");
    }

    const deviceIdHash = input.fingerprint?.deviceIdHash ?? null;
    const ipHash = input.fingerprint?.ipHash ?? null;
    const pendingSource =
      input.pendingSource && input.pendingSource.url.trim().length > 0
        ? {
            url: input.pendingSource.url.trim(),
            meta: input.pendingSource.meta ?? null
          }
        : null;
    const nowIso = this.clock.now().toISOString();

    await runPgTransaction(this.sql, async (tx) => {
      const existingOwners = await tx<Array<{ id: string }>>`
        SELECT id FROM accounts WHERE owner_auth_user_id = ${claims.authUserId} LIMIT 1
      `;
      if (existingOwners[0]) {
        return;
      }

      const existingMemberSeats = await tx<Array<{ id: string; status: string }>>`
        SELECT id, status FROM account_seats WHERE auth_user_id = ${claims.authUserId} LIMIT 1
      `;
      if (existingMemberSeats[0]) {
        if (existingMemberSeats[0].status === "suspended") {
          throw new AppError(
            403,
            "SEAT_SUSPENDED",
            "Your team seat is currently suspended. Ask the account owner to reactivate Agency seats."
          );
        }
        if (existingMemberSeats[0].status === "active") {
          return;
        }
        throw new AppError(401, "UNAUTHORIZED", "Team seat is not active.");
      }

      const seatByEmail = await tx<Array<{ id: string }>>`
        SELECT id FROM account_seats WHERE LOWER(email) = ${resolvedEmail} LIMIT 1
      `;
      if (seatByEmail[0]) {
        throw new AppError(
          409,
          "EMAIL_OR_SEAT_UNAVAILABLE",
          "This email is already associated with a team seat."
        );
      }

      const [accountByEmail] = await tx<Array<{ owner_auth_user_id: string }>>`
        SELECT owner_auth_user_id FROM accounts WHERE LOWER(owner_email) = ${resolvedEmail} LIMIT 1
      `;
      if (accountByEmail?.owner_auth_user_id === claims.authUserId) {
        // Another request for this authenticated subject may have committed since the first lookup.
        return;
      }
      if (accountByEmail) {
        throw new AppError(
          409,
          "EMAIL_EXISTS",
          "An account with this email already exists."
        );
      }

      const guardConflict = await tx<Array<{ id: string }>>`
        SELECT id FROM trial_guards
        WHERE attempt_used_at IS NOT NULL
          AND (
            email_normalized = ${resolvedEmail}
            OR (${deviceIdHash}::text IS NOT NULL AND device_id_hash = ${deviceIdHash})
            OR (${ipHash}::text IS NOT NULL AND ip_hash = ${ipHash})
          )
        LIMIT 1
      `;
      const trialIneligible = Boolean(guardConflict[0]);

      const insertedAccounts = await tx<Array<{ id: string }>>`
        INSERT INTO accounts (
          owner_auth_user_id, owner_email, plan, trial_ineligible, created_at
        ) VALUES (
          ${claims.authUserId}, ${resolvedEmail}, 'free_trial', ${trialIneligible}, ${nowIso}
        )
        ON CONFLICT (owner_auth_user_id) DO NOTHING
        RETURNING id
      `;

      const createdAccountId = insertedAccounts[0]?.id;
      if (!createdAccountId) {
        // Concurrent bootstrap request already provisioned this Account.
        return;
      }

      const defaultWs = await this.ensureDefaultWorkspace(tx, createdAccountId);

      await tx`
        INSERT INTO trial_guards (
          id, account_id, email_normalized, device_id_hash, ip_hash,
          attempt_used_at, trial_expires_at, created_at
        ) VALUES (
          ${randomUUID()}, ${createdAccountId}, ${resolvedEmail}, ${deviceIdHash}, ${ipHash},
          NULL, NULL, ${nowIso}
        )
      `;

      await tx`
        INSERT INTO analytics_events (
          id, account_id, workspace_id, project_id, event_name, properties, created_at
        ) VALUES (
          ${randomUUID()},
          ${createdAccountId},
          ${defaultWs.id},
          NULL,
          'email_verified',
          ${tx.json({ hasPendingSource: pendingSource !== null })},
          ${nowIso}
        )
      `;

      if (pendingSource) {
        const videoId =
          pendingSource.meta?.videoId ?? extractYouTubeVideoId(pendingSource.url);
        await this.attributeLandingPasteTx(tx, {
          accountId: createdAccountId,
          workspaceId: defaultWs.id,
          videoId
        });
      }
    });

    const session = await this.resolveActorByAuthUserId(claims.authUserId);
    if (!session) {
      throw new AppError(500, "INTERNAL_ERROR", "Failed to resolve bootstrapped account.");
    }

    return {
      ...session,
      pendingSource,
      redirectTo: pendingSource ? "/app/configure" : "/app"
    };
  }

  /**
   * Persists the Actor's active Workspace selection on `accounts` (Owner)
   * or `account_seats` (Member).
   */
  async setActiveWorkspace(
    actor: SessionActorDto,
    workspaceId: string
  ): Promise<AuthSessionDto> {
    if (!UUID_REGEX.test(workspaceId)) {
      throw new AppError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
    }

    const wsRows = await this.sql<Array<{ id: string }>>`
      SELECT id FROM workspaces
      WHERE id = ${workspaceId} AND account_id = ${actor.userId}
      LIMIT 1
    `;
    if (!wsRows[0]) {
      throw new AppError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
    }

    if (actor.seatId !== null) {
      await this.sql`
        UPDATE account_seats
        SET active_workspace_id = ${workspaceId}
        WHERE id = ${actor.seatId} AND account_id = ${actor.userId}
      `;
    } else {
      await this.sql`
        UPDATE accounts
        SET active_workspace_id = ${workspaceId}
        WHERE id = ${actor.userId}
      `;
    }

    if (!actor.authUserId) {
      throw new AppError(401, "UNAUTHORIZED", "Missing identity context.");
    }
    const updated = await this.resolveActorByAuthUserId(actor.authUserId);
    if (!updated) {
      throw new AppError(401, "UNAUTHORIZED", "Session is no longer valid.");
    }
    return updated;
  }

  /**
   * Persists `hideWaitingGame` per Actor on `accounts` (Owner) or
   * `account_seats` (Member).
   */
  async setHideWaitingGame(
    accountId: string,
    hideWaitingGame: boolean,
    seatId: string | null = null
  ): Promise<UserDto> {
    if (seatId !== null) {
      const updatedSeats = await this.sql<Array<{ id: string }>>`
        UPDATE account_seats
        SET hide_waiting_game = ${hideWaitingGame}
        WHERE id = ${seatId} AND account_id = ${accountId}
        RETURNING id
      `;
      if (!updatedSeats[0]) {
        throw new AppError(404, "SEAT_NOT_FOUND", "Team seat not found.");
      }

      const accountRows = await this.sql`
        SELECT * FROM accounts WHERE id = ${accountId} LIMIT 1
      `;
      if (!accountRows[0]) {
        throw new AppError(404, "USER_NOT_FOUND", "Account not found.");
      }
      return toUserDto(accountRowSchema.parse(accountRows[0]), hideWaitingGame);
    }

    const updatedAccounts = await this.sql`
      UPDATE accounts
      SET hide_waiting_game = ${hideWaitingGame}
      WHERE id = ${accountId}
      RETURNING *
    `;
    if (!updatedAccounts[0]) {
      throw new AppError(404, "USER_NOT_FOUND", "Account not found.");
    }
    return toUserDto(accountRowSchema.parse(updatedAccounts[0]));
  }

  /**
   * Accepts a pending team seat invite for an authenticated Supabase Identity,
   * rejecting mismatched emails (`403 INVITE_EMAIL_MISMATCH`), suspended seats
   * (`403 SEAT_SUSPENDED`), or missing invites (`404 INVITE_NOT_FOUND`).
   */
  async acceptSeatInvite(input: {
    claims: VerifiedJwtClaims;
    expectedEmail?: string | null;
    seatId?: string | null;
  }): Promise<AuthSessionDto> {
    const { claims } = input;
    if (!claims.emailVerified) {
      throw new AppError(
        403,
        "EMAIL_NOT_VERIFIED",
        "Verify your email address before accepting a team invite."
      );
    }

    let resolvedEmail = claims.email?.trim().toLowerCase() ?? "";
    if (this.authAdmin) {
      const authUser = await this.authAdmin.getUserById(claims.authUserId);
      if (!authUser) {
        throw new AppError(401, "UNAUTHORIZED", "Authenticated identity not found.");
      }
      if (!authUser.invitedAt && authUser.emailConfirmedAt === null) {
        throw new AppError(
          403,
          "EMAIL_NOT_VERIFIED",
          "Verify your email address before accepting a team invite."
        );
      }
      resolvedEmail = authUser.email.trim().toLowerCase() || resolvedEmail;
    }

    if (!resolvedEmail) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Authenticated identity is missing an email address."
      );
    }

    const expectedEmail = input.expectedEmail?.trim().toLowerCase() || null;
    if (expectedEmail && expectedEmail !== resolvedEmail) {
      throw new AppError(
        403,
        "INVITE_EMAIL_MISMATCH",
        "The signed-in email does not match this team seat invitation."
      );
    }

    const requestedSeatId = input.seatId?.trim() || null;
    if (requestedSeatId && !UUID_REGEX.test(requestedSeatId)) {
      throw new AppError(404, "INVITE_NOT_FOUND", "Team seat invitation not found.");
    }

    const nowIso = this.clock.now().toISOString();

    const staleAuthUserId = await runPgTransaction(this.sql, async (tx) => {
      const ownerConflict = await tx<Array<{ id: string }>>`
        SELECT id FROM accounts WHERE owner_auth_user_id = ${claims.authUserId} LIMIT 1
      `;
      if (ownerConflict[0]) {
        throw new AppError(
          403,
          "INVITE_EMAIL_MISMATCH",
          "This identity already owns a separate account and cannot accept a member seat."
        );
      }

      const seatRows = requestedSeatId
        ? await tx`
            SELECT id, account_id, auth_user_id, email, name, status, active_workspace_id, hide_waiting_game
            FROM account_seats
            WHERE id = ${requestedSeatId}
            FOR UPDATE
          `
        : await tx`
            SELECT id, account_id, auth_user_id, email, name, status, active_workspace_id, hide_waiting_game
            FROM account_seats
            WHERE auth_user_id = ${claims.authUserId}
               OR LOWER(email) = ${resolvedEmail}
            ORDER BY CASE WHEN auth_user_id = ${claims.authUserId} THEN 0 ELSE 1 END
            LIMIT 1
            FOR UPDATE
          `;

      const rawSeat = seatRows[0];
      if (!rawSeat) {
        throw new AppError(
          404,
          "INVITE_NOT_FOUND",
          "No pending team seat invitation matches this email address."
        );
      }

      const seat = accountSeatRowSchema.parse(rawSeat);
      if (seat.email.trim().toLowerCase() !== resolvedEmail) {
        throw new AppError(
          403,
          "INVITE_EMAIL_MISMATCH",
          "The signed-in email does not match this team seat invitation."
        );
      }

      if (seat.status === "suspended") {
        throw new AppError(
          403,
          "SEAT_SUSPENDED",
          "Your team seat is currently suspended. Ask the account owner to reactivate Agency seats."
        );
      }

      if (seat.status === "active") {
        if (seat.auth_user_id === claims.authUserId) {
          return null;
        }
        throw new AppError(
          409,
          "EMAIL_OR_SEAT_UNAVAILABLE",
          "This seat invitation has already been claimed."
        );
      }

      const previousAuthUserId =
        seat.auth_user_id && seat.auth_user_id !== claims.authUserId
          ? seat.auth_user_id
          : null;

      await tx`
        UPDATE account_seats
        SET auth_user_id = ${claims.authUserId},
            status = 'active',
            accepted_at = COALESCE(accepted_at, ${nowIso}),
            suspended_at = NULL
        WHERE id = ${seat.id}
      `;

      if (!previousAuthUserId) {
        return null;
      }

      const stillLinked = await tx<Array<{ linked: number }>>`
        SELECT 1 AS linked FROM accounts WHERE owner_auth_user_id = ${previousAuthUserId}
        UNION ALL
        SELECT 1 AS linked FROM account_seats WHERE auth_user_id = ${previousAuthUserId}
        LIMIT 1
      `;
      return stillLinked.length === 0 ? previousAuthUserId : null;
    });

    if (staleAuthUserId && this.authAdmin) {
      await this.authAdmin.deleteUser(staleAuthUserId).catch(() => {});
    }

    const session = await this.resolveActorByAuthUserId(claims.authUserId);
    if (!session) {
      throw new AppError(500, "INTERNAL_ERROR", "Failed to load activated team seat session.");
    }
    return session;
  }

  /**
   * Owner-only self-serve Account deletion: purges all Account Postgres records via
   * cascading delete and deletes all associated Supabase `auth.users` Identities
   * (Owner and all Member seats).
   */
  async deleteAccount(
    accountId: string
  ): Promise<{ deletedAccountId: string; deletedAuthUserIds: string[] }> {
    if (!UUID_REGEX.test(accountId)) {
      throw new AppError(404, "USER_NOT_FOUND", "Account not found.");
    }

    const authUserIdsToDelete = await runPgTransaction(this.sql, async (tx) => {
      const accountRows = await tx<Array<{ id: string; owner_auth_user_id: string }>>`
        SELECT id, owner_auth_user_id
        FROM accounts
        WHERE id = ${accountId}
        FOR UPDATE
      `;
      const account = accountRows[0];
      if (!account) {
        throw new AppError(404, "USER_NOT_FOUND", "Account not found.");
      }

      const seatRows = await tx<Array<{ auth_user_id: string | null }>>`
        SELECT auth_user_id
        FROM account_seats
        WHERE account_id = ${accountId} AND auth_user_id IS NOT NULL
      `;

      const candidates = new Set<string>([account.owner_auth_user_id]);
      for (const row of seatRows) {
        if (row.auth_user_id) {
          candidates.add(row.auth_user_id);
        }
      }

      await tx`
        DELETE FROM accounts
        WHERE id = ${accountId}
      `;

      const toDelete: string[] = [];
      for (const candidateId of candidates) {
        const stillReferenced = await tx<Array<{ linked: number }>>`
          SELECT 1 AS linked FROM accounts WHERE owner_auth_user_id = ${candidateId}
          UNION ALL
          SELECT 1 AS linked FROM account_seats WHERE auth_user_id = ${candidateId}
          LIMIT 1
        `;
        if (stillReferenced.length === 0) {
          toDelete.push(candidateId);
        }
      }

      return toDelete;
    });

    if (this.authAdmin) {
      for (const authUserId of authUserIdsToDelete) {
        await this.authAdmin.deleteUser(authUserId);
      }
    }

    return {
      deletedAccountId: accountId,
      deletedAuthUserIds: authUserIdsToDelete
    };
  }
}
