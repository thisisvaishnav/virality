import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BillingPort } from "../../src/server/adapters/ports.js";
import {
  MutableClock,
  StubBillingAdapter,
  StubEmailAdapter
} from "../../src/server/adapters/stubs.js";
import { createApp, type AppInstance } from "../../src/server/app.js";

async function createVerifiedAgencyOwner(
  instance: AppInstance,
  emailAdapter: StubEmailAdapter,
  emailAddress: string
): Promise<{ cookie: string; userId: string }> {
  const signup = await instance.app.request("/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: emailAddress,
      password: "owner-password-123"
    })
  });
  expect(signup.status).toBe(201);

  const verif = [...emailAdapter.outbox]
    .reverse()
    .find((m) => m.kind === "verification" && m.to === emailAddress.toLowerCase());
  if (!verif || verif.kind !== "verification") {
    throw new Error(`Missing verification email for ${emailAddress}`);
  }

  const verifyRes = await instance.app.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: verif.token })
  });
  expect(verifyRes.status).toBe(200);
  const cookie = verifyRes.headers.get("set-cookie")!.split(";")[0]!;
  const verifyBody = (await verifyRes.json()) as { user: { id: string } };

  const upgradeRes = await instance.app.request("/api/billing/checkout", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ plan: "agency", interval: "monthly" })
  });
  expect(upgradeRes.status).toBe(200);

  return { cookie, userId: verifyBody.user.id };
}

describe("Transaction rollback and post-commit email dispatch contracts", () => {
  let instance: AppInstance;
  let clock: MutableClock;
  let email: StubEmailAdapter;
  let shouldFailBillingCheckout: boolean;

  beforeEach(() => {
    clock = new MutableClock("2026-07-01T10:00:00.000Z");
    email = new StubEmailAdapter(clock);
    shouldFailBillingCheckout = false;
    const baseBilling = new StubBillingAdapter();
    const controllableBilling: BillingPort = {
      checkoutPlan: async () => {
        if (shouldFailBillingCheckout) {
          throw new Error("Simulated billing provider outage");
        }
        return baseBilling.checkoutPlan();
      },
      purchaseTopup: () => baseBilling.purchaseTopup(),
      addExtraSeats: () => baseBilling.addExtraSeats()
    };

    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      billing: controllableBilling,
      enableDevOutbox: true,
      queueOptions: { autoStart: false }
    });
  });

  afterEach(() => {
    instance.close();
  });

  it("rolls back addTeamSeat (including legacy seat migration) and sends zero emails on SQLite trigger failure", async () => {
    const owner = await createVerifiedAgencyOwner(instance, email, "tx.addseat@example.com");
    const db = instance.services.db;

    // Seed legacy team_seats_json so addTeamSeat mutates both users and team_seats inside runInTransaction
    const legacyJson = JSON.stringify([
      {
        id: "legacy_tx_seat",
        email: "legacy.tx@example.com",
        name: "Legacy Tx",
        addedAt: "2026-01-10T00:00:00.000Z"
      }
    ]);
    db.prepare(`UPDATE users SET team_seats_json = ? WHERE id = ?`).run(
      legacyJson,
      owner.userId
    );

    // Trigger fails on the new seat insert AFTER migrateLegacyTeamSeatsForUser already wrote to team_seats & users
    db.exec(`
      CREATE TRIGGER fail_new_seat_insert
      BEFORE INSERT ON team_seats
      WHEN NEW.email = 'trigger.fail@example.com'
      BEGIN
        SELECT RAISE(ABORT, 'forced_seat_insert_failure');
      END;
    `);

    const sendSpy = vi.spyOn(email, "sendTeamInviteEmail");
    const outboxBefore = email.outbox.length;

    const res = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ email: "trigger.fail@example.com", name: "Trigger Fail" })
    });
    expect(res.status).toBe(500);

    // Zero partial DB mutations persisted
    const seatsCount = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM team_seats WHERE account_user_id = ?`)
        .get(owner.userId) as { cnt: number }
    ).cnt;
    expect(seatsCount).toBe(0);

    const userRow = db
      .prepare(`SELECT team_seats_json FROM users WHERE id = ?`)
      .get(owner.userId) as { team_seats_json: string | null };
    expect(userRow.team_seats_json).toBe(legacyJson);

    // Zero post-commit invite emails dispatched
    expect(sendSpy).not.toHaveBeenCalled();
    expect(email.outbox).toHaveLength(outboxBefore);
  });

  it("rolls back resendSeatInvite token rotation and sends zero emails on SQLite trigger failure", async () => {
    const owner = await createVerifiedAgencyOwner(instance, email, "tx.resend@example.com");
    const db = instance.services.db;

    const addRes = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ email: "pending.resend@example.com", name: "Pending Resend" })
    });
    expect(addRes.status).toBe(201);
    const seatId = ((await addRes.json()) as { seat: { id: string } }).seat.id;

    const originalEmail = [...email.outbox]
      .reverse()
      .find((m) => m.kind === "team_invite" && m.to === "pending.resend@example.com");
    if (!originalEmail || originalEmail.kind !== "team_invite") {
      throw new Error("Missing original invite email");
    }

    const originalSeatRow = db
      .prepare(`SELECT invite_token_hash, invite_expires_at FROM team_seats WHERE id = ?`)
      .get(seatId) as { invite_token_hash: string; invite_expires_at: string };

    // Advance clock so rotated expiration would differ if not rolled back
    clock.advanceHours(2);

    // AFTER UPDATE trigger fires after the UPDATE statement executes, proving transaction rollback restores row
    db.exec(`
      CREATE TRIGGER fail_seat_resend
      AFTER UPDATE ON team_seats
      WHEN NEW.id = '${seatId}'
      BEGIN
        SELECT RAISE(ABORT, 'forced_resend_update_failure');
      END;
    `);

    const sendSpy = vi.spyOn(email, "sendTeamInviteEmail");
    const outboxBefore = email.outbox.length;

    const resendRes = await instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(seatId)}/resend`,
      { method: "POST", headers: { cookie: owner.cookie } }
    );
    expect(resendRes.status).toBe(500);

    const afterSeatRow = db
      .prepare(`SELECT invite_token_hash, invite_expires_at FROM team_seats WHERE id = ?`)
      .get(seatId) as { invite_token_hash: string; invite_expires_at: string };
    expect(afterSeatRow).toEqual(originalSeatRow);

    // Original invite token remains valid because rotation rolled back
    const inspectRes = await instance.app.request(
      `/api/auth/invites/inspect?token=${encodeURIComponent(originalEmail.token)}`
    );
    expect(inspectRes.status).toBe(200);

    expect(sendSpy).not.toHaveBeenCalled();
    expect(email.outbox).toHaveLength(outboxBefore);
  });

  it("rolls back checkoutPlan downgrade on BillingPort failure and SQLite trigger failure with zero partial DB mutations", async () => {
    const owner = await createVerifiedAgencyOwner(instance, email, "tx.downgrade@example.com");
    const db = instance.services.db;

    // Purchase 1 extra seat so downgrade must also reset extra_seats
    const extraRes = await instance.app.request("/api/billing/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ addSeats: 1 })
    });
    expect(extraRes.status).toBe(200);

    // Invite Member 1 (accepted/active) and Member 2 (invited)
    const inv1 = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ email: "dg.active@example.com", name: "DG Active" })
    });
    expect(inv1.status).toBe(201);
    const inv1Msg = [...email.outbox]
      .reverse()
      .find((m) => m.kind === "team_invite" && m.to === "dg.active@example.com");
    if (!inv1Msg || inv1Msg.kind !== "team_invite") {
      throw new Error("Missing dg.active invite");
    }
    const acceptRes = await instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: inv1Msg.token,
        email: "dg.active@example.com",
        password: "member-password-123"
      })
    });
    expect(acceptRes.status).toBe(200);
    const memberCookie = acceptRes.headers.get("set-cookie")!.split(";")[0]!;

    const inv2 = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ email: "dg.invited@example.com", name: "DG Invited" })
    });
    expect(inv2.status).toBe(201);

    const ledgerCountBefore = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM minute_ledger WHERE user_id = ?`)
        .get(owner.userId) as { cnt: number }
    ).cnt;
    const upgradeEventsBefore = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM analytics_events WHERE user_id = ? AND event_name = 'upgrade_completed'`
        )
        .get(owner.userId) as { cnt: number }
    ).cnt;
    const outboxBefore = email.outbox.length;

    // 1. Adapter failure (BillingPort throws)
    shouldFailBillingCheckout = true;
    const adapterFailRes = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    expect(adapterFailRes.status).toBe(500);
    shouldFailBillingCheckout = false;

    // 2. SQLite trigger failure AFTER ledger.applyPlanChange, extra_seats reset, seat suspension, and session deletion
    db.exec(`
      CREATE TRIGGER fail_downgrade_analytics
      BEFORE INSERT ON analytics_events
      WHEN NEW.event_name = 'upgrade_completed'
      BEGIN
        SELECT RAISE(ABORT, 'forced_downgrade_tx_failure');
      END;
    `);

    const txFailRes = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    expect(txFailRes.status).toBe(500);

    // Verify all tables rolled back cleanly
    const userRow = db
      .prepare(`SELECT plan, extra_seats FROM users WHERE id = ?`)
      .get(owner.userId) as { plan: string; extra_seats: number };
    expect(userRow).toEqual({ plan: "agency", extra_seats: 1 });

    const ledgerCountAfter = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM minute_ledger WHERE user_id = ?`)
        .get(owner.userId) as { cnt: number }
    ).cnt;
    expect(ledgerCountAfter).toBe(ledgerCountBefore);

    const upgradeEventsAfter = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM analytics_events WHERE user_id = ? AND event_name = 'upgrade_completed'`
        )
        .get(owner.userId) as { cnt: number }
    ).cnt;
    expect(upgradeEventsAfter).toBe(upgradeEventsBefore);

    const seatRows = db
      .prepare(`SELECT email, status, suspended_at FROM team_seats WHERE account_user_id = ?`)
      .all(owner.userId) as Array<{ email: string; status: string; suspended_at: string | null }>;
    expect(
      Object.fromEntries(seatRows.map((r) => [r.email, { status: r.status, suspendedAt: r.suspended_at }]))
    ).toEqual({
      "dg.active@example.com": { status: "active", suspendedAt: null },
      "dg.invited@example.com": { status: "invited", suspendedAt: null }
    });

    // Member session was NOT deleted
    const memberMe = await instance.app.request("/api/auth/me", {
      headers: { cookie: memberCookie }
    });
    expect(memberMe.status).toBe(200);
    expect(email.outbox).toHaveLength(outboxBefore);
  });

  it("rolls back checkoutPlan Agency restore and sends zero reinvite emails on SQLite trigger failure", async () => {
    const owner = await createVerifiedAgencyOwner(instance, email, "tx.restore@example.com");
    const db = instance.services.db;

    // Create 1 active seat and 1 passwordless invited seat
    const inv1 = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ email: "rs.active@example.com", name: "RS Active" })
    });
    expect(inv1.status).toBe(201);
    const inv1Msg = [...email.outbox]
      .reverse()
      .find((m) => m.kind === "team_invite" && m.to === "rs.active@example.com");
    if (!inv1Msg || inv1Msg.kind !== "team_invite") {
      throw new Error("Missing rs.active invite");
    }
    const acceptRes = await instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: inv1Msg.token,
        email: "rs.active@example.com",
        password: "member-password-123"
      })
    });
    expect(acceptRes.status).toBe(200);

    const inv2 = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ email: "rs.invited@example.com", name: "RS Invited" })
    });
    expect(inv2.status).toBe(201);

    // Cleanly downgrade to Pro so both seats are suspended
    const downgradeRes = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    expect(downgradeRes.status).toBe(200);

    const ledgerCountBeforeRestore = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM minute_ledger WHERE user_id = ?`)
        .get(owner.userId) as { cnt: number }
    ).cnt;

    // Trigger fails at end of checkoutPlan transaction AFTER restoreSuspendedSeatsFifo updated team_seats
    db.exec(`
      CREATE TRIGGER fail_restore_analytics
      BEFORE INSERT ON analytics_events
      WHEN NEW.event_name = 'upgrade_completed'
      BEGIN
        SELECT RAISE(ABORT, 'forced_restore_tx_failure');
      END;
    `);

    const sendSpy = vi.spyOn(email, "sendTeamInviteEmail");
    const outboxBeforeRestore = email.outbox.length;

    const restoreFailRes = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ plan: "agency", interval: "monthly" })
    });
    expect(restoreFailRes.status).toBe(500);

    // Plan, ledger, and suspended seats all rolled back cleanly
    const userRow = db
      .prepare(`SELECT plan FROM users WHERE id = ?`)
      .get(owner.userId) as { plan: string };
    expect(userRow.plan).toBe("pro");

    const ledgerCountAfterRestore = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM minute_ledger WHERE user_id = ?`)
        .get(owner.userId) as { cnt: number }
    ).cnt;
    expect(ledgerCountAfterRestore).toBe(ledgerCountBeforeRestore);

    const seatRows = db
      .prepare(
        `SELECT email, status, invite_token_hash, suspended_at
         FROM team_seats WHERE account_user_id = ?`
      )
      .all(owner.userId) as Array<{
      email: string;
      status: string;
      invite_token_hash: string | null;
      suspended_at: string | null;
    }>;

    for (const row of seatRows) {
      expect(row.status).toBe("suspended");
      expect(row.suspended_at).not.toBeNull();
      expect(row.invite_token_hash).toBeNull();
    }

    // Zero reinvite emails dispatched because transaction rolled back
    expect(sendSpy).not.toHaveBeenCalled();
    expect(email.outbox).toHaveLength(outboxBeforeRestore);
  });
});
