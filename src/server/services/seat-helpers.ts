import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { PLANS } from "../../shared/plans.js";
import {
  PLAN_TIERS,
  SEAT_STATUSES,
  type TeamSeatDto,
  type WorkspaceSeatSummaryDto
} from "../../shared/types.js";
import type { Clock, EmailPort, TeamInviteEmailInput } from "../adapters/ports.js";
import { runInTransaction, type AppDatabase } from "../db/database.js";
import { migrateLegacyTeamSeatsForUser } from "../db/schema.js";
import { AppError } from "./errors.js";

export const INVITE_TTL_HOURS = 72;

export const teamSeatRowSchema = z.object({
  id: z.string(),
  account_user_id: z.string(),
  email: z.string(),
  name: z.string(),
  password_hash: z.string().nullable(),
  status: z.enum(SEAT_STATUSES),
  invite_token_hash: z.string().nullable(),
  invite_expires_at: z.string().nullable(),
  invited_at: z.string(),
  accepted_at: z.string().nullable(),
  suspended_at: z.string().nullable(),
  hide_waiting_game: z.number().default(0)
});

export type TeamSeatRow = z.infer<typeof teamSeatRowSchema>;

const userSeatRowSchema = z.object({
  id: z.string(),
  email: z.string(),
  plan: z.enum(PLAN_TIERS),
  extra_seats: z.number(),
  created_at: z.string(),
  team_seats_json: z.string().nullable().optional()
});

type UserSeatRow = z.infer<typeof userSeatRowSchema>;

/** Returns the SHA-256 hex digest of a raw invite token so plaintext tokens are never stored. */
export function hashInviteToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

/** Generates a 256-bit invite token, its SHA-256 hash, and its 72-hour expiration ISO timestamp. */
export function createInviteToken(now: Date): {
  rawToken: string;
  tokenHash: string;
  expiresAt: string;
  inviteUrl: string;
} {
  const rawToken = randomBytes(32).toString("hex");
  const tokenHash = hashInviteToken(rawToken);
  const expiresAt = new Date(now.getTime() + INVITE_TTL_HOURS * 3_600_000).toISOString();
  return {
    rawToken,
    tokenHash,
    expiresAt,
    inviteUrl: `/accept-invite?token=${rawToken}`
  };
}

/** Checks whether an email is already claimed by any Account Owner or team Seat. */
export function isEmailTakenAcrossAccountsAndSeats(
  db: AppDatabase,
  normalizedEmail: string
): boolean {
  const existingUser = db
    .prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
    .get(normalizedEmail);
  if (existingUser) {
    return true;
  }
  const existingSeat = db
    .prepare(`SELECT id FROM team_seats WHERE LOWER(email) = ?`)
    .get(normalizedEmail);
  return Boolean(existingSeat);
}

/** Looks up an active pending invite by raw token and validates its status and expiration. */
export function lookupValidInviteSeat(
  db: AppDatabase,
  rawToken: string,
  now: Date
): { seat: TeamSeatRow; tokenHash: string } {
  const trimmed = rawToken.trim();
  if (!trimmed) {
    throw new AppError(400, "INVALID_INVITE_TOKEN", "Invite link is invalid.");
  }

  const tokenHash = hashInviteToken(trimmed);
  const rawSeat = db
    .prepare(`SELECT * FROM team_seats WHERE invite_token_hash = ?`)
    .get(tokenHash);
  if (!rawSeat) {
    throw new AppError(
      400,
      "INVALID_INVITE_TOKEN",
      "Invite link is invalid or has already been used."
    );
  }

  const seat = teamSeatRowSchema.parse(rawSeat);
  if (seat.status !== "invited" || !seat.invite_expires_at) {
    throw new AppError(
      400,
      "INVALID_INVITE_TOKEN",
      "Invite link is invalid or has already been used."
    );
  }

  if (Date.parse(seat.invite_expires_at) <= now.getTime()) {
    throw new AppError(
      400,
      "TOKEN_EXPIRED",
      "Invite link has expired. Ask the account owner to resend your invite."
    );
  }

  return { seat, tokenHash };
}

function toMemberSeatDto(row: TeamSeatRow): TeamSeatDto {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    isOwner: false,
    addedAt: row.invited_at,
    status: row.status,
    acceptedAt: row.accepted_at,
    suspendedAt: row.suspended_at
  };
}

/** Loads the Account Owner row (migrating legacy JSON seats if present) and all team seat rows. */
export function getSeatState(
  db: AppDatabase,
  userId: string
): { user: UserSeatRow; seats: TeamSeatRow[] } {
  const raw = db
    .prepare(
      `SELECT id, email, plan, extra_seats, created_at, team_seats_json FROM users WHERE id = ?`
    )
    .get(userId);
  if (!raw) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found.");
  }
  const user = userSeatRowSchema.parse(raw);
  migrateLegacyTeamSeatsForUser(db, user.id, user.team_seats_json);

  const rows = db
    .prepare(
      `SELECT id, account_user_id, email, name, password_hash, status,
              invite_token_hash, invite_expires_at, invited_at, accepted_at, suspended_at,
              hide_waiting_game
       FROM team_seats
       WHERE account_user_id = ?
       ORDER BY invited_at ASC, id ASC`
    )
    .all(userId);
  const seats = rows.map((row) => teamSeatRowSchema.parse(row));
  return { user, seats };
}

function buildSeatSummary(user: UserSeatRow, memberRows: TeamSeatRow[]): WorkspaceSeatSummaryDto {
  const planDef = PLANS[user.plan];
  const totalSeats = planDef.includedSeats + user.extra_seats;
  const ownerSeat: TeamSeatDto = {
    id: `owner_${user.id}`,
    email: user.email,
    name: "Account Owner",
    isOwner: true,
    addedAt: user.created_at,
    status: "active",
    acceptedAt: user.created_at,
    suspendedAt: null
  };
  const memberSeats: TeamSeatDto[] = memberRows.map(toMemberSeatDto);
  const seats = [ownerSeat, ...memberSeats];
  const usedSeats =
    1 + memberRows.filter((s) => s.status === "invited" || s.status === "active").length;
  return {
    plan: user.plan,
    includedSeats: planDef.includedSeats,
    extraSeats: user.extra_seats,
    totalSeats,
    usedSeats,
    seats
  };
}

/** Returns the seat capacity summary and roster for an Account Owner. */
export function getSeatSummary(db: AppDatabase, userId: string): WorkspaceSeatSummaryDto {
  const { user, seats } = getSeatState(db, userId);
  return buildSeatSummary(user, seats);
}

/**
 * Atomically checks seat capacity and cross-table email uniqueness, inserts a new
 * invited seat, and dispatches the invite email only after the transaction commits.
 */
export async function addTeamSeat(
  db: AppDatabase,
  clock: Clock,
  emailPort: EmailPort | undefined,
  userId: string,
  input: { email: string; name?: string }
): Promise<{ seat: TeamSeatDto; summary: WorkspaceSeatSummaryDto }> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const seatId = randomUUID();
  const memberName = input.name?.trim() || normalizedEmail.split("@")[0] || "Team member";

  const { summary, inviteEmail } = runInTransaction(db, () => {
    const { user, seats: memberRows } = getSeatState(db, userId);
    const planDef = PLANS[user.plan];
    const totalSeats = planDef.includedSeats + user.extra_seats;
    const usedSeats =
      1 + memberRows.filter((s) => s.status === "invited" || s.status === "active").length;

    if (usedSeats >= totalSeats) {
      const hint =
        user.plan === "agency"
          ? "Purchase an extra seat add-on to add more team members."
          : "Upgrade to Agency for 3 included seats and add-on seat support.";
      throw new AppError(
        403,
        "SEAT_LIMIT_REACHED",
        `All ${totalSeats} seat${totalSeats === 1 ? "" : "s"} on ${planDef.name} are in use. ${hint}`,
        { plan: user.plan, usedSeats, totalSeats }
      );
    }

    if (isEmailTakenAcrossAccountsAndSeats(db, normalizedEmail)) {
      throw new AppError(
        409,
        "EMAIL_OR_SEAT_UNAVAILABLE",
        "Unable to send an invite to this email address."
      );
    }

    const now = clock.now();
    const nowIso = now.toISOString();
    const token = createInviteToken(now);

    db.prepare(
      `INSERT INTO team_seats (
        id, account_user_id, email, name, password_hash, status,
        invite_token_hash, invite_expires_at, invited_at, accepted_at, suspended_at
      ) VALUES (?, ?, ?, ?, NULL, 'invited', ?, ?, ?, NULL, NULL)`
    ).run(
      seatId,
      userId,
      normalizedEmail,
      memberName,
      token.tokenHash,
      token.expiresAt,
      nowIso
    );

    return {
      summary: getSeatSummary(db, userId),
      inviteEmail: {
        to: normalizedEmail,
        token: token.rawToken,
        inviteUrl: token.inviteUrl,
        memberName,
        invitedByEmail: user.email,
        expiresAt: token.expiresAt
      } satisfies TeamInviteEmailInput
    };
  });

  if (emailPort) {
    await emailPort.sendTeamInviteEmail(inviteEmail);
  }

  const createdSeat = summary.seats.find((s) => s.id === seatId);
  if (!createdSeat) {
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load created team seat.");
  }
  return {
    seat: createdSeat,
    summary
  };
}

/**
 * Atomically validates Agency plan + seat capacity, rotates an invited seat's token
 * with a `status = 'invited'` guard, and dispatches the fresh invite email post-commit.
 */
export async function resendSeatInvite(
  db: AppDatabase,
  clock: Clock,
  emailPort: EmailPort | undefined,
  userId: string,
  seatId: string
): Promise<{ seat: TeamSeatDto; summary: WorkspaceSeatSummaryDto }> {
  const { summary, inviteEmail } = runInTransaction(db, () => {
    const { user, seats } = getSeatState(db, userId);
    if (user.plan !== "agency") {
      throw new AppError(
        403,
        "AGENCY_PLAN_REQUIRED",
        "Team seat invites require an active Agency plan."
      );
    }

    const totalSeats = PLANS.agency.includedSeats + user.extra_seats;
    const usedSeats =
      1 + seats.filter((s) => s.status === "invited" || s.status === "active").length;
    if (usedSeats > totalSeats) {
      throw new AppError(
        403,
        "SEAT_LIMIT_REACHED",
        `Your Agency plan exceeds seat capacity (${usedSeats}/${totalSeats} seats). Purchase extra seats or remove unused seats before resending invites.`,
        { plan: user.plan, usedSeats, totalSeats }
      );
    }

    const target = seats.find((s) => s.id === seatId);
    if (!target) {
      throw new AppError(404, "SEAT_NOT_FOUND", "Team seat not found.");
    }
    if (target.status !== "invited") {
      throw new AppError(
        400,
        "SEAT_NOT_INVITED",
        "Only pending invited seats can have their invite resent."
      );
    }

    const token = createInviteToken(clock.now());
    const updateRes = db
      .prepare(
        `UPDATE team_seats
         SET invite_token_hash = ?, invite_expires_at = ?
         WHERE id = ? AND account_user_id = ? AND status = 'invited'`
      )
      .run(token.tokenHash, token.expiresAt, seatId, userId);
    if (updateRes.changes !== 1) {
      throw new AppError(
        400,
        "SEAT_NOT_INVITED",
        "Only pending invited seats can have their invite resent."
      );
    }

    return {
      summary: getSeatSummary(db, userId),
      inviteEmail: {
        to: target.email,
        token: token.rawToken,
        inviteUrl: token.inviteUrl,
        memberName: target.name,
        invitedByEmail: user.email,
        expiresAt: token.expiresAt
      } satisfies TeamInviteEmailInput
    };
  });

  if (emailPort) {
    await emailPort.sendTeamInviteEmail(inviteEmail);
  }

  const updatedSeat = summary.seats.find((s) => s.id === seatId);
  if (!updatedSeat) {
    throw new AppError(404, "SEAT_NOT_FOUND", "Team seat not found.");
  }
  return { seat: updatedSeat, summary };
}

/** Revokes any active Member sessions and deletes the non-owner seat inside one transaction. */
export function removeTeamSeat(
  db: AppDatabase,
  userId: string,
  seatId: string
): WorkspaceSeatSummaryDto {
  return runInTransaction(db, () => {
    const { user } = getSeatState(db, userId);
    if (seatId === `owner_${user.id}`) {
      throw new AppError(
        400,
        "CANNOT_REMOVE_OWNER_SEAT",
        "The account owner seat cannot be removed."
      );
    }

    db.prepare(`DELETE FROM sessions WHERE user_id = ? AND seat_id = ?`).run(userId, seatId);

    const res = db
      .prepare(`DELETE FROM team_seats WHERE id = ? AND account_user_id = ?`)
      .run(seatId, userId);
    if (res.changes === 0) {
      throw new AppError(404, "SEAT_NOT_FOUND", "Team seat not found.");
    }

    return getSeatSummary(db, userId);
  });
}

/**
 * Restores suspended seats in FIFO order (`invited_at ASC, id ASC`) up to available
 * Agency slots, returning invite emails to dispatch after the transaction commits.
 */
export function restoreSuspendedSeatsFifo(
  db: AppDatabase,
  clock: Clock,
  accountUserId: string,
  ownerEmail: string
): TeamInviteEmailInput[] {
  const userRow = db
    .prepare(`SELECT plan, extra_seats FROM users WHERE id = ?`)
    .get(accountUserId) as { plan: string; extra_seats: number } | undefined;

  if (!userRow || userRow.plan !== "agency") {
    return [];
  }

  const totalSeats = PLANS.agency.includedSeats + userRow.extra_seats;
  const occupiedRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM team_seats
       WHERE account_user_id = ? AND status IN ('invited', 'active')`
    )
    .get(accountUserId) as { cnt: number };

  const availableMemberSlots = Math.max(0, totalSeats - 1 - occupiedRow.cnt);
  if (availableMemberSlots === 0) {
    return [];
  }

  const suspendedRows = db
    .prepare(
      `SELECT id, email, name, password_hash
       FROM team_seats
       WHERE account_user_id = ? AND status = 'suspended'
       ORDER BY invited_at ASC, id ASC
       LIMIT ?`
    )
    .all(accountUserId, availableMemberSlots) as Array<{
    id: string;
    email: string;
    name: string;
    password_hash: string | null;
  }>;

  if (suspendedRows.length === 0) {
    return [];
  }

  const now = clock.now();
  const pendingInvites: TeamInviteEmailInput[] = [];
  const activateStmt = db.prepare(
    `UPDATE team_seats SET status = 'active', suspended_at = NULL WHERE id = ?`
  );
  const reinviteStmt = db.prepare(
    `UPDATE team_seats
     SET status = 'invited', suspended_at = NULL, invite_token_hash = ?, invite_expires_at = ?
     WHERE id = ?`
  );

  for (const seat of suspendedRows) {
    if (seat.password_hash !== null) {
      activateStmt.run(seat.id);
    } else {
      const token = createInviteToken(now);
      reinviteStmt.run(token.tokenHash, token.expiresAt, seat.id);
      pendingInvites.push({
        to: seat.email,
        token: token.rawToken,
        inviteUrl: token.inviteUrl,
        memberName: seat.name,
        invitedByEmail: ownerEmail,
        expiresAt: token.expiresAt
      });
    }
  }

  return pendingInvites;
}
