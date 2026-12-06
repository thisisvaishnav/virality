import { randomUUID } from "node:crypto";
import { z } from "zod";
import { PLANS } from "../../shared/plans.js";
import {
  PLAN_TIERS,
  SEAT_STATUSES,
  type TeamSeatDto,
  type WorkspaceSeatSummaryDto
} from "../../shared/types.js";
import type { AuthAdminPort, Clock } from "../adapters/ports.js";
import {
  isUuid,
  pgNullableTimestampSchema,
  pgTimestampSchema,
  runPgTransaction,
  type PgQueryable,
  type PgSql
} from "../db/pg-client.js";
import { AppError } from "./errors.js";

const accountSeatOwnerRowSchema = z.object({
  id: z.string(),
  owner_email: z.string(),
  active_workspace_id: z.string().nullable(),
  plan: z.enum(PLAN_TIERS),
  extra_seats: z.number(),
  created_at: pgTimestampSchema
});

const accountSeatRowSchema = z.object({
  id: z.string(),
  account_id: z.string(),
  auth_user_id: z.string().nullable(),
  email: z.string(),
  name: z.string(),
  status: z.enum(SEAT_STATUSES),
  active_workspace_id: z.string().nullable(),
  invited_at: pgTimestampSchema,
  accepted_at: pgNullableTimestampSchema,
  suspended_at: pgNullableTimestampSchema
});

export type PgSeatRow = z.infer<typeof accountSeatRowSchema>;

export interface PendingSupabaseReinvite {
  seatId: string;
  email: string;
  name: string;
  invitedByEmail: string;
  redirectTo: string;
}

function toMemberSeatDto(row: PgSeatRow): TeamSeatDto {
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

function buildSeatSummary(
  account: z.infer<typeof accountSeatOwnerRowSchema>,
  memberRows: PgSeatRow[]
): WorkspaceSeatSummaryDto {
  const planDef = PLANS[account.plan];
  const totalSeats = planDef.includedSeats + account.extra_seats;
  const ownerSeat: TeamSeatDto = {
    id: `owner_${account.id}`,
    email: account.owner_email,
    name: "Account Owner",
    isOwner: true,
    addedAt: account.created_at,
    status: "active",
    acceptedAt: account.created_at,
    suspendedAt: null
  };
  const memberSeats = memberRows.map(toMemberSeatDto);
  const usedSeats =
    1 + memberRows.filter((s) => s.status === "invited" || s.status === "active").length;

  return {
    plan: account.plan,
    includedSeats: planDef.includedSeats,
    extraSeats: account.extra_seats,
    totalSeats,
    usedSeats,
    seats: [ownerSeat, ...memberSeats]
  };
}

function normalizeAppUrl(appUrl: string): string {
  return appUrl.trim().replace(/\/+$/, "");
}

export async function isEmailTakenAcrossAccountsAndSeatsPg(
  queryable: PgQueryable,
  normalizedEmail: string
): Promise<boolean> {
  const existingAccount = await queryable<Array<{ id: string }>>`
    SELECT id FROM accounts WHERE LOWER(owner_email) = ${normalizedEmail} LIMIT 1
  `;
  if (existingAccount[0]) {
    return true;
  }
  const existingSeat = await queryable<Array<{ id: string }>>`
    SELECT id FROM account_seats WHERE LOWER(email) = ${normalizedEmail} LIMIT 1
  `;
  return Boolean(existingSeat[0]);
}

export async function getPgSeatSummary(
  queryable: PgQueryable,
  accountId: string
): Promise<WorkspaceSeatSummaryDto> {
  if (!isUuid(accountId)) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found.");
  }

  const accountRows = await queryable`
    SELECT id, owner_email, active_workspace_id, plan, extra_seats, created_at
    FROM accounts
    WHERE id = ${accountId}
    LIMIT 1
  `;
  if (!accountRows[0]) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found.");
  }
  const account = accountSeatOwnerRowSchema.parse(accountRows[0]);

  const seatRows = await queryable`
    SELECT id, account_id, auth_user_id, email, name, status,
           active_workspace_id, invited_at, accepted_at, suspended_at
    FROM account_seats
    WHERE account_id = ${accountId}
    ORDER BY invited_at ASC, seq ASC
  `;
  return buildSeatSummary(
    account,
    seatRows.map((row) => accountSeatRowSchema.parse(row))
  );
}

/**
 * Atomically enforces Seat capacity and cross-table email uniqueness (`accounts`,
 * `account_seats`, and Supabase Identities), sends an invite via `AuthAdminPort`,
 * and creates the `account_seats` row with `status = 'invited'`.
 */
export async function addPgTeamSeat(input: {
  sql: PgSql;
  clock: Clock;
  authAdmin: AuthAdminPort | null;
  appUrl: string;
  accountId: string;
  email: string;
  name?: string;
}): Promise<{ seat: TeamSeatDto; summary: WorkspaceSeatSummaryDto }> {
  const { sql, clock, authAdmin, accountId } = input;
  if (!isUuid(accountId)) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found.");
  }
  if (!authAdmin) {
    throw new AppError(
      500,
      "AUTH_ADMIN_UNAVAILABLE",
      "Supabase Auth Admin is not configured."
    );
  }

  const normalizedEmail = input.email.trim().toLowerCase();
  const memberName = input.name?.trim() || normalizedEmail.split("@")[0] || "Team member";
  const seatId = randomUUID();
  const redirectTo = `${normalizeAppUrl(input.appUrl)}/accept-invite`;

  // Pre-check Supabase Identity uniqueness before opening a DB lock.
  const existingIdentity = await authAdmin.findUserByEmail(normalizedEmail);
  if (existingIdentity) {
    throw new AppError(
      409,
      "EMAIL_OR_SEAT_UNAVAILABLE",
      "Unable to send an invite to this email address."
    );
  }

  let createdAuthUserId: string | null = null;

  try {
    const summary = await runPgTransaction(sql, async (tx) => {
      const accountRows = await tx`
        SELECT id, owner_email, active_workspace_id, plan, extra_seats, created_at
        FROM accounts
        WHERE id = ${accountId}
        FOR UPDATE
      `;
      if (!accountRows[0]) {
        throw new AppError(404, "USER_NOT_FOUND", "User not found.");
      }
      const account = accountSeatOwnerRowSchema.parse(accountRows[0]);

      const seatRows = await tx`
        SELECT id, account_id, auth_user_id, email, name, status,
               active_workspace_id, invited_at, accepted_at, suspended_at
        FROM account_seats
        WHERE account_id = ${accountId}
        ORDER BY invited_at ASC, seq ASC
      `;
      const memberRows = seatRows.map((row) => accountSeatRowSchema.parse(row));

      const planDef = PLANS[account.plan];
      const totalSeats = planDef.includedSeats + account.extra_seats;
      const usedSeats =
        1 + memberRows.filter((s) => s.status === "invited" || s.status === "active").length;

      if (usedSeats >= totalSeats) {
        const hint =
          account.plan === "agency"
            ? "Purchase an extra seat add-on to add more team members."
            : "Upgrade to Agency for 3 included seats and add-on seat support.";
        throw new AppError(
          403,
          "SEAT_LIMIT_REACHED",
          `All ${totalSeats} seat${totalSeats === 1 ? "" : "s"} on ${planDef.name} are in use. ${hint}`,
          { plan: account.plan, usedSeats, totalSeats }
        );
      }

      if (await isEmailTakenAcrossAccountsAndSeatsPg(tx, normalizedEmail)) {
        throw new AppError(
          409,
          "EMAIL_OR_SEAT_UNAVAILABLE",
          "Unable to send an invite to this email address."
        );
      }

      const authReCheck = await authAdmin.findUserByEmail(normalizedEmail);
      if (authReCheck) {
        throw new AppError(
          409,
          "EMAIL_OR_SEAT_UNAVAILABLE",
          "Unable to send an invite to this email address."
        );
      }

      const invitedAuthUser = await authAdmin.inviteUserByEmail({
        email: normalizedEmail,
        redirectTo,
        data: {
          seatId,
          accountId,
          name: memberName,
          invitedByEmail: account.owner_email
        }
      });
      createdAuthUserId = invitedAuthUser.id;

      const nowIso = clock.now().toISOString();
      await tx`
        INSERT INTO account_seats (
          id, account_id, auth_user_id, email, name, status, active_workspace_id, invited_at
        ) VALUES (
          ${seatId},
          ${accountId},
          ${invitedAuthUser.id},
          ${normalizedEmail},
          ${memberName},
          'invited',
          ${account.active_workspace_id},
          ${nowIso}
        )
      `;

      return await getPgSeatSummary(tx, accountId);
    });

    const createdSeat = summary.seats.find((s) => s.id === seatId);
    if (!createdSeat) {
      throw new AppError(500, "INTERNAL_ERROR", "Failed to load created team seat.");
    }
    return {
      seat: createdSeat,
      summary
    };
  } catch (err) {
    if (createdAuthUserId) {
      await authAdmin.deleteUser(createdAuthUserId).catch(() => {});
    }
    throw err;
  }
}

/**
 * Validates Agency plan + seat capacity and resends a pending Seat invite via
 * `AuthAdminPort.inviteUserByEmail`.
 */
export async function resendPgSeatInvite(input: {
  sql: PgSql;
  clock: Clock;
  authAdmin: AuthAdminPort | null;
  appUrl: string;
  accountId: string;
  seatId: string;
}): Promise<{ seat: TeamSeatDto; summary: WorkspaceSeatSummaryDto }> {
  const { sql, clock, authAdmin, accountId, seatId } = input;
  if (!isUuid(accountId)) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found.");
  }
  if (!isUuid(seatId)) {
    throw new AppError(404, "SEAT_NOT_FOUND", "Team seat not found.");
  }
  if (!authAdmin) {
    throw new AppError(
      500,
      "AUTH_ADMIN_UNAVAILABLE",
      "Supabase Auth Admin is not configured."
    );
  }

  const redirectTo = `${normalizeAppUrl(input.appUrl)}/accept-invite`;

  const summary = await runPgTransaction(sql, async (tx) => {
    const accountRows = await tx`
      SELECT id, owner_email, active_workspace_id, plan, extra_seats, created_at
      FROM accounts
      WHERE id = ${accountId}
      FOR UPDATE
    `;
    if (!accountRows[0]) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }
    const account = accountSeatOwnerRowSchema.parse(accountRows[0]);
    if (account.plan !== "agency") {
      throw new AppError(
        403,
        "AGENCY_PLAN_REQUIRED",
        "Team seat invites require an active Agency plan."
      );
    }

    const seatRows = await tx`
      SELECT id, account_id, auth_user_id, email, name, status,
             active_workspace_id, invited_at, accepted_at, suspended_at
      FROM account_seats
      WHERE account_id = ${accountId}
      ORDER BY invited_at ASC, seq ASC
    `;
    const seats = seatRows.map((row) => accountSeatRowSchema.parse(row));

    const totalSeats = PLANS.agency.includedSeats + account.extra_seats;
    const usedSeats =
      1 + seats.filter((s) => s.status === "invited" || s.status === "active").length;
    if (usedSeats > totalSeats) {
      throw new AppError(
        403,
        "SEAT_LIMIT_REACHED",
        `Your Agency plan exceeds seat capacity (${usedSeats}/${totalSeats} seats). Purchase extra seats or remove unused seats before resending invites.`,
        { plan: account.plan, usedSeats, totalSeats }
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

    const invitedAuthUser = await authAdmin.inviteUserByEmail({
      email: target.email,
      redirectTo,
      data: {
        seatId: target.id,
        accountId,
        name: target.name,
        invitedByEmail: account.owner_email
      }
    });

    const nowIso = clock.now().toISOString();
    const updated = await tx<Array<{ id: string }>>`
      UPDATE account_seats
      SET auth_user_id = COALESCE(auth_user_id, ${invitedAuthUser.id}),
          invited_at = ${nowIso}
      WHERE id = ${seatId} AND account_id = ${accountId} AND status = 'invited'
      RETURNING id
    `;
    if (!updated[0]) {
      throw new AppError(
        400,
        "SEAT_NOT_INVITED",
        "Only pending invited seats can have their invite resent."
      );
    }

    return await getPgSeatSummary(tx, accountId);
  });

  const updatedSeat = summary.seats.find((s) => s.id === seatId);
  if (!updatedSeat) {
    throw new AppError(404, "SEAT_NOT_FOUND", "Team seat not found.");
  }
  return { seat: updatedSeat, summary };
}

/**
 * Deletes the `account_seats` row and deletes the Member's Supabase `auth.users`
 * Identity via `AuthAdminPort` when it is not linked elsewhere.
 */
export async function removePgTeamSeat(input: {
  sql: PgSql;
  authAdmin: AuthAdminPort | null;
  accountId: string;
  seatId: string;
}): Promise<WorkspaceSeatSummaryDto> {
  const { sql, authAdmin, accountId, seatId } = input;
  if (!isUuid(accountId)) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found.");
  }
  if (seatId === `owner_${accountId}`) {
    throw new AppError(
      400,
      "CANNOT_REMOVE_OWNER_SEAT",
      "The account owner seat cannot be removed."
    );
  }
  if (!isUuid(seatId)) {
    throw new AppError(404, "SEAT_NOT_FOUND", "Team seat not found.");
  }

  const { summary, authUserIdToDelete } = await runPgTransaction(sql, async (tx) => {
    const accountRows = await tx<Array<{ id: string }>>`
      SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE
    `;
    if (!accountRows[0]) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found.");
    }

    const deletedRows = await tx<Array<{ auth_user_id: string | null }>>`
      DELETE FROM account_seats
      WHERE id = ${seatId} AND account_id = ${accountId}
      RETURNING auth_user_id
    `;
    if (!deletedRows[0]) {
      throw new AppError(404, "SEAT_NOT_FOUND", "Team seat not found.");
    }

    const candidateAuthUserId = deletedRows[0].auth_user_id;
    let shouldDeleteIdentity = false;
    if (candidateAuthUserId) {
      const stillReferenced = await tx<Array<{ linked: number }>>`
        SELECT 1 AS linked FROM accounts WHERE owner_auth_user_id = ${candidateAuthUserId}
        UNION ALL
        SELECT 1 AS linked FROM account_seats WHERE auth_user_id = ${candidateAuthUserId}
        LIMIT 1
      `;
      shouldDeleteIdentity = stillReferenced.length === 0;
    }

    return {
      summary: await getPgSeatSummary(tx, accountId),
      authUserIdToDelete: shouldDeleteIdentity ? candidateAuthUserId : null
    };
  });

  if (authUserIdToDelete && authAdmin) {
    await authAdmin.deleteUser(authUserIdToDelete);
  }

  return summary;
}

/**
 * Suspends all active and invited non-owner Seats on downgrade off Agency
 * without deleting their `auth.users` Identities.
 */
export async function suspendPgNonOwnerSeatsInTx(
  tx: PgQueryable,
  accountId: string,
  nowIso: string
): Promise<number> {
  const rows = await tx<Array<{ id: string }>>`
    UPDATE account_seats
    SET status = 'suspended',
        suspended_at = ${nowIso}
    WHERE account_id = ${accountId}
      AND status IN ('invited', 'active')
    RETURNING id
  `;
  return rows.length;
}

/**
 * Restores suspended Seats inside an existing transaction in FIFO order
 * (`invited_at ASC, seq ASC`) up to available Agency capacity, returning any
 * pending never-accepted seats that should receive a fresh invite post-commit.
 */
export async function restorePgSuspendedSeatsFifoInTx(
  tx: PgQueryable,
  input: {
    accountId: string;
    appUrl: string;
  }
): Promise<PendingSupabaseReinvite[]> {
  const accountRows = await tx`
    SELECT id, owner_email, active_workspace_id, plan, extra_seats, created_at
    FROM accounts
    WHERE id = ${input.accountId}
    FOR UPDATE
  `;
  if (!accountRows[0]) {
    return [];
  }
  const account = accountSeatOwnerRowSchema.parse(accountRows[0]);
  if (account.plan !== "agency") {
    return [];
  }

  const totalSeats = PLANS.agency.includedSeats + account.extra_seats;
  const occupiedRows = await tx<Array<{ cnt: number }>>`
    SELECT COUNT(*)::int AS cnt
    FROM account_seats
    WHERE account_id = ${input.accountId}
      AND status IN ('invited', 'active')
  `;
  const occupiedCount = occupiedRows[0]?.cnt ?? 0;
  const availableMemberSlots = Math.max(0, totalSeats - 1 - occupiedCount);
  if (availableMemberSlots === 0) {
    return [];
  }

  const suspendedRows = await tx`
    SELECT id, account_id, auth_user_id, email, name, status,
           active_workspace_id, invited_at, accepted_at, suspended_at
    FROM account_seats
    WHERE account_id = ${input.accountId}
      AND status = 'suspended'
    ORDER BY invited_at ASC, seq ASC
    LIMIT ${availableMemberSlots}
  `;
  if (suspendedRows.length === 0) {
    return [];
  }

  const redirectTo = `${normalizeAppUrl(input.appUrl)}/accept-invite`;
  const pendingReinvites: PendingSupabaseReinvite[] = [];

  for (const rawSeat of suspendedRows) {
    const seat = accountSeatRowSchema.parse(rawSeat);
    if (seat.accepted_at !== null && seat.auth_user_id !== null) {
      await tx`
        UPDATE account_seats
        SET status = 'active',
            suspended_at = NULL
        WHERE id = ${seat.id}
      `;
    } else {
      await tx`
        UPDATE account_seats
        SET status = 'invited',
            suspended_at = NULL
        WHERE id = ${seat.id}
      `;
      pendingReinvites.push({
        seatId: seat.id,
        email: seat.email,
        name: seat.name,
        invitedByEmail: account.owner_email,
        redirectTo
      });
    }
  }

  return pendingReinvites;
}

/**
 * Dispatches Supabase Auth invites for restored never-accepted seats after commit.
 */
export async function dispatchPgRestoredSeatInvites(input: {
  sql: PgSql;
  authAdmin: AuthAdminPort | null;
  accountId: string;
  reinvites: PendingSupabaseReinvite[];
}): Promise<void> {
  if (!input.authAdmin || input.reinvites.length === 0) {
    return;
  }

  for (const invite of input.reinvites) {
    const existingIdentity = await input.authAdmin.findUserByEmail(invite.email);
    if (existingIdentity && existingIdentity.emailConfirmedAt !== null) {
      await input.sql`
        UPDATE account_seats
        SET auth_user_id = COALESCE(auth_user_id, ${existingIdentity.id})
        WHERE id = ${invite.seatId} AND account_id = ${input.accountId}
      `;
      continue;
    }

    const invitedAuthUser = await input.authAdmin.inviteUserByEmail({
      email: invite.email,
      redirectTo: invite.redirectTo,
      data: {
        seatId: invite.seatId,
        accountId: input.accountId,
        name: invite.name,
        invitedByEmail: invite.invitedByEmail
      }
    });
    await input.sql`
      UPDATE account_seats
      SET auth_user_id = COALESCE(auth_user_id, ${invitedAuthUser.id})
      WHERE id = ${invite.seatId} AND account_id = ${input.accountId}
    `;
  }
}

/**
 * Transactionally restores suspended Seats in FIFO order and dispatches
 * Supabase invites for pending never-accepted seats post-commit.
 */
export async function restorePgSuspendedSeatsFifo(input: {
  sql: PgSql;
  authAdmin: AuthAdminPort | null;
  appUrl: string;
  accountId: string;
}): Promise<PendingSupabaseReinvite[]> {
  if (!isUuid(input.accountId)) {
    return [];
  }

  const reinvites = await runPgTransaction(input.sql, (tx) =>
    restorePgSuspendedSeatsFifoInTx(tx, {
      accountId: input.accountId,
      appUrl: input.appUrl
    })
  );

  await dispatchPgRestoredSeatInvites({
    sql: input.sql,
    authAdmin: input.authAdmin,
    accountId: input.accountId,
    reinvites
  });

  return reinvites;
}
