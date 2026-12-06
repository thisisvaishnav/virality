import { createHash } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import { MutableClock, StubEmailAdapter } from "../../src/server/adapters/stubs.js";

async function registerAndVerifyOwner(
  instance: AppInstance,
  emailAdapter: StubEmailAdapter,
  emailAddress: string,
  plan?: "pro" | "agency"
): Promise<{ cookie: string; userId: string; defaultWorkspaceId: string }> {
  const signupRes = await instance.app.request("/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: emailAddress,
      password: "owner-password-123"
    })
  });
  expect(signupRes.status).toBe(201);

  const sent = [...emailAdapter.outbox]
    .reverse()
    .find(
      (item) => item.kind === "verification" && item.to === emailAddress.toLowerCase()
    );
  if (!sent || sent.kind !== "verification") {
    throw new Error(`Expected verification email for ${emailAddress}`);
  }

  const verifyRes = await instance.app.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: sent.token })
  });
  expect(verifyRes.status).toBe(200);
  const cookie = verifyRes.headers.get("set-cookie")!.split(";")[0]!;
  const body = (await verifyRes.json()) as {
    user: { id: string };
    activeWorkspace: { id: string };
  };

  if (plan) {
    const checkoutRes = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ plan, interval: "monthly" })
    });
    expect(checkoutRes.status).toBe(200);
  }

  return {
    cookie,
    userId: body.user.id,
    defaultWorkspaceId: body.activeWorkspace.id
  };
}

describe("Multi-user Agency seat authentication", () => {
  let instance: AppInstance;
  let clock: MutableClock;
  let email: StubEmailAdapter;

  beforeEach(() => {
    clock = new MutableClock("2026-07-01T10:00:00.000Z");
    email = new StubEmailAdapter(clock);
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      enableDevOutbox: true,
      queueOptions: {
        autoStart: true,
        stageDelayMs: 0
      }
    });
  });

  afterEach(() => {
    instance.close();
  });

  it("hashes invite tokens in DB, validates expiry/email/single-use on accept, and resolves Member actor", async () => {
    const owner = await registerAndVerifyOwner(
      instance,
      email,
      "agency.owner@example.com",
      "agency"
    );

    // Owner session carries owner actor
    const ownerMeRes = await instance.app.request("/api/auth/me", {
      headers: { cookie: owner.cookie }
    });
    expect(ownerMeRes.status).toBe(200);
    const ownerMe = (await ownerMeRes.json()) as {
      actor: {
        type: string;
        userId: string;
        seatId: string | null;
        email: string;
        name: string;
        isOwner: boolean;
      };
    };
    expect(ownerMe.actor).toEqual({
      type: "owner",
      userId: owner.userId,
      seatId: null,
      email: "agency.owner@example.com",
      name: "Account Owner",
      isOwner: true
    });

    // Invite a team member
    const inviteRes = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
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

    // Email outbox received team_invite
    const inviteEmail = [...email.outbox]
      .reverse()
      .find((m) => m.kind === "team_invite" && m.to === "member.one@example.com");
    expect(inviteEmail).toBeDefined();
    if (!inviteEmail || inviteEmail.kind !== "team_invite") {
      throw new Error("Expected team_invite email");
    }
    expect(inviteEmail.inviteUrl).toBe(`/accept-invite?token=${inviteEmail.token}`);

    // DB stores SHA-256 hash only, never plaintext token
    const seatDbRow = instance.services.db
      .prepare(`SELECT invite_token_hash, password_hash, status FROM team_seats WHERE id = ?`)
      .get(inviteBody.seat.id) as {
      invite_token_hash: string;
      password_hash: string | null;
      status: string;
    };
    expect(seatDbRow.invite_token_hash).not.toBe(inviteEmail.token);
    expect(seatDbRow.invite_token_hash).toBe(
      createHash("sha256").update(inviteEmail.token).digest("hex")
    );
    expect(seatDbRow.password_hash).toBeNull();
    expect(seatDbRow.status).toBe("invited");

    // Inspect invite works and returns InvitePreviewDto without secret token
    const inspectRes = await instance.app.request(
      `/api/auth/invites/inspect?token=${encodeURIComponent(inviteEmail.token)}`
    );
    expect(inspectRes.status).toBe(200);
    const inspectBody = (await inspectRes.json()) as {
      email: string;
      name: string;
      expiresAt: string;
    };
    expect(inspectBody).toEqual({
      email: "member.one@example.com",
      name: "Member One",
      expiresAt: inviteEmail.expiresAt
    });

    // Wrong email on accept-invite is rejected
    const wrongEmailRes = await instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: inviteEmail.token,
        email: "attacker@example.com",
        password: "member-password-123"
      })
    });
    expect(wrongEmailRes.status).toBe(400);

    // Short password rejected
    const shortPassRes = await instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: inviteEmail.token,
        email: "member.one@example.com",
        password: "short"
      })
    });
    expect(shortPassRes.status).toBe(400);

    // Valid accept-invite activates seat, sets cookie, and returns seat actor
    const acceptRes = await instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: inviteEmail.token,
        email: "MEMBER.ONE@example.com",
        password: "member-password-123"
      })
    });
    expect(acceptRes.status).toBe(200);
    const memberCookie = acceptRes.headers.get("set-cookie")?.split(";")[0];
    expect(memberCookie).toContain("virality_session=");
    const acceptBody = (await acceptRes.json()) as {
      user: { id: string; email: string };
      actor: {
        type: string;
        userId: string;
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
      seatId: inviteBody.seat.id,
      email: "member.one@example.com",
      name: "Member One",
      isOwner: false
    });

    // Token is single-use: inspect and replay fail after acceptance
    const inspectAfterRes = await instance.app.request(
      `/api/auth/invites/inspect?token=${encodeURIComponent(inviteEmail.token)}`
    );
    expect(inspectAfterRes.status).toBe(400);

    const replayAcceptRes = await instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: inviteEmail.token,
        email: "member.one@example.com",
        password: "member-password-123"
      })
    });
    expect(replayAcceptRes.status).toBeGreaterThanOrEqual(400);
  });

  it("enforces neutral 409 conflicts, signup collision with seats, invite expiry, and resend rotation", async () => {
    const ownerA = await registerAndVerifyOwner(
      instance,
      email,
      "owner.a@example.com",
      "agency"
    );
    const ownerB = await registerAndVerifyOwner(
      instance,
      email,
      "owner.b@example.com",
      "agency"
    );

    // Owner A invites seat1
    const seat1Res = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerA.cookie },
      body: JSON.stringify({ email: "seat1@example.com", name: "Seat One" })
    });
    expect(seat1Res.status).toBe(201);
    const seat1Body = (await seat1Res.json()) as { seat: { id: string } };
    const firstInviteEmail = [...email.outbox]
      .reverse()
      .find((m) => m.kind === "team_invite" && m.to === "seat1@example.com");
    if (!firstInviteEmail || firstInviteEmail.kind !== "team_invite") {
      throw new Error("Expected first team_invite email");
    }

    // All 4 collision cases return the exact same neutral 409 error code & message
    const collisionPayloads = [
      "owner.a@example.com", // owner's own email
      "seat1@example.com", // existing seat on same account
      "owner.b@example.com", // existing user on another account
    ];
    for (const collisionEmail of collisionPayloads) {
      const res = await instance.app.request("/api/workspaces/seats", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerA.cookie },
        body: JSON.stringify({ email: collisionEmail })
      });
      expect(res.status).toBe(409);
      const err = (await res.json()) as { error: { code: string; message: string } };
      expect(err.error).toEqual({
        code: "EMAIL_OR_SEAT_UNAVAILABLE",
        message: "Unable to send an invite to this email address."
      });
    }

    // Cross-account seat collision (Owner B tries to invite seat1@example.com)
    const crossSeatRes = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerB.cookie },
      body: JSON.stringify({ email: "seat1@example.com" })
    });
    expect(crossSeatRes.status).toBe(409);
    expect((await crossSeatRes.json()) as { error: { code: string; message: string } }).toEqual({
      error: {
        code: "EMAIL_OR_SEAT_UNAVAILABLE",
        message: "Unable to send an invite to this email address."
      }
    });

    // Signup with an email that already exists in team_seats fails with 409 EMAIL_EXISTS
    const dupSignupRes = await instance.app.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "seat1@example.com",
        password: "some-password-123"
      })
    });
    expect(dupSignupRes.status).toBe(409);
    const dupSignupBody = (await dupSignupRes.json()) as { error: { code: string } };
    expect(dupSignupBody.error.code).toBe("EMAIL_EXISTS");

    // Advance past 72h invite expiry
    clock.advanceHours(73);
    const expiredInspect = await instance.app.request(
      `/api/auth/invites/inspect?token=${encodeURIComponent(firstInviteEmail.token)}`
    );
    expect(expiredInspect.status).toBe(400);
    expect(((await expiredInspect.json()) as { error: { code: string } }).error.code).toBe(
      "TOKEN_EXPIRED"
    );

    const expiredAccept = await instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: firstInviteEmail.token,
        email: "seat1@example.com",
        password: "member-password-123"
      })
    });
    expect(expiredAccept.status).toBe(400);
    expect(((await expiredAccept.json()) as { error: { code: string } }).error.code).toBe(
      "TOKEN_EXPIRED"
    );

    // Resend invite rotates token and invalidates old token
    const resendRes = await instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(seat1Body.seat.id)}/resend`,
      { method: "POST", headers: { cookie: ownerA.cookie } }
    );
    expect(resendRes.status).toBe(200);

    const resentEmail = [...email.outbox]
      .reverse()
      .find((m) => m.kind === "team_invite" && m.to === "seat1@example.com");
    if (!resentEmail || resentEmail.kind !== "team_invite") {
      throw new Error("Expected resent team_invite email");
    }
    expect(resentEmail.token).not.toBe(firstInviteEmail.token);

    const oldTokenInspect = await instance.app.request(
      `/api/auth/invites/inspect?token=${encodeURIComponent(firstInviteEmail.token)}`
    );
    expect(oldTokenInspect.status).toBe(400);

    const newTokenAccept = await instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: resentEmail.token,
        email: "seat1@example.com",
        password: "member-password-123"
      })
    });
    expect(newTokenAccept.status).toBe(200);
  });

  it("supports Member login, isolated activeWorkspace switching, Owner-only guards, social alerts, and seat removal", async () => {
    const owner = await registerAndVerifyOwner(
      instance,
      email,
      "team.owner@example.com",
      "agency"
    );

    // Create a second workspace for independent activeWorkspace verification
    const ws2Res = await instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ name: "Client Two", creatorName: "Client Two" })
    });
    expect(ws2Res.status).toBe(201);
    const ws2Body = (await ws2Res.json()) as { workspace: { id: string } };

    // Invite member
    const inviteRes = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ email: "member.ops@example.com", name: "Ops Member" })
    });
    expect(inviteRes.status).toBe(201);
    const { seat } = (await inviteRes.json()) as { seat: { id: string } };

    // Invited (passwordless) seat cannot log in
    const unacceptedLogin = await instance.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "member.ops@example.com",
        password: "any-password-123"
      })
    });
    expect(unacceptedLogin.status).toBe(401);

    const inviteEmail = [...email.outbox]
      .reverse()
      .find((m) => m.kind === "team_invite" && m.to === "member.ops@example.com");
    if (!inviteEmail || inviteEmail.kind !== "team_invite") {
      throw new Error("Expected team_invite email");
    }

    const acceptRes = await instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: inviteEmail.token,
        email: "member.ops@example.com",
        password: "ops-password-123"
      })
    });
    expect(acceptRes.status).toBe(200);

    // Member logs in with own credentials -> sessions.seat_id set
    const memberLoginRes = await instance.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "member.ops@example.com",
        password: "ops-password-123"
      })
    });
    expect(memberLoginRes.status).toBe(200);
    const memberCookie = memberLoginRes.headers.get("set-cookie")!.split(";")[0]!;
    const memberLoginBody = (await memberLoginRes.json()) as {
      actor: { type: string; seatId: string; isOwner: boolean };
    };
    expect(memberLoginBody.actor).toMatchObject({
      type: "member",
      seatId: seat.id,
      isOwner: false
    });

    const sessionDbRow = instance.services.db
      .prepare(`SELECT seat_id FROM sessions WHERE user_id = ? AND seat_id = ?`)
      .get(owner.userId, seat.id) as { seat_id: string } | undefined;
    expect(sessionDbRow?.seat_id).toBe(seat.id);

    // Member switches active workspace independently without mutating Owner's active workspace
    const switchRes = await instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({ workspaceId: ws2Body.workspace.id })
    });
    expect(switchRes.status).toBe(200);
    const switchedMember = (await switchRes.json()) as {
      activeWorkspace: { id: string };
      actor: { isOwner: boolean; seatId: string };
    };
    expect(switchedMember.activeWorkspace.id).toBe(ws2Body.workspace.id);
    expect(switchedMember.actor.isOwner).toBe(false);

    const ownerMe = (await (
      await instance.app.request("/api/auth/me", { headers: { cookie: owner.cookie } })
    ).json()) as { activeWorkspace: { id: string } };
    expect(ownerMe.activeWorkspace.id).toBe(owner.defaultWorkspaceId);

    // GET /api/workspaces returns seats summary to Owner, but seats: null to Member
    const ownerWorkspacesRes = await instance.app.request("/api/workspaces", {
      headers: { cookie: owner.cookie }
    });
    expect(ownerWorkspacesRes.status).toBe(200);
    const ownerWorkspacesBody = (await ownerWorkspacesRes.json()) as {
      seats: { usedSeats: number; seats: Array<{ email: string }> } | null;
    };
    expect(ownerWorkspacesBody.seats).not.toBeNull();
    expect(ownerWorkspacesBody.seats?.usedSeats).toBe(2);

    const memberWorkspacesRes = await instance.app.request("/api/workspaces", {
      headers: { cookie: memberCookie }
    });
    expect(memberWorkspacesRes.status).toBe(200);
    const memberWorkspacesBody = (await memberWorkspacesRes.json()) as {
      seats: unknown;
      workspaces: Array<{ id: string }>;
    };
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
      { method: "POST", path: `/api/workspaces/seats/${seat.id}/resend` },
      { method: "DELETE", path: `/api/workspaces/seats/${seat.id}` },
      { method: "DELETE", path: `/api/workspaces/${ws2Body.workspace.id}` }
    ];

    for (const call of ownerOnlyCalls) {
      const res = await instance.app.request(call.path, {
        method: call.method,
        headers: {
          cookie: memberCookie,
          ...(call.body ? { "content-type": "application/json" } : {})
        },
        ...(call.body ? { body: JSON.stringify(call.body) } : {})
      });
      expect(res.status, `${call.method} ${call.path} should be 403`).toBe(403);
      const err = (await res.json()) as { error: { code: string } };
      expect(err.error.code).toBe("OWNER_REQUIRED");
    }

    // Member CAN create/edit/duplicate workspaces, presets, analyze, render, publish
    const memberCreateWs = await instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({ name: "Member Created WS", creatorName: "Creator M" })
    });
    expect(memberCreateWs.status).toBe(201);
    const createdWsId = ((await memberCreateWs.json()) as { workspace: { id: string } }).workspace.id;

    const memberPatchWs = await instance.app.request(`/api/workspaces/${createdWsId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({ captionStyle: "clean_minimal" })
    });
    expect(memberPatchWs.status).toBe(200);

    const memberDupWs = await instance.app.request(`/api/workspaces/${createdWsId}/duplicate`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({ name: "Member Dup WS" })
    });
    expect(memberDupWs.status).toBe(201);

    const memberPreset = await instance.app.request(`/api/workspaces/${createdWsId}/presets`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({ name: "Member Preset" })
    });
    expect(memberPreset.status).toBe(201);

    const ingestRes = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({
        workspaceId: createdWsId,
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
      })
    });
    expect(ingestRes.status).toBe(201);
    const ingested = (await ingestRes.json()) as { project: { id: string } };

    const analyzeRes = await instance.app.request(
      `/api/projects/${encodeURIComponent(ingested.project.id)}/analyze`,
      { method: "POST", headers: { cookie: memberCookie } }
    );
    expect(analyzeRes.status).toBe(201);

    const renderRes = await instance.app.request(
      `/api/projects/${encodeURIComponent(ingested.project.id)}/render`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: memberCookie },
        body: JSON.stringify({ topN: 1 })
      }
    );
    expect(renderRes.status).toBe(202);
    const rendered = (await renderRes.json()) as { clips: Array<{ id: string }> };
    expect(rendered.clips.length).toBeGreaterThan(0);

    // Member connecting & disconnecting social destination emits seat audit + Owner alert email
    const connectRes = await instance.app.request(`/api/workspaces/${createdWsId}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({ platform: "youtube", handle: "@member_yt" })
    });
    expect(connectRes.status).toBe(201);

    const disconnectRes = await instance.app.request(
      `/api/workspaces/${createdWsId}/connections/youtube`,
      { method: "DELETE", headers: { cookie: memberCookie } }
    );
    expect(disconnectRes.status).toBe(200);

    const alertEmails = email.outbox.filter((m) => m.kind === "social_connection_alert");
    expect(alertEmails).toHaveLength(2);
    expect(alertEmails[0]).toMatchObject({
      kind: "social_connection_alert",
      to: "team.owner@example.com",
      workspaceId: createdWsId,
      platform: "youtube",
      action: "connected",
      actorEmail: "member.ops@example.com",
      actorSeatId: seat.id
    });
    expect(alertEmails[1]).toMatchObject({
      kind: "social_connection_alert",
      to: "team.owner@example.com",
      workspaceId: createdWsId,
      platform: "youtube",
      action: "disconnected",
      actorEmail: "member.ops@example.com",
      actorSeatId: seat.id
    });

    const auditRes = await instance.app.request(
      "/api/analytics/events?eventName=social_connection_updated",
      { headers: { cookie: owner.cookie } }
    );
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as {
      events: Array<{
        eventName: string;
        workspaceId: string | null;
        properties: Record<string, unknown>;
      }>;
    };
    expect(auditBody.events.map((e) => e.properties)).toEqual([
      {
        actorSeatId: seat.id,
        actorEmail: "member.ops@example.com",
        workspaceId: createdWsId,
        platform: "youtube",
        action: "connected"
      },
      {
        actorSeatId: seat.id,
        actorEmail: "member.ops@example.com",
        workspaceId: createdWsId,
        platform: "youtube",
        action: "disconnected"
      }
    ]);

    // Owner connecting social destination does NOT emit a member alert email or audit event
    const ownerConnectRes = await instance.app.request(`/api/workspaces/${createdWsId}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ platform: "instagram", handle: "@owner_ig" })
    });
    expect(ownerConnectRes.status).toBe(201);
    expect(email.outbox.filter((m) => m.kind === "social_connection_alert")).toHaveLength(2);
    const auditAfterOwnerRes = await instance.app.request(
      "/api/analytics/events?eventName=social_connection_updated",
      { headers: { cookie: owner.cookie } }
    );
    expect(auditAfterOwnerRes.status).toBe(200);
    expect(
      ((await auditAfterOwnerRes.json()) as { events: unknown[] }).events
    ).toHaveLength(2);

    // Owner cannot remove owner seat
    const removeOwnerRes = await instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(`owner_${owner.userId}`)}`,
      { method: "DELETE", headers: { cookie: owner.cookie } }
    );
    expect(removeOwnerRes.status).toBe(400);

    // Removing member seat revokes active sessions immediately without deleting Account data
    const removeRes = await instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(seat.id)}`,
      { method: "DELETE", headers: { cookie: owner.cookie } }
    );
    expect(removeRes.status).toBe(200);

    const memberMeAfterRemoval = await instance.app.request("/api/auth/me", {
      headers: { cookie: memberCookie }
    });
    expect(memberMeAfterRemoval.status).toBe(401);

    const memberLoginAfterRemoval = await instance.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "member.ops@example.com",
        password: "ops-password-123"
      })
    });
    expect(memberLoginAfterRemoval.status).toBe(401);

    // Workspaces & clips created by the removed Member remain intact for Owner
    const ownerWsCheck = await instance.app.request(`/api/workspaces/${createdWsId}`, {
      headers: { cookie: owner.cookie }
    });
    expect(ownerWsCheck.status).toBe(200);
    const ownerWsOverview = (await ownerWsCheck.json()) as {
      counts: { sources: number; projects: number; clips: number };
    };
    expect(ownerWsOverview.counts.sources).toBe(1);
    expect(ownerWsOverview.counts.projects).toBe(1);
    expect(ownerWsOverview.counts.clips).toBeGreaterThan(0);
  });

  it("previews downgrade impact, suspends seats & revokes sessions off Agency, and restores FIFO on Agency return and extra-seat purchase", async () => {
    const owner = await registerAndVerifyOwner(
      instance,
      email,
      "downgrade.owner@example.com",
      "agency"
    );

    // Purchase 2 extra seats -> 5 total seats (1 Owner + 4 Member slots)
    const addExtraRes = await instance.app.request("/api/billing/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ addSeats: 2 })
    });
    expect(addExtraRes.status).toBe(200);

    // Invite 4 teammates in distinct chronological order
    const inviteEmails = [
      "fifo1.active@example.com",
      "fifo2.invited@example.com",
      "fifo3.active@example.com",
      "fifo4.active@example.com"
    ];
    const seatIds: string[] = [];
    for (const addr of inviteEmails) {
      clock.advanceMinutes(10);
      const res = await instance.app.request("/api/workspaces/seats", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({ email: addr })
      });
      expect(res.status).toBe(201);
      seatIds.push(((await res.json()) as { seat: { id: string } }).seat.id);
    }

    // Activate seats 1, 3, and 4; leave seat 2 in 'invited' (passwordless) state
    const memberCookies: Record<string, string> = {};
    for (const addr of ["fifo1.active@example.com", "fifo3.active@example.com", "fifo4.active@example.com"]) {
      const msg = [...email.outbox].reverse().find((m) => m.kind === "team_invite" && m.to === addr);
      if (!msg || msg.kind !== "team_invite") {
        throw new Error(`Missing invite for ${addr}`);
      }
      const acceptRes = await instance.app.request("/api/auth/accept-invite", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: msg.token, email: addr, password: "fifo-password-123" })
      });
      expect(acceptRes.status).toBe(200);
      memberCookies[addr] = acceptRes.headers.get("set-cookie")!.split(";")[0]!;
    }

    // Downgrade preview accurately counts 4 teammates and 2 extra seats
    const previewRes = await instance.app.request(
      "/api/billing/downgrade-preview?targetPlan=pro",
      { headers: { cookie: owner.cookie } }
    );
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      currentPlan: string;
      targetPlan: string;
      seatsToSuspendCount: number;
      extraSeatsToReset: number;
      message: string;
    };
    expect(preview.currentPlan).toBe("agency");
    expect(preview.targetPlan).toBe("pro");
    expect(preview.seatsToSuspendCount).toBe(4);
    expect(preview.extraSeatsToReset).toBe(2);
    expect(preview.message).toContain("4 teammates will lose access");

    // Downgrade Agency -> Pro
    const downgradeRes = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    expect(downgradeRes.status).toBe(200);

    // Active member sessions immediately rejected
    for (const addr of ["fifo1.active@example.com", "fifo3.active@example.com", "fifo4.active@example.com"]) {
      const meRes = await instance.app.request("/api/auth/me", {
        headers: { cookie: memberCookies[addr]! }
      });
      expect(meRes.status).toBe(401);
    }

    // Suspended member login with right password -> 403 SEAT_SUSPENDED; wrong password -> 401
    const suspendedRightPass = await instance.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "fifo1.active@example.com", password: "fifo-password-123" })
    });
    expect(suspendedRightPass.status).toBe(403);
    expect(((await suspendedRightPass.json()) as { error: { code: string } }).error.code).toBe(
      "SEAT_SUSPENDED"
    );

    const suspendedWrongPass = await instance.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "fifo1.active@example.com", password: "wrong-password" })
    });
    expect(suspendedWrongPass.status).toBe(401);

    // Seat summary shows 4 suspended seats and usedSeats = 1 (Owner only)
    const proSeatsRes = await instance.app.request("/api/workspaces/seats", {
      headers: { cookie: owner.cookie }
    });
    expect(proSeatsRes.status).toBe(200);
    const proSeatsBody = (await proSeatsRes.json()) as {
      usedSeats: number;
      totalSeats: number;
      extraSeats: number;
      seats: Array<{ email: string; status: string }>;
    };
    expect(proSeatsBody.usedSeats).toBe(1);
    expect(proSeatsBody.totalSeats).toBe(1);
    expect(proSeatsBody.extraSeats).toBe(0);
    expect(proSeatsBody.seats.filter((s) => s.status === "suspended")).toHaveLength(4);

    // Return to Agency -> 3 included seats (Owner + 2 member slots) restored FIFO (fifo1 active, fifo2 invited with fresh token)
    const outboxCountBeforeReturn = email.outbox.length;
    const returnRes = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ plan: "agency", interval: "monthly" })
    });
    expect(returnRes.status).toBe(200);

    const agencyReturnSeats = (await (
      await instance.app.request("/api/workspaces/seats", { headers: { cookie: owner.cookie } })
    ).json()) as {
      usedSeats: number;
      totalSeats: number;
      seats: Array<{ email: string; status: string }>;
    };
    expect(agencyReturnSeats.usedSeats).toBe(3);
    expect(agencyReturnSeats.totalSeats).toBe(3);
    expect(
      Object.fromEntries(agencyReturnSeats.seats.map((s) => [s.email, s.status]))
    ).toEqual({
      "downgrade.owner@example.com": "active",
      "fifo1.active@example.com": "active",
      "fifo2.invited@example.com": "invited",
      "fifo3.active@example.com": "suspended",
      "fifo4.active@example.com": "suspended"
    });

    // Fresh invite email sent for restored passwordless seat fifo2
    const reinviteForFifo2 = email.outbox
      .slice(outboxCountBeforeReturn)
      .find((m) => m.kind === "team_invite" && m.to === "fifo2.invited@example.com");
    expect(reinviteForFifo2).toBeDefined();

    // fifo1 can log in again; fifo3 still suspended
    const fifo1Relogin = await instance.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "fifo1.active@example.com", password: "fifo-password-123" })
    });
    expect(fifo1Relogin.status).toBe(200);

    const fifo3Blocked = await instance.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "fifo3.active@example.com", password: "fifo-password-123" })
    });
    expect(fifo3Blocked.status).toBe(403);

    // Purchase 1 extra seat -> fifo3 restored FIFO, fifo4 stays suspended
    const buyOneRes = await instance.app.request("/api/billing/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ addSeats: 1 })
    });
    expect(buyOneRes.status).toBe(200);

    const afterExtraSeats = (await (
      await instance.app.request("/api/workspaces/seats", { headers: { cookie: owner.cookie } })
    ).json()) as {
      usedSeats: number;
      totalSeats: number;
      seats: Array<{ email: string; status: string }>;
    };
    expect(afterExtraSeats.usedSeats).toBe(4);
    expect(afterExtraSeats.totalSeats).toBe(4);
    expect(
      Object.fromEntries(afterExtraSeats.seats.map((s) => [s.email, s.status]))
    ).toEqual({
      "downgrade.owner@example.com": "active",
      "fifo1.active@example.com": "active",
      "fifo2.invited@example.com": "invited",
      "fifo3.active@example.com": "active",
      "fifo4.active@example.com": "suspended"
    });

    const fifo3Relogin = await instance.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "fifo3.active@example.com", password: "fifo-password-123" })
    });
    expect(fifo3Relogin.status).toBe(200);

    const fifo4StillBlocked = await instance.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "fifo4.active@example.com", password: "fifo-password-123" })
    });
    expect(fifo4StillBlocked.status).toBe(403);
  });

  it("isolates hideWaitingGame preference per acting user or member seat", async () => {
    const owner = await registerAndVerifyOwner(
      instance,
      email,
      "prefs.owner@example.com",
      "agency"
    );

    const inviteMember = async (addr: string, name: string): Promise<string> => {
      const inviteRes = await instance.app.request("/api/workspaces/seats", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({ email: addr, name })
      });
      expect(inviteRes.status).toBe(201);
      const msg = [...email.outbox].reverse().find((m) => m.kind === "team_invite" && m.to === addr);
      if (!msg || msg.kind !== "team_invite") {
        throw new Error(`Missing invite for ${addr}`);
      }
      const acceptRes = await instance.app.request("/api/auth/accept-invite", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: msg.token, email: addr, password: "member-password-123" })
      });
      expect(acceptRes.status).toBe(200);
      return acceptRes.headers.get("set-cookie")!.split(";")[0]!;
    };

    const member1Cookie = await inviteMember("prefs.m1@example.com", "Member 1");
    const member2Cookie = await inviteMember("prefs.m2@example.com", "Member 2");

    const getHidePref = async (cookie: string): Promise<boolean> => {
      const res = await instance.app.request("/api/auth/me", { headers: { cookie } });
      expect(res.status).toBe(200);
      return ((await res.json()) as { user: { hideWaitingGame: boolean } }).user.hideWaitingGame;
    };

    expect(await getHidePref(owner.cookie)).toBe(false);
    expect(await getHidePref(member1Cookie)).toBe(false);
    expect(await getHidePref(member2Cookie)).toBe(false);

    // Member 1 hides waiting game -> only Member 1 changes
    const m1Patch = await instance.app.request("/api/auth/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: member1Cookie },
      body: JSON.stringify({ hideWaitingGame: true })
    });
    expect(m1Patch.status).toBe(200);
    expect(((await m1Patch.json()) as { user: { hideWaitingGame: boolean } }).user.hideWaitingGame).toBe(
      true
    );

    expect(await getHidePref(member1Cookie)).toBe(true);
    expect(await getHidePref(owner.cookie)).toBe(false);
    expect(await getHidePref(member2Cookie)).toBe(false);

    // Member 2 hides via waiting-game endpoint -> Owner remains false
    const m2HideJobRoute = await instance.app.request("/api/jobs/waiting-game/hide", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: member2Cookie },
      body: JSON.stringify({ hide: true })
    });
    expect(m2HideJobRoute.status).toBe(200);
    expect(await getHidePref(member2Cookie)).toBe(true);
    expect(await getHidePref(owner.cookie)).toBe(false);

    // Owner toggles true, Member 1 toggles false -> independent states preserved
    await instance.app.request("/api/auth/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ hideWaitingGame: true })
    });
    await instance.app.request("/api/auth/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: member1Cookie },
      body: JSON.stringify({ hideWaitingGame: false })
    });

    expect(await getHidePref(owner.cookie)).toBe(true);
    expect(await getHidePref(member1Cookie)).toBe(false);
    expect(await getHidePref(member2Cookie)).toBe(true);
  });

  it("rejects resendSeatInvite for legacy non-Agency accounts, over-capacity seats, and non-invited seats", async () => {
    // 1. Legacy non-Agency (Pro) account with a migrated invited seat cannot resend invite
    const proOwner = await registerAndVerifyOwner(
      instance,
      email,
      "legacy.pro@example.com",
      "pro"
    );
    const legacySeats = JSON.stringify([
      {
        id: "legacy_pro_seat",
        email: "legacy.invitee@example.com",
        name: "Legacy Invitee",
        addedAt: "2026-01-10T00:00:00.000Z"
      }
    ]);
    instance.services.db
      .prepare(`UPDATE users SET team_seats_json = ? WHERE id = ?`)
      .run(legacySeats, proOwner.userId);

    const outboxBeforeProResend = email.outbox.length;
    const proResendRes = await instance.app.request(
      "/api/workspaces/seats/legacy_pro_seat/resend",
      { method: "POST", headers: { cookie: proOwner.cookie } }
    );
    expect(proResendRes.status).toBe(403);
    expect(((await proResendRes.json()) as { error: { code: string } }).error.code).toBe(
      "AGENCY_PLAN_REQUIRED"
    );
    expect(email.outbox).toHaveLength(outboxBeforeProResend);

    // 2. Agency account that is over seat capacity cannot resend invite
    const agencyOwner = await registerAndVerifyOwner(
      instance,
      email,
      "overcap.agency@example.com",
      "agency"
    );
    const seatA = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: agencyOwner.cookie },
      body: JSON.stringify({ email: "cap.a@example.com", name: "Cap A" })
    });
    expect(seatA.status).toBe(201);
    const seatAId = ((await seatA.json()) as { seat: { id: string } }).seat.id;

    // Seed two additional invited seats so usedSeats (1 owner + 3 seats = 4) > totalSeats (3)
    instance.services.db
      .prepare(
        `INSERT INTO team_seats (id, account_user_id, email, name, status, invited_at)
         VALUES ('cap_b', ?, 'cap.b@example.com', 'Cap B', 'invited', '2026-07-01T10:05:00.000Z'),
                ('cap_c', ?, 'cap.c@example.com', 'Cap C', 'invited', '2026-07-01T10:06:00.000Z')`
      )
      .run(agencyOwner.userId, agencyOwner.userId);

    const outboxBeforeOvercap = email.outbox.length;
    const overcapRes = await instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(seatAId)}/resend`,
      { method: "POST", headers: { cookie: agencyOwner.cookie } }
    );
    expect(overcapRes.status).toBe(403);
    expect(((await overcapRes.json()) as { error: { code: string } }).error.code).toBe(
      "SEAT_LIMIT_REACHED"
    );
    expect(email.outbox).toHaveLength(outboxBeforeOvercap);

    // Clean up extra seeded seat so capacity is back within 3/3, accept seatA, then resend -> 400 SEAT_NOT_INVITED
    instance.services.db.prepare(`DELETE FROM team_seats WHERE id = 'cap_c'`).run();
    const seatAEmail = [...email.outbox]
      .reverse()
      .find((m) => m.kind === "team_invite" && m.to === "cap.a@example.com");
    if (!seatAEmail || seatAEmail.kind !== "team_invite") {
      throw new Error("Expected cap.a invite");
    }
    const acceptRes = await instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: seatAEmail.token,
        email: "cap.a@example.com",
        password: "member-password-123"
      })
    });
    expect(acceptRes.status).toBe(200);

    const activeResendRes = await instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(seatAId)}/resend`,
      { method: "POST", headers: { cookie: agencyOwner.cookie } }
    );
    expect(activeResendRes.status).toBe(400);
    expect(((await activeResendRes.json()) as { error: { code: string } }).error.code).toBe(
      "SEAT_NOT_INVITED"
    );
  });
});
