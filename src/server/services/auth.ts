import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { runInTransaction, type AppDatabase } from "../db/database.js";
import type { Clock, EmailPort } from "../adapters/ports.js";
import { extractYouTubeVideoId } from "../adapters/stubs.js";
import {
  BILLING_INTERVALS,
  PLAN_TIERS,
  type AuthSessionDto,
  type PendingSource,
  type PendingSourceMeta,
  type SignupResultDto,
  type UserDto,
  type VerifyEmailResultDto
} from "../../shared/types.js";
import type { WorkspaceService } from "./workspace.js";
import type { AnalyticsService } from "./analytics.js";
import type { RequestFingerprint, TrialService } from "./trial.js";
import { AppError } from "./errors.js";

const VERIFICATION_TTL_HOURS = 24;
const SESSION_TTL_DAYS = 7;

const userRowSchema = z.object({
  id: z.string(),
  email: z.string(),
  password_hash: z.string(),
  email_verified_at: z.string().nullable(),
  plan: z.enum(PLAN_TIERS),
  billing_interval: z.enum(BILLING_INTERVALS).nullable(),
  billing_cycle_start: z.string().nullable(),
  billing_cycle_end: z.string().nullable(),
  extra_seats: z.number(),
  hide_waiting_game: z.number(),
  created_at: z.string()
});

const verificationRowSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  token: z.string(),
  pending_source_url: z.string().nullable(),
  pending_source_meta_json: z.string().nullable(),
  expires_at: z.string(),
  verified_at: z.string().nullable(),
  created_at: z.string()
});

const sessionRowSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  active_workspace_id: z.string().nullable(),
  pending_source_url: z.string().nullable(),
  pending_source_meta_json: z.string().nullable(),
  expires_at: z.string(),
  created_at: z.string()
});

const pendingSourceMetaSchema = z.object({
  videoId: z.string().optional(),
  title: z.string().optional(),
  thumbnailUrl: z.string().optional(),
  durationSec: z.number().optional(),
  requiredMinutes: z.number().optional()
});

function toUserDto(raw: unknown): UserDto {
  const row = userRowSchema.parse(raw);
  return {
    id: row.id,
    email: row.email,
    emailVerified: row.email_verified_at !== null,
    plan: row.plan,
    billingInterval: row.billing_interval,
    billingCycleStart: row.billing_cycle_start,
    billingCycleEnd: row.billing_cycle_end,
    extraSeats: row.extra_seats,
    hideWaitingGame: row.hide_waiting_game === 1,
    createdAt: row.created_at
  };
}

function parsePendingSource(url: string | null, metaJson: string | null): PendingSource | null {
  if (!url) {
    return null;
  }
  let meta: PendingSourceMeta | null = null;
  if (metaJson) {
    try {
      meta = pendingSourceMetaSchema.parse(JSON.parse(metaJson));
    } catch {
      meta = null;
    }
  }
  return { url, meta };
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) {
    return false;
  }
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(derived, expected);
}

export interface SignupInput {
  email: string;
  password: string;
  pendingSourceUrl?: string;
  pendingSourceMeta?: PendingSourceMeta;
  fingerprint?: RequestFingerprint;
}

export class AuthService {
  private readonly db: AppDatabase;
  private readonly clock: Clock;
  private readonly emailPort: EmailPort;
  private readonly workspaces: WorkspaceService;
  private readonly analytics: AnalyticsService;
  private readonly trial: TrialService;

  constructor(
    db: AppDatabase,
    clock: Clock,
    emailPort: EmailPort,
    workspaces: WorkspaceService,
    analytics: AnalyticsService,
    trial: TrialService
  ) {
    this.db = db;
    this.clock = clock;
    this.emailPort = emailPort;
    this.workspaces = workspaces;
    this.analytics = analytics;
    this.trial = trial;
  }

  async signup(input: SignupInput): Promise<SignupResultDto> {
    const normalizedEmail = input.email.trim().toLowerCase();
    const existing = this.db
      .prepare(`SELECT id FROM users WHERE email = ?`)
      .get(normalizedEmail);
    if (existing) {
      throw new AppError(409, "EMAIL_EXISTS", "An account with this email already exists.");
    }

    this.trial.assertSignupEligible({
      email: normalizedEmail,
      fingerprint: input.fingerprint
    });

    const userId = randomUUID();
    const verificationId = randomUUID();
    const token = randomBytes(24).toString("hex");
    const now = this.clock.now();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + VERIFICATION_TTL_HOURS * 3_600_000).toISOString();
    const pendingUrl = input.pendingSourceUrl?.trim() || null;
    const pendingMetaJson =
      pendingUrl && input.pendingSourceMeta ? JSON.stringify(input.pendingSourceMeta) : null;

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO users (id, email, password_hash, email_verified_at, plan, created_at)
           VALUES (?, ?, ?, NULL, 'free_trial', ?)`
        )
        .run(userId, normalizedEmail, hashPassword(input.password), nowIso);

      this.db
        .prepare(
          `INSERT INTO email_verifications (
            id, user_id, token, pending_source_url, pending_source_meta_json, expires_at, verified_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`
        )
        .run(verificationId, userId, token, pendingUrl, pendingMetaJson, expiresAt, nowIso);
    });

    const verifyUrl = `/verify-email?token=${encodeURIComponent(token)}`;
    await this.emailPort.sendVerificationEmail({
      to: normalizedEmail,
      token,
      verifyUrl,
      pendingSourceUrl: pendingUrl
    });

    return {
      user: {
        id: userId,
        email: normalizedEmail,
        emailVerified: false
      },
      verificationRequired: true,
      pendingSource: parsePendingSource(pendingUrl, pendingMetaJson)
    };
  }

  verifyEmail(
    token: string,
    fingerprint?: RequestFingerprint
  ): { sessionId: string; result: VerifyEmailResultDto } {
    const raw = this.db
      .prepare(`SELECT * FROM email_verifications WHERE token = ?`)
      .get(token);
    if (!raw) {
      throw new AppError(400, "INVALID_TOKEN", "Verification link is invalid.");
    }

    const verification = verificationRowSchema.parse(raw);
    if (verification.verified_at !== null) {
      throw new AppError(409, "TOKEN_ALREADY_USED", "This verification link has already been used.");
    }

    const now = this.clock.now();
    if (Date.parse(verification.expires_at) <= now.getTime()) {
      throw new AppError(400, "TOKEN_EXPIRED", "Verification link has expired. Please sign up again.");
    }

    const nowIso = now.toISOString();
    const sessionId = randomBytes(24).toString("hex");
    const sessionExpiresAt = new Date(
      now.getTime() + SESSION_TTL_DAYS * 24 * 3_600_000
    ).toISOString();

    const { user, defaultWorkspace, allWorkspaces } = runInTransaction(this.db, () => {
      const claim = this.db
        .prepare(
          `UPDATE email_verifications SET verified_at = ? WHERE id = ? AND verified_at IS NULL`
        )
        .run(nowIso, verification.id);
      if (claim.changes === 0) {
        throw new AppError(409, "TOKEN_ALREADY_USED", "This verification link has already been used.");
      }

      this.db
        .prepare(`UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?`)
        .run(nowIso, verification.user_id);

      const defaultWs = this.workspaces.provisionDefaultWorkspace(verification.user_id);

      this.db
        .prepare(
          `INSERT INTO sessions (
            id, user_id, active_workspace_id, pending_source_url, pending_source_meta_json, expires_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          sessionId,
          verification.user_id,
          defaultWs.id,
          verification.pending_source_url,
          verification.pending_source_meta_json,
          sessionExpiresAt,
          nowIso
        );

      this.analytics.track({
        userId: verification.user_id,
        workspaceId: defaultWs.id,
        eventName: "email_verified",
        properties: { hasPendingSource: verification.pending_source_url !== null }
      });

      if (verification.pending_source_url) {
        const pendingParsed = parsePendingSource(
          verification.pending_source_url,
          verification.pending_source_meta_json
        );
        const videoId =
          pendingParsed?.meta?.videoId ??
          extractYouTubeVideoId(verification.pending_source_url);
        this.analytics.attributeLandingPaste({
          userId: verification.user_id,
          workspaceId: defaultWs.id,
          videoId
        });
      }

      const rawUser = this.db
        .prepare(`SELECT * FROM users WHERE id = ?`)
        .get(verification.user_id);
      if (!rawUser) {
        throw new AppError(404, "USER_NOT_FOUND", "User not found.");
      }

      const userDto = toUserDto(rawUser);
      if (userDto.plan === "free_trial") {
        this.trial.recordVerifiedTrialAccount({
          userId: userDto.id,
          email: userDto.email,
          fingerprint
        });
      }

      return {
        user: userDto,
        defaultWorkspace: defaultWs,
        allWorkspaces: this.workspaces.listForUser(verification.user_id),
        activeWorkspaceConnections: this.workspaces.listSocialConnections(
          verification.user_id,
          defaultWs.id
        )
      };
    });

    const pendingSource = parsePendingSource(
      verification.pending_source_url,
      verification.pending_source_meta_json
    );
    const trial = this.trial.getTrialStatus(user.id);

    return {
      sessionId,
      result: {
        user,
        activeWorkspace: defaultWorkspace,
        workspaces: allWorkspaces,
        pendingSource,
        trial,
        activeWorkspaceConnections: this.workspaces.listSocialConnections(
          user.id,
          defaultWorkspace.id
        ),
        redirectTo: pendingSource ? "/app/configure" : "/app"
      }
    };
  }

  login(email: string, password: string): { sessionId: string; session: AuthSessionDto } {
    const normalizedEmail = email.trim().toLowerCase();
    const rawUser = this.db
      .prepare(`SELECT * FROM users WHERE email = ?`)
      .get(normalizedEmail);
    if (!rawUser) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
    }

    const row = userRowSchema.parse(rawUser);
    if (!verifyPassword(password, row.password_hash)) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
    }

    if (row.email_verified_at === null) {
      throw new AppError(
        403,
        "EMAIL_NOT_VERIFIED",
        "Verify your email address before signing in."
      );
    }

    const workspaces = this.workspaces.listForUser(row.id);
    const activeWorkspace = workspaces[0] ?? this.workspaces.provisionDefaultWorkspace(row.id);
    const allWorkspaces = workspaces.length > 0 ? workspaces : [activeWorkspace];

    const now = this.clock.now();
    const sessionId = randomBytes(24).toString("hex");
    const expiresAt = new Date(now.getTime() + SESSION_TTL_DAYS * 24 * 3_600_000).toISOString();

    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, active_workspace_id, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(sessionId, row.id, activeWorkspace.id, expiresAt, now.toISOString());

    return {
      sessionId,
      session: {
        user: toUserDto(rawUser),
        activeWorkspace,
        workspaces: allWorkspaces,
        pendingSource: null,
        trial: this.trial.getTrialStatus(row.id),
        activeWorkspaceConnections: this.workspaces.listSocialConnections(
          row.id,
          activeWorkspace.id
        )
      }
    };
  }

  logout(sessionId: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(sessionId);
  }

  getSession(sessionId: string): AuthSessionDto | null {
    const rawSession = this.db
      .prepare(`SELECT * FROM sessions WHERE id = ?`)
      .get(sessionId);
    if (!rawSession) {
      return null;
    }

    const sessionRow = sessionRowSchema.parse(rawSession);
    if (Date.parse(sessionRow.expires_at) <= this.clock.now().getTime()) {
      this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(sessionId);
      return null;
    }

    const rawUser = this.db
      .prepare(`SELECT * FROM users WHERE id = ?`)
      .get(sessionRow.user_id);
    if (!rawUser) {
      return null;
    }

    const user = toUserDto(rawUser);
    if (!user.emailVerified) {
      return null;
    }

    const workspaces = this.workspaces.listForUser(user.id);
    const activeWorkspace =
      (sessionRow.active_workspace_id
        ? workspaces.find((ws) => ws.id === sessionRow.active_workspace_id)
        : undefined) ??
      workspaces[0] ??
      this.workspaces.provisionDefaultWorkspace(user.id);

    const allWorkspaces = workspaces.length > 0 ? workspaces : [activeWorkspace];

    return {
      user,
      activeWorkspace,
      workspaces: allWorkspaces,
      pendingSource: parsePendingSource(
        sessionRow.pending_source_url,
        sessionRow.pending_source_meta_json
      ),
      trial: this.trial.getTrialStatus(user.id),
      activeWorkspaceConnections: this.workspaces.listSocialConnections(
        user.id,
        activeWorkspace.id
      )
    };
  }

  setActiveWorkspace(sessionId: string, userId: string, workspaceId: string): AuthSessionDto {
    const target = this.workspaces.findByIdForUser(workspaceId, userId);
    if (!target) {
      throw new AppError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
    }

    this.db
      .prepare(`UPDATE sessions SET active_workspace_id = ? WHERE id = ? AND user_id = ?`)
      .run(target.id, sessionId, userId);

    const updated = this.getSession(sessionId);
    if (!updated) {
      throw new AppError(401, "UNAUTHORIZED", "Session is no longer valid.");
    }
    return updated;
  }

  clearPendingSource(sessionId: string): void {
    this.db
      .prepare(
        `UPDATE sessions SET pending_source_url = NULL, pending_source_meta_json = NULL WHERE id = ?`
      )
      .run(sessionId);
  }

  setHideWaitingGame(userId: string, hideWaitingGame: boolean): UserDto {
    this.db
      .prepare(`UPDATE users SET hide_waiting_game = ? WHERE id = ?`)
      .run(hideWaitingGame ? 1 : 0, userId);

    const rawUser = this.db
      .prepare(`SELECT * FROM users WHERE id = ?`)
      .get(userId);
    if (!rawUser) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    return toUserDto(rawUser);
  }
}
