import { createHash, randomBytes } from "node:crypto";
import { PLANS } from "../../shared/plans.js";
import type { Clock, TeamInviteEmailInput } from "../adapters/ports.js";
import type { AppDatabase } from "../db/database.js";

export const INVITE_TTL_HOURS = 72;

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
