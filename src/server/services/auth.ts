import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { runInTransaction, type AppDatabase } from "../db/database.js";
import type { Clock, EmailPort } from "../adapters/ports.js";
import { extractYouTubeVideoId } from "../../shared/youtube.js";
import {
  isOwnerActor,
  type AuthSessionDto,
  type InvitePreviewDto,
  type PendingSource,
  type PendingSourceMeta,
  type SessionActorDto,
  type SignupResultDto,
  type UserDto,
  type VerifyEmailResultDto
} from "../../shared/types.js";
import type { WorkspaceService } from "./workspace.js";
import type { AnalyticsService } from "./analytics.js";
import type { RequestFingerprint, TrialService } from "./trial.js";
import { AppError } from "./errors.js";
import {
  isEmailTakenAcrossAccountsAndSeats,
  lookupValidInviteSeat,
  teamSeatRowSchema
} from "./seat-helpers.js";
import { toUserDto, userRowSchema } from "./user-dto.js";

const VERIFICATION_TTL_HOURS = 24;
const SESSION_TTL_DAYS = 7;

const authUserRowSchema = userRowSchema.extend({
  password_hash: z.string()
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
  seat_id: z.string().nullable().default(null),
  active_workspace_id: z.string().nullable(),
  pending_source_url: z.string().nullable(),
  pending_source_meta_json: z.string().nullable(),
  expires_at: z.string(),
  created_at: z.string()
});

type SessionRow = z.infer<typeof sessionRowSchema>;

export type ActorPreferencesTarget =
  | {
      type: "owner";
      userId: string;
      seatId: null;
    }
  | {
      type: "member";
      userId: string;
      seatId: string;
    };

/**
 * Resolves and validates the persistence target for per-actor preferences (`hide_waiting_game`)
 * so Member mutations always target `team_seats` and never leak onto the Owner's `users` row.
 */
export function resolveActorPreferencesTarget(actor: SessionActorDto): ActorPreferencesTarget {
  if (isOwnerActor(actor)) {
    return {
      type: "owner",
      userId: actor.userId,
      seatId: null
    };
  }
  if (
    actor.type === "member" &&
    actor.isOwner === false &&
    typeof actor.seatId === "string" &&
    actor.seatId.trim().length > 0
  ) {
    return {
      type: "member",
      userId: actor.userId,
      seatId: actor.seatId
    };
  }
  throw new AppError(500, "INTERNAL_ERROR", "Invalid session actor preferences target.");
}

/**
 * Single shared actor resolver for all authenticated sessions.
 * Validates the Account Owner or active Member seat; revokes invalid/suspended seat sessions.
 */
export function resolveSessionActor(
  db: AppDatabase,
  sessionRow: SessionRow
): { user: UserDto; actor: SessionActorDto } | null {
  const rawUser = db
    .prepare(`SELECT * FROM users WHERE id = ?`)
    .get(sessionRow.user_id);
  if (!rawUser) {
    return null;
  }

  const user = toUserDto(rawUser);
  if (!user.emailVerified) {
    return null;
  }

  if (sessionRow.seat_id === null) {
    return {
      user,
      actor: {
        type: "owner",
        userId: user.id,
        seatId: null,
        email: user.email,
        name: "Account Owner",
        isOwner: true
      }
    };
  }

  const rawSeat = db
    .prepare(`SELECT * FROM team_seats WHERE id = ?`)
    .get(sessionRow.seat_id);
  if (!rawSeat) {
    db.prepare(`DELETE FROM sessions WHERE id = ?`).run(sessionRow.id);
    return null;
  }

  const seat = teamSeatRowSchema.parse(rawSeat);
  if (
    seat.account_user_id !== user.id ||
    seat.status !== "active" ||
    seat.password_hash === null
  ) {
    db.prepare(`DELETE FROM sessions WHERE id = ?`).run(sessionRow.id);
    return null;
  }

  return {
    user: {
      ...user,
      hideWaitingGame: seat.hide_waiting_game === 1
    },
    actor: {
      type: "member",
      userId: user.id,
      seatId: seat.id,
      email: seat.email,
      name: seat.name,
      isOwner: false
    }
  };
}

const pendingSourceMetaSchema = z.object({
  videoId: z.string().optional(),
  title: z.string().optional(),
  thumbnailUrl: z.string().optional(),
  durationSec: z.number().optional(),
  requiredMinutes: z.number().optional()
});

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
      if (isEmailTakenAcrossAccountsAndSeats(this.db, normalizedEmail)) {
        throw new AppError(409, "EMAIL_EXISTS", "An account with this email already exists.");
      }

      this.trial.assertSignupEligible({
        email: normalizedEmail,
        fingerprint: input.fingerprint
      });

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

    const { userId, pendingSource } = runInTransaction(this.db, () => {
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
            id, user_id, seat_id, active_workspace_id, pending_source_url, pending_source_meta_json, expires_at, created_at
          ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`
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
        userId: userDto.id,
        pendingSource: parsePendingSource(
          verification.pending_source_url,
          verification.pending_source_meta_json
        )
      };
    });

    const session = this.getSession(sessionId);
    if (!session) {
      throw new AppError(500, "INTERNAL_ERROR", "Failed to resolve verified session.");
    }

    return {
      sessionId,
      result: {
        ...session,
        pendingSource,
        redirectTo: pendingSource ? "/app/configure" : "/app"
      }
    };
  }

  inspectInvite(rawToken: string): InvitePreviewDto {
    const { seat } = lookupValidInviteSeat(this.db, rawToken, this.clock.now());
    return {
      email: seat.email,
      name: seat.name,
      expiresAt: seat.invite_expires_at!
    };
  }

  acceptInvite(input: {
    token: string;
    email: string;
    password: string;
  }): { sessionId: string; session: AuthSessionDto } {
    if (input.password.length < 8) {
      throw new AppError(400, "VALIDATION_ERROR", "Password must be at least 8 characters.");
    }

    const now = this.clock.now();
    const { seat, tokenHash } = lookupValidInviteSeat(this.db, input.token, now);

    const normalizedEmail = input.email.trim().toLowerCase();
    if (seat.email.toLowerCase() !== normalizedEmail) {
      throw new AppError(
        400,
        "INVITE_EMAIL_MISMATCH",
        "Email address does not match this team invite."
      );
    }

    const nowIso = now.toISOString();
    const sessionId = randomBytes(24).toString("hex");
    const sessionExpiresAt = new Date(
      now.getTime() + SESSION_TTL_DAYS * 24 * 3_600_000
    ).toISOString();
    const passwordHash = hashPassword(input.password);

    runInTransaction(this.db, () => {
      const claim = this.db
        .prepare(
          `UPDATE team_seats
           SET password_hash = ?,
               status = 'active',
               invite_token_hash = NULL,
               invite_expires_at = NULL,
               accepted_at = ?
           WHERE id = ? AND status = 'invited' AND invite_token_hash = ?`
        )
        .run(passwordHash, nowIso, seat.id, tokenHash);

      if (claim.changes !== 1) {
        throw new AppError(409, "TOKEN_ALREADY_USED", "This invite link has already been used.");
      }

      const workspaces = this.workspaces.listForUser(seat.account_user_id);
      const defaultWorkspace =
        workspaces[0] ?? this.workspaces.provisionDefaultWorkspace(seat.account_user_id);

      this.db
        .prepare(
          `INSERT INTO sessions (id, user_id, seat_id, active_workspace_id, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          sessionId,
          seat.account_user_id,
          seat.id,
          defaultWorkspace.id,
          sessionExpiresAt,
          nowIso
        );
    });

    const session = this.getSession(sessionId);
    if (!session) {
      throw new AppError(500, "INTERNAL_ERROR", "Failed to create member session.");
    }
    return { sessionId, session };
  }

  login(email: string, password: string): { sessionId: string; session: AuthSessionDto } {
    const normalizedEmail = email.trim().toLowerCase();
    const rawUser = this.db
      .prepare(`SELECT * FROM users WHERE LOWER(email) = ?`)
      .get(normalizedEmail);

    let userId: string;
    let seatId: string | null = null;

    if (rawUser) {
      const row = authUserRowSchema.parse(rawUser);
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
      userId = row.id;
    } else {
      const rawSeat = this.db
        .prepare(`SELECT * FROM team_seats WHERE LOWER(email) = ?`)
        .get(normalizedEmail);
      if (!rawSeat) {
        throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
      }
      const seat = teamSeatRowSchema.parse(rawSeat);
      if (!seat.password_hash || !verifyPassword(password, seat.password_hash)) {
        throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
      }
      if (seat.status === "suspended") {
        throw new AppError(
          403,
          "SEAT_SUSPENDED",
          "Your team seat is currently suspended. Ask the account owner to reactivate Agency seats."
        );
      }
      if (seat.status !== "active") {
        throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
      }
      const ownerRow = this.db
        .prepare(`SELECT email_verified_at FROM users WHERE id = ?`)
        .get(seat.account_user_id) as { email_verified_at: string | null } | undefined;
      if (!ownerRow || ownerRow.email_verified_at === null) {
        throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
      }
      userId = seat.account_user_id;
      seatId = seat.id;
    }

    const workspaces = this.workspaces.listForUser(userId);
    const activeWorkspace = workspaces[0] ?? this.workspaces.provisionDefaultWorkspace(userId);

    const now = this.clock.now();
    const sessionId = randomBytes(24).toString("hex");
    const expiresAt = new Date(now.getTime() + SESSION_TTL_DAYS * 24 * 3_600_000).toISOString();

    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, seat_id, active_workspace_id, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(sessionId, userId, seatId, activeWorkspace.id, expiresAt, now.toISOString());

    const session = this.getSession(sessionId);
    if (!session) {
      throw new AppError(500, "INTERNAL_ERROR", "Failed to resolve login session.");
    }

    return { sessionId, session };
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

    const resolved = resolveSessionActor(this.db, sessionRow);
    if (!resolved) {
      return null;
    }

    const { user, actor } = resolved;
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
      actor,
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

  private loadUserDtoOrThrow(userId: string): UserDto {
    const rawUser = this.db
      .prepare(`SELECT * FROM users WHERE id = ?`)
      .get(userId);
    if (!rawUser) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    return toUserDto(rawUser);
  }

  getHideWaitingGame(actor: SessionActorDto): boolean {
    const target = resolveActorPreferencesTarget(actor);
    const prefRow =
      target.type === "member"
        ? (this.db
            .prepare(`SELECT hide_waiting_game FROM team_seats WHERE id = ? AND account_user_id = ?`)
            .get(target.seatId, target.userId) as { hide_waiting_game: number } | undefined)
        : (this.db
            .prepare(`SELECT hide_waiting_game FROM users WHERE id = ?`)
            .get(target.userId) as { hide_waiting_game: number } | undefined);

    return prefRow?.hide_waiting_game === 1;
  }

  setHideWaitingGame(actor: SessionActorDto, hideWaitingGame: boolean): UserDto {
    const target = resolveActorPreferencesTarget(actor);
    const flag = hideWaitingGame ? 1 : 0;

    if (target.type === "member") {
      const res = this.db
        .prepare(
          `UPDATE team_seats SET hide_waiting_game = ? WHERE id = ? AND account_user_id = ?`
        )
        .run(flag, target.seatId, target.userId);
      if (res.changes === 0) {
        throw new AppError(404, "SEAT_NOT_FOUND", "Team seat not found.");
      }

      const user = this.loadUserDtoOrThrow(target.userId);
      return {
        ...user,
        hideWaitingGame
      };
    }

    this.db
      .prepare(`UPDATE users SET hide_waiting_game = ? WHERE id = ?`)
      .run(flag, target.userId);

    return this.loadUserDtoOrThrow(target.userId);
  }
}
