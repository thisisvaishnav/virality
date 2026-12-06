import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  restorePgSuspendedSeatsFifo,
  suspendPgNonOwnerSeatsInTx
} from "../../src/server/services/pg-seats.js";
import { runPgTransaction } from "../../src/server/db/pg-client.js";
import {
  bootstrapPgOwner,
  createPgAppHarness,
  type BootstrappedOwner,
  type PgAppHarness
} from "../helpers/pg-app.js";

describe("Multi-user Agency seat invites, accept-invite, permissions, suspension, and account deletion", () => {
  let harness: PgAppHarness;

  beforeEach(async () => {
    harness = await createPgAppHarness({
      initialIso: "2026-07-01T10:00:00.000Z"
    });
  });

  afterEach(async () => {
    harness.instance.close();
    await harness.ctx.cleanup();
  });

  async function promotePlanInPg(
    accountId: string,
    plan: "pro" | "agency",
    extraSeats = 0
  ): Promise<void> {
    await harness.ctx.sql`
      UPDATE accounts
      SET plan = ${plan}, extra_seats = ${extraSeats}
      WHERE id = ${accountId}
    `;
  }

  async function inviteAndAcceptMember(
    owner: BootstrappedOwner,
    emailAddress: string,
    name: string,
    options?: { viaGoogleOAuth?: boolean }
  ): Promise<{
    seatId: string;
    authUserId: string;
    token: string;
    headers: { authorization: string };
  }> {
    const inviteRes = await harness.instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ email: emailAddress, name })
    });
    expect(inviteRes.status).toBe(201);
    const inviteBody = (await inviteRes.json()) as { seat: { id: string } };
    const normalizedEmail = emailAddress.trim().toLowerCase();

    const invitedIdentity = await harness.authAdmin.findUserByEmail(normalizedEmail);
    expect(invitedIdentity).not.toBeNull();

    let acceptAuthUserId = invitedIdentity!.id;
    if (options?.viaGoogleOAuth) {
      // Simulate Google OAuth signing in under a different confirmed authUserId with the invited email
      const oauthAuth = await harness.ctx.insertAuthUser(undefined, normalizedEmail);
      harness.authAdmin.seedUser({ id: oauthAuth.id, email: normalizedEmail });
      acceptAuthUserId = oauthAuth.id;
    } else {
      // Simulate user confirming invite link & setting password via Supabase client
      harness.authAdmin.seedUser({ id: invitedIdentity!.id, email: normalizedEmail });
    }

    const token = `tok-member-${randomUUID()}`;
    harness.jwtVerifier.registerToken(token, {
      authUserId: acceptAuthUserId,
      email: normalizedEmail,
      emailVerified: true
    });

    const acceptRes = await harness.instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ seatId: inviteBody.seat.id })
    });
    expect(acceptRes.status).toBe(200);

    return {
      seatId: inviteBody.seat.id,
      authUserId: acceptAuthUserId,
      token,
      headers: { authorization: `Bearer ${token}` }
    };
  }

  it("invites seats via AuthAdminPort, enforces email match on /api/auth/accept-invite, and resolves Member actor", async () => {
    const owner = await bootstrapPgOwner(harness, "agency.owner@example.com");
    await promotePlanInPg(owner.userId, "agency");

    // Owner session carries owner actor
    const ownerMeRes = await harness.instance.app.request("/api/auth/me", {
      headers: owner.headers
    });
    expect(ownerMeRes.status).toBe(200);
    const ownerMe = (await ownerMeRes.json()) as {
      actor: {
        type: string;
        userId: string;
        authUserId?: string;
        seatId: string | null;
        email: string;
        name: string;
        isOwner: boolean;
      };
    };
    expect(ownerMe.actor).toEqual({
      type: "owner",
      userId: owner.userId,
      authUserId: owner.authUserId,
      seatId: null,
      email: "agency.owner@example.com",
      name: "Account Owner",
      isOwner: true
    });

    // Invite a team member
    const inviteRes = await harness.instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ email: "Member.One@Example.com", name: "Member One" })
    });
    expect(inviteRes.status).toBe(201);
    const inviteBody = (await inviteRes.json()) as {
      seat: { id: string; email: string; name: string; status: string; isOwner: boolean };
      summary: { usedSeats: number; totalSeats: number };
    };
    expect(inviteBody.seat.email).toBe("member.one@example.com");
    expect(inviteBody.seat.status).toBe("invited");
    expect(inviteBody.seat.isOwner).toBe(false);
    expect(inviteBody.summary.usedSeats).toBe(2);
    expect(inviteBody.summary.totalSeats).toBe(3);

    // AuthAdminPort recorded Supabase invite targeting /accept-invite
    expect(harness.authAdmin.invites).toHaveLength(1);
    expect(harness.authAdmin.invites[0]).toMatchObject({
      email: "member.one@example.com",
      redirectTo: "http://localhost:5173/accept-invite"
    });

    const invitedAuthUser = await harness.authAdmin.findUserByEmail("member.one@example.com");
    expect(invitedAuthUser).not.toBeNull();
    const [seatRow] = await harness.ctx.sql<Array<{ auth_user_id: string | null; status: string }>>`
      SELECT auth_user_id, status FROM account_seats WHERE id = ${inviteBody.seat.id}
    `;
    expect(seatRow?.auth_user_id).toBe(invitedAuthUser!.id);
    expect(seatRow?.status).toBe("invited");

    // Unverified JWT cannot accept invite -> 403 EMAIL_NOT_VERIFIED
    const unverifiedToken = `tok-unverified-${randomUUID()}`;
    harness.jwtVerifier.registerToken(unverifiedToken, {
      authUserId: invitedAuthUser!.id,
      email: "member.one@example.com",
      emailVerified: false
    });
    const unverifiedAccept = await harness.instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { authorization: `Bearer ${unverifiedToken}` }
    });
    expect(unverifiedAccept.status).toBe(403);
    expect(((await unverifiedAccept.json()) as { error: { code: string } }).error.code).toBe(
      "EMAIL_NOT_VERIFIED"
    );

    // Wrong email on accept-invite is rejected with 403 INVITE_EMAIL_MISMATCH
    const wrongAuth = await harness.ctx.insertAuthUser(undefined, "attacker@example.com");
    harness.authAdmin.seedUser({ id: wrongAuth.id, email: "attacker@example.com" });
    const wrongToken = `tok-attacker-${randomUUID()}`;
    harness.jwtVerifier.registerToken(wrongToken, {
      authUserId: wrongAuth.id,
      email: "attacker@example.com",
      emailVerified: true
    });
    const mismatchRes = await harness.instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${wrongToken}`
      },
      body: JSON.stringify({ seatId: inviteBody.seat.id })
    });
    expect(mismatchRes.status).toBe(403);
    expect(((await mismatchRes.json()) as { error: { code: string } }).error.code).toBe(
      "INVITE_EMAIL_MISMATCH"
    );

    // Unknown email without seatId returns 404 INVITE_NOT_FOUND
    const unknownAccept = await harness.instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { authorization: `Bearer ${wrongToken}` }
    });
    expect(unknownAccept.status).toBe(404);
    expect(((await unknownAccept.json()) as { error: { code: string } }).error.code).toBe(
      "INVITE_NOT_FOUND"
    );

    // Owner cannot claim a member seat
    const ownerClaimRes = await harness.instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...owner.headers
      },
      body: JSON.stringify({ seatId: inviteBody.seat.id })
    });
    expect(ownerClaimRes.status).toBe(403);

    // Valid accept-invite with Google OAuth identity (matching email, new auth_user_id) activates seat & cleans up stale invited auth user
    const oauthMemberAuth = await harness.ctx.insertAuthUser(undefined, "member.one@example.com");
    harness.authAdmin.seedUser({ id: oauthMemberAuth.id, email: "member.one@example.com" });
    const memberToken = `tok-member-oauth-${randomUUID()}`;
    harness.jwtVerifier.registerToken(memberToken, {
      authUserId: oauthMemberAuth.id,
      email: "member.one@example.com",
      emailVerified: true
    });

    const acceptRes = await harness.instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${memberToken}`
      },
      body: JSON.stringify({ expectedEmail: "MEMBER.ONE@example.com" })
    });
    expect(acceptRes.status).toBe(200);
    const acceptBody = (await acceptRes.json()) as {
      user: { id: string; email: string };
      actor: {
        type: string;
        userId: string;
        authUserId: string;
        seatId: string | null;
        email: string;
        name: string;
        isOwner: boolean;
      };
    };
    expect(acceptBody.user.id).toBe(owner.userId);
    expect(acceptBody.actor).toEqual({
      type: "member",
      userId: owner.userId,
      authUserId: oauthMemberAuth.id,
      seatId: inviteBody.seat.id,
      email: "member.one@example.com",
      name: "Member One",
      isOwner: false
    });

    // Unused provisional invited auth user was cleaned up
    expect(await harness.authAdmin.getUserById(invitedAuthUser!.id)).toBeNull();

    // Idempotent repeat call by same authenticated Member returns 200
    const repeatAccept = await harness.instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { authorization: `Bearer ${memberToken}` }
    });
    expect(repeatAccept.status).toBe(200);
  });

  it("enforces neutral 409 conflicts across accounts, seats, and Supabase Identities, plus resend validation", async () => {
    const ownerA = await bootstrapPgOwner(harness, "owner.a@example.com");
    const ownerB = await bootstrapPgOwner(harness, "owner.b@example.com");
    await promotePlanInPg(ownerA.userId, "agency");
    await promotePlanInPg(ownerB.userId, "agency");

    // Pre-existing unlinked Supabase Identity should also yield neutral 409
    const existingSupabase = await harness.ctx.insertAuthUser(undefined, "existing.id@example.com");
    harness.authAdmin.seedUser({ id: existingSupabase.id, email: "existing.id@example.com" });

    // Owner A invites seat1
    const seat1Res = await harness.instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...ownerA.headers },
      body: JSON.stringify({ email: "seat1@example.com", name: "Seat One" })
    });
    expect(seat1Res.status).toBe(201);
    const seat1Body = (await seat1Res.json()) as { seat: { id: string } };

    // All collision cases return the exact same neutral 409 error code & message
    const collisionPayloads = [
      "owner.a@example.com", // owner's own email
      "seat1@example.com", // existing seat on same account
      "owner.b@example.com", // existing user on another account
      "existing.id@example.com" // pre-existing Supabase identity
    ];
    for (const collisionEmail of collisionPayloads) {
      const res = await harness.instance.app.request("/api/workspaces/seats", {
        method: "POST",
        headers: { "content-type": "application/json", ...ownerA.headers },
        body: JSON.stringify({ email: collisionEmail })
      });
      expect(res.status).toBe(409);
      expect((await res.json()) as { error: { code: string; message: string } }).toEqual({
        error: {
          code: "EMAIL_OR_SEAT_UNAVAILABLE",
          message: "Unable to send an invite to this email address."
        }
      });
    }

    // Cross-account seat collision (Owner B tries to invite seat1@example.com)
    const crossSeatRes = await harness.instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...ownerB.headers },
      body: JSON.stringify({ email: "seat1@example.com" })
    });
    expect(crossSeatRes.status).toBe(409);
    expect((await crossSeatRes.json()) as { error: { code: string; message: string } }).toEqual({
      error: {
        code: "EMAIL_OR_SEAT_UNAVAILABLE",
        message: "Unable to send an invite to this email address."
      }
    });

    // Resend works for pending invited seat on Agency
    const invitesBeforeResend = harness.authAdmin.invites.length;
    const resendRes = await harness.instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(seat1Body.seat.id)}/resend`,
      { method: "POST", headers: ownerA.headers }
    );
    expect(resendRes.status).toBe(200);
    expect(harness.authAdmin.invites.length).toBe(invitesBeforeResend + 1);
    expect(harness.authAdmin.invites[harness.authAdmin.invites.length - 1]).toMatchObject({
      email: "seat1@example.com",
      redirectTo: "http://localhost:5173/accept-invite"
    });

    // Rejects resend on non-Agency plan with 403 AGENCY_PLAN_REQUIRED
    await promotePlanInPg(ownerA.userId, "pro");
    const nonAgencyResend = await harness.instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(seat1Body.seat.id)}/resend`,
      { method: "POST", headers: ownerA.headers }
    );
    expect(nonAgencyResend.status).toBe(403);
    expect(((await nonAgencyResend.json()) as { error: { code: string } }).error.code).toBe(
      "AGENCY_PLAN_REQUIRED"
    );

    // Restore Agency plan, over-seed capacity (4 used / 3 total) -> 403 SEAT_LIMIT_REACHED
    await promotePlanInPg(ownerA.userId, "agency");
    const capBId = randomUUID();
    const capCId = randomUUID();
    await harness.ctx.sql`
      INSERT INTO account_seats (id, account_id, email, name, status, invited_at)
      VALUES
        (${capBId}, ${ownerA.userId}, 'cap.b@example.com', 'Cap B', 'invited', '2026-07-01T10:05:00.000Z'),
        (${capCId}, ${ownerA.userId}, 'cap.c@example.com', 'Cap C', 'invited', '2026-07-01T10:06:00.000Z')
    `;
    const overcapRes = await harness.instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(seat1Body.seat.id)}/resend`,
      { method: "POST", headers: ownerA.headers }
    );
    expect(overcapRes.status).toBe(403);
    expect(((await overcapRes.json()) as { error: { code: string } }).error.code).toBe(
      "SEAT_LIMIT_REACHED"
    );

    // Clean up extra over-capacity seat, activate seat1, then resend -> 400 SEAT_NOT_INVITED
    await harness.ctx.sql`DELETE FROM account_seats WHERE id = ${capCId}`;
    const seat1Auth = await harness.authAdmin.findUserByEmail("seat1@example.com");
    harness.authAdmin.seedUser({ id: seat1Auth!.id, email: "seat1@example.com" });
    const seat1Token = `tok-seat1-${randomUUID()}`;
    harness.jwtVerifier.registerToken(seat1Token, {
      authUserId: seat1Auth!.id,
      email: "seat1@example.com",
      emailVerified: true
    });
    expect(
      (
        await harness.instance.app.request("/api/auth/accept-invite", {
          method: "POST",
          headers: { authorization: `Bearer ${seat1Token}` }
        })
      ).status
    ).toBe(200);

    const activeResend = await harness.instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(seat1Body.seat.id)}/resend`,
      { method: "POST", headers: ownerA.headers }
    );
    expect(activeResend.status).toBe(400);
    expect(((await activeResend.json()) as { error: { code: string } }).error.code).toBe(
      "SEAT_NOT_INVITED"
    );
  });

  it("enforces Member OWNER_REQUIRED guards, isolated preferences/activeWorkspace, social alerts, and seat removal deleting Supabase Identity", async () => {
    const owner = await bootstrapPgOwner(harness, "team.owner@example.com");
    await promotePlanInPg(owner.userId, "agency");

    const ws2Res = await harness.instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ name: "Client Two", creatorName: "Client Two" })
    });
    expect(ws2Res.status).toBe(201);
    const ws2Body = (await ws2Res.json()) as { workspace: { id: string } };

    const member = await inviteAndAcceptMember(owner, "member.ops@example.com", "Ops Member");

    // Member switches active workspace independently without mutating Owner's active workspace
    const switchRes = await harness.instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: { "content-type": "application/json", ...member.headers },
      body: JSON.stringify({ workspaceId: ws2Body.workspace.id })
    });
    expect(switchRes.status).toBe(200);
    expect(((await switchRes.json()) as { activeWorkspace: { id: string } }).activeWorkspace.id).toBe(
      ws2Body.workspace.id
    );

    const ownerMe = (await (
      await harness.instance.app.request("/api/auth/me", { headers: owner.headers })
    ).json()) as { activeWorkspace: { id: string } };
    expect(ownerMe.activeWorkspace.id).toBe(owner.defaultWorkspaceId);

    // GET /api/workspaces returns seats summary to Owner, but seats: null to Member
    const ownerWorkspacesBody = (await (
      await harness.instance.app.request("/api/workspaces", { headers: owner.headers })
    ).json()) as { seats: { usedSeats: number } | null };
    expect(ownerWorkspacesBody.seats?.usedSeats).toBe(2);

    const memberWorkspacesBody = (await (
      await harness.instance.app.request("/api/workspaces", { headers: member.headers })
    ).json()) as { seats: unknown; workspaces: unknown[] };
    expect(memberWorkspacesBody.seats).toBeNull();
    expect(memberWorkspacesBody.workspaces.length).toBeGreaterThanOrEqual(2);

    // Owner-only endpoints return 403 OWNER_REQUIRED for Members
    const ownerOnlyCalls: Array<{ method: string; path: string; body?: unknown }> = [
      { method: "GET", path: "/api/billing/summary" },
      { method: "GET", path: "/api/billing/downgrade-preview?targetPlan=pro" },
      { method: "POST", path: "/api/billing/upgrade-intent", body: { targetPlan: "agency" } },
      { method: "POST", path: "/api/billing/checkout", body: { plan: "pro", interval: "monthly" } },
      { method: "POST", path: "/api/billing/topups", body: { packCode: "topup_60" } },
      { method: "POST", path: "/api/billing/seats", body: { addSeats: 1 } },
      { method: "GET", path: "/api/workspaces/seats" },
      { method: "POST", path: "/api/workspaces/seats", body: { email: "extra@example.com" } },
      { method: "POST", path: `/api/workspaces/seats/${member.seatId}/resend` },
      { method: "DELETE", path: `/api/workspaces/seats/${member.seatId}` },
      { method: "DELETE", path: `/api/workspaces/${ws2Body.workspace.id}` },
      { method: "DELETE", path: "/api/account", body: { confirmation: "DELETE" } }
    ];

    for (const call of ownerOnlyCalls) {
      const res = await harness.instance.app.request(call.path, {
        method: call.method,
        headers: {
          ...member.headers,
          ...(call.body ? { "content-type": "application/json" } : {})
        },
        ...(call.body ? { body: JSON.stringify(call.body) } : {})
      });
      expect(res.status, `${call.method} ${call.path} should return 403`).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("OWNER_REQUIRED");
    }

    // Member CAN create/edit/duplicate workspaces, presets, sources, social connections + hideWaitingGame
    const memberCreateWs = await harness.instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", ...member.headers },
      body: JSON.stringify({ name: "Member Created WS", creatorName: "Creator M" })
    });
    expect(memberCreateWs.status).toBe(201);
    const createdWsId = ((await memberCreateWs.json()) as { workspace: { id: string } }).workspace.id;

    expect(
      (
        await harness.instance.app.request(`/api/workspaces/${createdWsId}/connections`, {
          method: "POST",
          headers: { "content-type": "application/json", ...member.headers },
          body: JSON.stringify({ platform: "youtube", handle: "@member_yt" })
        })
      ).status
    ).toBe(201);

    expect(
      harness.email.outbox.filter((m) => m.kind === "social_connection_alert")
    ).toHaveLength(1);

    // Owner cannot remove owner seat -> 400 CANNOT_REMOVE_OWNER_SEAT
    const removeOwnerRes = await harness.instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(`owner_${owner.userId}`)}`,
      { method: "DELETE", headers: owner.headers }
    );
    expect(removeOwnerRes.status).toBe(400);
    expect(((await removeOwnerRes.json()) as { error: { code: string } }).error.code).toBe(
      "CANNOT_REMOVE_OWNER_SEAT"
    );

    // Removing Member seat deletes account_seats + Member Supabase Identity without deleting Owner workspace data
    const removeRes = await harness.instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(member.seatId)}`,
      { method: "DELETE", headers: owner.headers }
    );
    expect(removeRes.status).toBe(200);

    expect(await harness.authAdmin.getUserById(member.authUserId)).toBeNull();
    const authUserRows = await harness.ctx.sql`
      SELECT id FROM auth.users WHERE id = ${member.authUserId}
    `;
    expect(authUserRows).toHaveLength(0);

    // Removed Member JWT immediately fails with 401
    expect(
      (await harness.instance.app.request("/api/auth/me", { headers: member.headers })).status
    ).toBe(401);

    // Workspace created by removed Member remains intact for Owner
    const ownerWsCheck = await harness.instance.app.request(`/api/workspaces/${createdWsId}`, {
      headers: owner.headers
    });
    expect(ownerWsCheck.status).toBe(200);
  });

  it("suspends Seats without deleting auth.users and restores Seats in FIFO order when Agency capacity returns", async () => {
    const owner = await bootstrapPgOwner(harness, "downgrade.owner@example.com");
    await promotePlanInPg(owner.userId, "agency", 2); // 5 total seats: 1 Owner + 4 Member slots

    const inviteOrder = [
      "fifo1.active@example.com",
      "fifo2.invited@example.com",
      "fifo3.active@example.com",
      "fifo4.active@example.com"
    ];

    const seatIds: Record<string, string> = {};
    const memberHeaders: Record<string, { authorization: string }> = {};
    const invitedAuthIds: Record<string, string> = {};

    for (const addr of inviteOrder) {
      harness.clock.advanceMinutes(10);
      const res = await harness.instance.app.request("/api/workspaces/seats", {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ email: addr })
      });
      expect(res.status).toBe(201);
      const seat = ((await res.json()) as { seat: { id: string } }).seat;
      seatIds[addr] = seat.id;
      const authUser = await harness.authAdmin.findUserByEmail(addr);
      invitedAuthIds[addr] = authUser!.id;
    }

    // Activate seats 1, 3, and 4; leave seat 2 in 'invited' (never-accepted) state
    for (const addr of [
      "fifo1.active@example.com",
      "fifo3.active@example.com",
      "fifo4.active@example.com"
    ]) {
      const authUserId = invitedAuthIds[addr]!;
      harness.authAdmin.seedUser({ id: authUserId, email: addr });
      const tok = `tok-${randomUUID()}`;
      harness.jwtVerifier.registerToken(tok, {
        authUserId,
        email: addr,
        emailVerified: true
      });
      const acceptRes = await harness.instance.app.request("/api/auth/accept-invite", {
        method: "POST",
        headers: { authorization: `Bearer ${tok}` }
      });
      expect(acceptRes.status).toBe(200);
      memberHeaders[addr] = { authorization: `Bearer ${tok}` };
    }

    // Downgrade off Agency -> suspend all non-owner seats WITHOUT deleting auth.users Identities
    await runPgTransaction(harness.ctx.sql, async (tx) => {
      await tx`UPDATE accounts SET plan = 'pro', extra_seats = 0 WHERE id = ${owner.userId}`;
      const suspendedCount = await suspendPgNonOwnerSeatsInTx(
        tx,
        owner.userId,
        harness.clock.now().toISOString()
      );
      expect(suspendedCount).toBe(4);
    });

    // auth.users Identities are preserved while Members receive 403 SEAT_SUSPENDED immediately
    for (const addr of inviteOrder) {
      expect(await harness.authAdmin.getUserById(invitedAuthIds[addr]!)).not.toBeNull();
    }
    for (const addr of [
      "fifo1.active@example.com",
      "fifo3.active@example.com",
      "fifo4.active@example.com"
    ]) {
      const meRes = await harness.instance.app.request("/api/auth/me", {
        headers: memberHeaders[addr]!
      });
      expect(meRes.status).toBe(403);
      expect(((await meRes.json()) as { error: { code: string } }).error.code).toBe(
        "SEAT_SUSPENDED"
      );
    }

    // Never-accepted suspended seat (fifo2) still has unconfirmed Supabase Identity and gets 403 SEAT_SUSPENDED if attempting accept-invite
    const fifo2Token = `tok-fifo2-${randomUUID()}`;
    harness.jwtVerifier.registerToken(fifo2Token, {
      authUserId: invitedAuthIds["fifo2.invited@example.com"]!,
      email: "fifo2.invited@example.com",
      emailVerified: true
    });
    const suspendedAcceptRes = await harness.instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { authorization: `Bearer ${fifo2Token}` }
    });
    expect(suspendedAcceptRes.status).toBe(403);
    expect(((await suspendedAcceptRes.json()) as { error: { code: string } }).error.code).toBe(
      "SEAT_SUSPENDED"
    );

    // Return to Agency (3 total seats = 1 Owner + 2 Member slots): restores fifo1 ('active') & fifo2 ('invited' + reinvite)
    await promotePlanInPg(owner.userId, "agency", 0);
    const reinvitesAfterAgency = await restorePgSuspendedSeatsFifo({
      sql: harness.ctx.sql,
      authAdmin: harness.authAdmin,
      appUrl: "http://localhost:5173",
      accountId: owner.userId
    });
    expect(reinvitesAfterAgency).toHaveLength(1);
    expect(reinvitesAfterAgency[0]).toMatchObject({
      email: "fifo2.invited@example.com",
      redirectTo: "http://localhost:5173/accept-invite"
    });

    const summaryAfterReturn = (await (
      await harness.instance.app.request("/api/workspaces/seats", { headers: owner.headers })
    ).json()) as {
      usedSeats: number;
      totalSeats: number;
      seats: Array<{ email: string; status: string }>;
    };
    expect(summaryAfterReturn.usedSeats).toBe(3);
    expect(summaryAfterReturn.totalSeats).toBe(3);
    expect(
      Object.fromEntries(summaryAfterReturn.seats.map((s) => [s.email, s.status]))
    ).toEqual({
      "downgrade.owner@example.com": "active",
      "fifo1.active@example.com": "active",
      "fifo2.invited@example.com": "invited",
      "fifo3.active@example.com": "suspended",
      "fifo4.active@example.com": "suspended"
    });

    // fifo1 works again; fifo3 still suspended
    expect(
      (
        await harness.instance.app.request("/api/auth/me", {
          headers: memberHeaders["fifo1.active@example.com"]!
        })
      ).status
    ).toBe(200);
    expect(
      (
        await harness.instance.app.request("/api/auth/me", {
          headers: memberHeaders["fifo3.active@example.com"]!
        })
      ).status
    ).toBe(403);

    // Add 1 extra seat capacity -> fifo3 restored FIFO, fifo4 stays suspended
    await promotePlanInPg(owner.userId, "agency", 1);
    const reinvitesAfterExtra = await restorePgSuspendedSeatsFifo({
      sql: harness.ctx.sql,
      authAdmin: harness.authAdmin,
      appUrl: "http://localhost:5173",
      accountId: owner.userId
    });
    expect(reinvitesAfterExtra).toHaveLength(0);

    const summaryAfterExtra = (await (
      await harness.instance.app.request("/api/workspaces/seats", { headers: owner.headers })
    ).json()) as {
      seats: Array<{ email: string; status: string }>;
    };
    expect(
      Object.fromEntries(summaryAfterExtra.seats.map((s) => [s.email, s.status]))
    ).toEqual({
      "downgrade.owner@example.com": "active",
      "fifo1.active@example.com": "active",
      "fifo2.invited@example.com": "invited",
      "fifo3.active@example.com": "active",
      "fifo4.active@example.com": "suspended"
    });
    expect(
      (
        await harness.instance.app.request("/api/auth/me", {
          headers: memberHeaders["fifo3.active@example.com"]!
        })
      ).status
    ).toBe(200);
  });

  it("executes Owner-only self-serve Account deletion, cascading all Postgres tables and deleting all Supabase Identities", async () => {
    const owner = await bootstrapPgOwner(harness, "delete.owner@example.com");
    await promotePlanInPg(owner.userId, "agency");

    const activeMember = await inviteAndAcceptMember(
      owner,
      "delete.active@example.com",
      "Delete Active"
    );

    const pendingRes = await harness.instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ email: "delete.pending@example.com", name: "Delete Pending" })
    });
    expect(pendingRes.status).toBe(201);
    const pendingAuth = await harness.authAdmin.findUserByEmail("delete.pending@example.com");
    expect(pendingAuth).not.toBeNull();

    // Create source + project inside default workspace so child tables are populated
    expect(
      (
        await harness.instance.app.request("/api/sources/youtube", {
          method: "POST",
          headers: { "content-type": "application/json", ...owner.headers },
          body: JSON.stringify({
            workspaceId: owner.defaultWorkspaceId,
            url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
          })
        })
      ).status
    ).toBe(201);

    // Bad confirmation rejected
    const badConfirm = await harness.instance.app.request("/api/account", {
      method: "DELETE",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ confirmation: "nope" })
    });
    expect(badConfirm.status).toBe(400);

    // Owner deletes Account cleanly
    const deleteRes = await harness.instance.app.request("/api/account", {
      method: "DELETE",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ confirmation: "DELETE" })
    });
    expect(deleteRes.status).toBe(200);
    const deleteBody = (await deleteRes.json()) as {
      ok: boolean;
      deleted: boolean;
      accountId: string;
      deletedAuthUsersCount: number;
    };
    expect(deleteBody).toEqual({
      ok: true,
      deleted: true,
      accountId: owner.userId,
      deletedAuthUsersCount: 3
    });

    // All Postgres tables scoped to the Account are purged via ON DELETE CASCADE
    const [counts] = await harness.ctx.sql<
      Array<{
        accounts: number;
        workspaces: number;
        seats: number;
        guards: number;
        sources: number;
        projects: number;
        events: number;
      }>
    >`
      SELECT
        (SELECT COUNT(*)::int FROM accounts WHERE id = ${owner.userId}) AS accounts,
        (SELECT COUNT(*)::int FROM workspaces WHERE account_id = ${owner.userId}) AS workspaces,
        (SELECT COUNT(*)::int FROM account_seats WHERE account_id = ${owner.userId}) AS seats,
        (SELECT COUNT(*)::int FROM trial_guards WHERE account_id = ${owner.userId}) AS guards,
        (SELECT COUNT(*)::int FROM sources WHERE workspace_id = ${owner.defaultWorkspaceId}) AS sources,
        (SELECT COUNT(*)::int FROM projects WHERE workspace_id = ${owner.defaultWorkspaceId}) AS projects,
        (SELECT COUNT(*)::int FROM analytics_events WHERE account_id = ${owner.userId}) AS events
    `;
    expect(counts).toEqual({
      accounts: 0,
      workspaces: 0,
      seats: 0,
      guards: 0,
      sources: 0,
      projects: 0,
      events: 0
    });

    // All associated Supabase Identities (Owner + Active Member + Invited Member) deleted
    expect(await harness.authAdmin.getUserById(owner.authUserId)).toBeNull();
    expect(await harness.authAdmin.getUserById(activeMember.authUserId)).toBeNull();
    expect(await harness.authAdmin.getUserById(pendingAuth!.id)).toBeNull();

    const remainingAuthUsers = await harness.ctx.sql`
      SELECT id FROM auth.users
      WHERE id = ANY(${[owner.authUserId, activeMember.authUserId, pendingAuth!.id]}::uuid[])
    `;
    expect(remainingAuthUsers).toHaveLength(0);

    // Owner and Member tokens no longer resolve
    expect(
      (await harness.instance.app.request("/api/auth/me", { headers: owner.headers })).status
    ).toBe(401);
    expect(
      (await harness.instance.app.request("/api/auth/me", { headers: activeMember.headers })).status
    ).toBe(401);
  });
});
