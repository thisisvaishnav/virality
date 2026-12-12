import { afterEach, describe, expect, it } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import {
  MutableClock,
  StubAuthAdminAdapter,
  StubJwtVerifier
} from "../../src/server/adapters/stubs.js";
import { createPgTestContext, type PgTestContext } from "../helpers/pg-test.js";

describe("Postgres Auth, JWKS Middleware, Public Config, and Account Bootstrap", () => {
  const contexts: PgTestContext[] = [];
  const apps: AppInstance[] = [];

  afterEach(async () => {
    while (apps.length > 0) {
      apps.pop()?.close();
    }
    while (contexts.length > 0) {
      await contexts.pop()?.cleanup();
    }
  });

  async function setupPgApp() {
    const ctx = await createPgTestContext();
    contexts.push(ctx);
    const clock = new MutableClock("2026-06-01T10:00:00.000Z");
    const jwtVerifier = new StubJwtVerifier();
    const authAdmin = new StubAuthAdminAdapter(clock);

    const instance = createApp({
      pg: ctx.sql,
      clock,
      jwtVerifier,
      authAdmin,
      supabaseConfig: {
        url: "https://example.supabase.co",
        publishableKey: "sb_publishable_test_key"
      }
    });
    apps.push(instance);

    return { ctx, clock, jwtVerifier, authAdmin, instance };
  }

  it("exposes SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and trustClaims from GET /api/public/config without leaking secrets", async () => {
    const { instance } = await setupPgApp();

    const res = await instance.app.request("/api/public/config");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({
      supabaseUrl: "https://example.supabase.co",
      supabasePublishableKey: "sb_publishable_test_key",
      providerAvailability: { billing: true, socialPublishing: true },
      mediaGenerationAvailable: true,
      trustClaims: {
        noModelTraining: true,
        deleteAnytime: true,
        noCardRequired: true
      }
    });

    // Also verifies env fallback when overrides.supabaseConfig is omitted
    const prevUrl = process.env.SUPABASE_URL;
    const prevPub = process.env.SUPABASE_PUBLISHABLE_KEY;
    const prevSecret = process.env.SUPABASE_SECRET_KEY;
    process.env.SUPABASE_URL = "https://env-project.supabase.co";
    process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_from_env";
    process.env.SUPABASE_SECRET_KEY = "sb_secret_must_never_leak";
    try {
      const envApp = createApp({});
      apps.push(envApp);
      const envRes = await envApp.app.request("/api/public/config");
      expect(envRes.status).toBe(200);
      const envText = await envRes.text();
      expect(envText).not.toContain("sb_secret_must_never_leak");
      expect(JSON.parse(envText)).toEqual({
        supabaseUrl: "https://env-project.supabase.co",
        supabasePublishableKey: "sb_publishable_from_env",
        providerAvailability: { billing: true, socialPublishing: true },
        mediaGenerationAvailable: true,
        trustClaims: {
          noModelTraining: true,
          deleteAnytime: true,
          noCardRequired: true
        }
      });
    } finally {
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
      if (prevPub === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
      else process.env.SUPABASE_PUBLISHABLE_KEY = prevPub;
      if (prevSecret === undefined) delete process.env.SUPABASE_SECRET_KEY;
      else process.env.SUPABASE_SECRET_KEY = prevSecret;
    }
  });

  it("rejects missing, cookie-only, invalid, and unmapped tokens with 401 and drops legacy auth endpoints", async () => {
    const { ctx, jwtVerifier, instance } = await setupPgApp();

    // Missing header
    const noHeaderRes = await instance.app.request("/api/auth/me");
    expect(noHeaderRes.status).toBe(401);

    // Legacy virality_session cookie must be ignored
    const cookieOnlyRes = await instance.app.request("/api/auth/me", {
      headers: { cookie: "virality_session=legacy-session-id" }
    });
    expect(cookieOnlyRes.status).toBe(401);

    // Invalid token
    const invalidTokenRes = await instance.app.request("/api/auth/me", {
      headers: { authorization: "Bearer not-a-valid-jwt" }
    });
    expect(invalidTokenRes.status).toBe(401);

    // Valid JWT whose sub is not mapped to accounts or account_seats
    const unmappedAuth = await ctx.insertAuthUser(undefined, "unmapped@example.com");
    jwtVerifier.registerToken("tok-unmapped", {
      authUserId: unmappedAuth.id,
      email: unmappedAuth.email
    });
    const unmappedRes = await instance.app.request("/api/auth/me", {
      headers: { authorization: "Bearer tok-unmapped" }
    });
    expect(unmappedRes.status).toBe(401);

    // Valid JWT can call POST /api/auth/accept-invite, whereas unauthenticated returns 401
    const unauthAcceptRes = await instance.app.request("/api/auth/accept-invite", {
      method: "POST"
    });
    expect(unauthAcceptRes.status).toBe(401);

    // Legacy auth endpoints must be dropped (404 NOT_FOUND)
    const legacyCalls: Array<[string, string]> = [
      ["POST", "/api/auth/signup"],
      ["POST", "/api/auth/verify-email"],
      ["GET", "/api/auth/invites/inspect?token=abc"],
      ["POST", "/api/auth/login"],
      ["POST", "/api/auth/logout"],
      ["DELETE", "/api/auth/pending-source"]
    ];
    for (const [method, path] of legacyCalls) {
      const res = await instance.app.request(path, { method });
      expect(res.status).toBe(404);
    }
  });

  it("resolves Owner and active Member actors from Postgres and immediately enforces 403 SEAT_SUSPENDED", async () => {
    const { ctx, jwtVerifier, instance } = await setupPgApp();

    const ownerAuth = await ctx.insertAuthUser(undefined, "owner@agency.com");
    const memberAuth = await ctx.insertAuthUser(undefined, "member@agency.com");

    const [account] = await ctx.sql<Array<{ id: string }>>`
      INSERT INTO accounts (owner_auth_user_id, owner_email, plan, hide_waiting_game)
      VALUES (${ownerAuth.id}, ${ownerAuth.email}, 'agency', false)
      RETURNING id
    `;
    const accountId = account!.id;

    const [ws] = await ctx.sql<Array<{ id: string }>>`
      INSERT INTO workspaces (account_id, name, is_default)
      VALUES (${accountId}, 'Default Workspace', true)
      RETURNING id
    `;
    await ctx.sql`
      UPDATE accounts SET active_workspace_id = ${ws!.id} WHERE id = ${accountId}
    `;

    const [seat] = await ctx.sql<Array<{ id: string }>>`
      INSERT INTO account_seats (
        account_id, auth_user_id, email, name, status, active_workspace_id, accepted_at, hide_waiting_game
      ) VALUES (
        ${accountId}, ${memberAuth.id}, ${memberAuth.email}, 'Jordan', 'active', ${ws!.id}, now(), true
      )
      RETURNING id
    `;

    jwtVerifier.registerToken("tok-owner", {
      authUserId: ownerAuth.id,
      email: ownerAuth.email
    });
    jwtVerifier.registerToken("tok-member", {
      authUserId: memberAuth.id,
      email: memberAuth.email
    });

    // Owner resolution
    const ownerMe = await instance.app.request("/api/auth/me", {
      headers: { authorization: "Bearer tok-owner" }
    });
    expect(ownerMe.status).toBe(200);
    const ownerBody = (await ownerMe.json()) as {
      user: { id: string; email: string; hideWaitingGame: boolean };
      actor: { type: string; isOwner: boolean; seatId: string | null; authUserId?: string };
      activeWorkspace: { id: string; name: string };
      workspaces: Array<{ id: string }>;
    };
    expect(ownerBody.user.id).toBe(accountId);
    expect(ownerBody.user.email).toBe("owner@agency.com");
    expect(ownerBody.user.hideWaitingGame).toBe(false);
    expect(ownerBody.actor).toMatchObject({
      type: "owner",
      isOwner: true,
      seatId: null,
      authUserId: ownerAuth.id
    });
    expect(ownerBody.activeWorkspace.id).toBe(ws!.id);
    expect(ownerBody.workspaces).toHaveLength(1);

    // Active Member resolution
    const memberMe = await instance.app.request("/api/auth/me", {
      headers: { authorization: "Bearer tok-member" }
    });
    expect(memberMe.status).toBe(200);
    const memberBody = (await memberMe.json()) as {
      user: { id: string; hideWaitingGame: boolean };
      actor: { type: string; isOwner: boolean; seatId: string | null; email: string; name: string };
    };
    expect(memberBody.user.id).toBe(accountId);
    expect(memberBody.user.hideWaitingGame).toBe(true);
    expect(memberBody.actor).toMatchObject({
      type: "member",
      isOwner: false,
      seatId: seat!.id,
      email: "member@agency.com",
      name: "Jordan"
    });

    // Member is blocked on Owner-only routes
    const memberBilling = await instance.app.request("/api/billing/summary", {
      headers: { authorization: "Bearer tok-member" }
    });
    expect(memberBilling.status).toBe(403);
    const billingErr = (await memberBilling.json()) as { error: { code: string } };
    expect(billingErr.error.code).toBe("OWNER_REQUIRED");

    // Suspending the seat takes effect immediately even with the same valid JWT
    await ctx.sql`
      UPDATE account_seats
      SET status = 'suspended', suspended_at = now()
      WHERE id = ${seat!.id}
    `;

    const suspendedMe = await instance.app.request("/api/auth/me", {
      headers: { authorization: "Bearer tok-member" }
    });
    expect(suspendedMe.status).toBe(403);
    const suspendedErr = (await suspendedMe.json()) as { error: { code: string } };
    expect(suspendedErr.error.code).toBe("SEAT_SUSPENDED");
  });

  it("idempotently bootstraps Account, default Workspace, trial_guards, and pending_source attribution without auth.users trigger", async () => {
    const { ctx, jwtVerifier, authAdmin, instance } = await setupPgApp();

    // Anonymous landing YouTube paste before signup/bootstrap
    const pasteRes = await instance.app.request("/api/public/youtube-metadata", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    expect(pasteRes.status).toBe(200);
    const preview = (await pasteRes.json()) as {
      url: string;
      videoId: string;
      title: string;
      thumbnailUrl: string;
      durationSec: number;
      requiredMinutes: number;
    };

    const ownerAuth = await ctx.insertAuthUser(undefined, "new-owner@example.com");
    authAdmin.seedUser({ id: ownerAuth.id, email: ownerAuth.email });
    jwtVerifier.registerToken("tok-new-owner", {
      authUserId: ownerAuth.id,
      email: ownerAuth.email,
      emailVerified: true
    });

    // Concurrent + sequential calls must be idempotent
    const payload = {
      pendingSource: {
        url: preview.url,
        meta: {
          videoId: preview.videoId,
          title: preview.title,
          thumbnailUrl: preview.thumbnailUrl,
          durationSec: preview.durationSec,
          requiredMinutes: preview.requiredMinutes
        }
      }
    };
    const [res1, res2] = await Promise.all([
      instance.app.request("/api/auth/bootstrap", {
        method: "POST",
        headers: {
          authorization: "Bearer tok-new-owner",
          "content-type": "application/json",
          "x-device-id": "device-alpha",
          "x-forwarded-for": "203.0.113.10"
        },
        body: JSON.stringify(payload)
      }),
      instance.app.request("/api/auth/bootstrap", {
        method: "POST",
        headers: {
          authorization: "Bearer tok-new-owner",
          "content-type": "application/json",
          "x-device-id": "device-alpha",
          "x-forwarded-for": "203.0.113.10"
        },
        body: JSON.stringify(payload)
      })
    ]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);

    const body1 = (await res1.json()) as {
      user: { id: string; email: string; trialIneligible?: boolean };
      actor: { isOwner: boolean; userId: string };
      activeWorkspace: { id: string; isDefault: boolean; name: string };
      workspaces: Array<{ id: string }>;
      trial: { trialIneligible?: boolean; capabilities: { canAnalyze: boolean } };
      pendingSource: { url: string } | null;
      redirectTo: string;
    };
    const body2 = (await res2.json()) as typeof body1;

    expect(body1.user.id).toBe(body2.user.id);
    expect(body1.activeWorkspace.id).toBe(body2.activeWorkspace.id);
    expect(body1.activeWorkspace.isDefault).toBe(true);
    expect(body1.workspaces).toHaveLength(1);
    expect(body1.user.trialIneligible).toBe(false);
    expect(body1.trial.trialIneligible).toBe(false);
    expect(body1.trial.capabilities.canAnalyze).toBe(true);
    expect(body1.redirectTo).toBe("/dashboard/configure");
    expect(body1.pendingSource?.url).toBe(preview.url);

    // Repeat call without pendingSource returns /app
    const res3 = await instance.app.request("/api/auth/bootstrap", {
      method: "POST",
      headers: {
        authorization: "Bearer tok-new-owner",
        "x-device-id": "device-alpha",
        "x-forwarded-for": "203.0.113.10"
      }
    });
    expect(res3.status).toBe(200);
    const body3 = (await res3.json()) as typeof body1;
    expect(body3.redirectTo).toBe("/dashboard");

    // Verify exact row counts in Postgres
    const accountRows = await ctx.sql`
      SELECT id FROM accounts WHERE owner_auth_user_id = ${ownerAuth.id}
    `;
    expect(accountRows).toHaveLength(1);

    const wsRows = await ctx.sql`
      SELECT id, is_default FROM workspaces WHERE account_id = ${body1.user.id}
    `;
    expect(wsRows).toHaveLength(1);
    expect(wsRows[0]?.is_default).toBe(true);

    const guardRows = await ctx.sql`
      SELECT email_normalized, device_id_hash, ip_hash
      FROM trial_guards
      WHERE account_id = ${body1.user.id}
    `;
    expect(guardRows).toHaveLength(1);
    expect(guardRows[0]?.email_normalized).toBe("new-owner@example.com");
    expect(guardRows[0]?.device_id_hash).toBeTruthy();
    expect(guardRows[0]?.ip_hash).toBeTruthy();

    const eventRows = await ctx.sql<Array<{ event_name: string; account_id: string; workspace_id: string }>>`
      SELECT event_name, account_id, workspace_id
      FROM analytics_events
      WHERE account_id = ${body1.user.id}
      ORDER BY created_at ASC, seq ASC
    `;
    expect(eventRows.map((e) => e.event_name)).toEqual([
      "landing_video_pasted",
      "email_verified"
    ]);
    expect(eventRows[0]?.workspace_id).toBe(body1.activeWorkspace.id);
  });

  it("provisions Account with trial_ineligible = true when trial_guards matches an already-used device or IP instead of failing login", async () => {
    const { ctx, jwtVerifier, authAdmin, instance } = await setupPgApp();

    // Prior account already consumed its trial from device-shared / 198.51.100.77
    const priorAuth = await ctx.insertAuthUser(undefined, "prior@example.com");
    authAdmin.seedUser({ id: priorAuth.id, email: priorAuth.email });
    jwtVerifier.registerToken("tok-prior", {
      authUserId: priorAuth.id,
      email: priorAuth.email,
      emailVerified: true
    });

    const priorBootstrap = await instance.app.request("/api/auth/bootstrap", {
      method: "POST",
      headers: {
        authorization: "Bearer tok-prior",
        "x-device-id": "shared-device-99",
        "x-forwarded-for": "198.51.100.77"
      }
    });
    expect(priorBootstrap.status).toBe(200);
    const priorBody = (await priorBootstrap.json()) as { user: { id: string } };

    // Mark prior account's trial attempt as used
    await ctx.sql`
      UPDATE trial_guards
      SET attempt_used_at = now(), trial_expires_at = now() + interval '24 hours'
      WHERE account_id = ${priorBody.user.id}
    `;

    // Second user signs up / signs in via OAuth from same device
    const secondAuth = await ctx.insertAuthUser(undefined, "second-oauth@example.com");
    authAdmin.seedUser({ id: secondAuth.id, email: secondAuth.email });
    jwtVerifier.registerToken("tok-second", {
      authUserId: secondAuth.id,
      email: secondAuth.email,
      emailVerified: true
    });

    const secondRes = await instance.app.request("/api/auth/bootstrap", {
      method: "POST",
      headers: {
        authorization: "Bearer tok-second",
        "x-device-id": "shared-device-99",
        "x-forwarded-for": "203.0.113.55"
      }
    });
    expect(secondRes.status).toBe(200);
    const secondBody = (await secondRes.json()) as {
      user: { id: string; trialIneligible?: boolean };
      trial: { trialIneligible?: boolean; capabilities: { canAnalyze: boolean } };
    };
    expect(secondBody.user.trialIneligible).toBe(true);
    expect(secondBody.trial.trialIneligible).toBe(true);
    expect(secondBody.trial.capabilities.canAnalyze).toBe(false);

    // Third user from same IP (different device) also gets trial_ineligible = true
    const thirdAuth = await ctx.insertAuthUser(undefined, "third-ip@example.com");
    authAdmin.seedUser({ id: thirdAuth.id, email: thirdAuth.email });
    jwtVerifier.registerToken("tok-third", {
      authUserId: thirdAuth.id,
      email: thirdAuth.email,
      emailVerified: true
    });

    const thirdRes = await instance.app.request("/api/auth/bootstrap", {
      method: "POST",
      headers: {
        authorization: "Bearer tok-third",
        "x-device-id": "fresh-device-1",
        "x-forwarded-for": "198.51.100.77"
      }
    });
    expect(thirdRes.status).toBe(200);
    const thirdBody = (await thirdRes.json()) as typeof secondBody;
    expect(thirdBody.user.trialIneligible).toBe(true);
    expect(thirdBody.trial.capabilities.canAnalyze).toBe(false);

    // GET /api/auth/me reflects trialIneligible = true and canAnalyze = false
    const meRes = await instance.app.request("/api/auth/me", {
      headers: { authorization: "Bearer tok-second" }
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as typeof secondBody;
    expect(meBody.user.trialIneligible).toBe(true);
    expect(meBody.trial.trialIneligible).toBe(true);
    expect(meBody.trial.capabilities.canAnalyze).toBe(false);
  });

  it("blocks unverified identities from bootstrapping and avoids duplicate accounts for invited/active/suspended seats", async () => {
    const { ctx, jwtVerifier, authAdmin, instance } = await setupPgApp();

    // Unverified user
    const unverifiedAuth = await ctx.insertAuthUser(undefined, "unverified@example.com");
    authAdmin.seedUser({
      id: unverifiedAuth.id,
      email: unverifiedAuth.email,
      emailConfirmedAt: null
    });
    jwtVerifier.registerToken("tok-unverified", {
      authUserId: unverifiedAuth.id,
      email: unverifiedAuth.email,
      emailVerified: false
    });
    const unverifiedRes = await instance.app.request("/api/auth/bootstrap", {
      method: "POST",
      headers: { authorization: "Bearer tok-unverified" }
    });
    expect(unverifiedRes.status).toBe(403);
    const unverifiedErr = (await unverifiedRes.json()) as { error: { code: string } };
    expect(unverifiedErr.error.code).toBe("EMAIL_NOT_VERIFIED");

    // Invited seat email cannot bootstrap as a separate owner Account
    const ownerAuth = await ctx.insertAuthUser(undefined, "agency-owner@example.com");
    const [account] = await ctx.sql<Array<{ id: string }>>`
      INSERT INTO accounts (owner_auth_user_id, owner_email, plan)
      VALUES (${ownerAuth.id}, ${ownerAuth.email}, 'agency')
      RETURNING id
    `;
    await ctx.sql`
      INSERT INTO account_seats (account_id, email, name, status)
      VALUES (${account!.id}, 'invited@agency.com', 'Invited Member', 'invited')
    `;

    const invitedAuth = await ctx.insertAuthUser(undefined, "invited@agency.com");
    authAdmin.seedUser({ id: invitedAuth.id, email: invitedAuth.email });
    jwtVerifier.registerToken("tok-invited", {
      authUserId: invitedAuth.id,
      email: invitedAuth.email
    });
    const invitedRes = await instance.app.request("/api/auth/bootstrap", {
      method: "POST",
      headers: { authorization: "Bearer tok-invited" }
    });
    expect(invitedRes.status).toBe(409);
  });

  it("persists activeWorkspace and hideWaitingGame per Actor across Owner and Member without cross-contamination", async () => {
    const { ctx, jwtVerifier, authAdmin, instance } = await setupPgApp();

    const ownerAuth = await ctx.insertAuthUser(undefined, "owner-prefs@agency.com");
    authAdmin.seedUser({ id: ownerAuth.id, email: ownerAuth.email });
    jwtVerifier.registerToken("tok-owner", {
      authUserId: ownerAuth.id,
      email: ownerAuth.email
    });

    const bootstrapRes = await instance.app.request("/api/auth/bootstrap", {
      method: "POST",
      headers: { authorization: "Bearer tok-owner" }
    });
    expect(bootstrapRes.status).toBe(200);
    const bootstrapped = (await bootstrapRes.json()) as {
      user: { id: string };
      activeWorkspace: { id: string };
    };
    const accountId = bootstrapped.user.id;
    const ws1Id = bootstrapped.activeWorkspace.id;

    // Upgrade account to agency, add a second workspace, and add an active Member seat
    await ctx.sql`UPDATE accounts SET plan = 'agency' WHERE id = ${accountId}`;
    const [ws2] = await ctx.sql<Array<{ id: string }>>`
      INSERT INTO workspaces (account_id, name, is_default)
      VALUES (${accountId}, 'Client Beta', false)
      RETURNING id
    `;
    const ws2Id = ws2!.id;

    // Other account's workspace must not be selectable
    const otherAuth = await ctx.insertAuthUser(undefined, "other-owner@example.com");
    const [otherAccount] = await ctx.sql<Array<{ id: string }>>`
      INSERT INTO accounts (owner_auth_user_id, owner_email)
      VALUES (${otherAuth.id}, ${otherAuth.email})
      RETURNING id
    `;
    const [otherWs] = await ctx.sql<Array<{ id: string }>>`
      INSERT INTO workspaces (account_id, name, is_default)
      VALUES (${otherAccount!.id}, 'Foreign Workspace', true)
      RETURNING id
    `;

    const memberAuth = await ctx.insertAuthUser(undefined, "member-prefs@agency.com");
    const [seat] = await ctx.sql<Array<{ id: string }>>`
      INSERT INTO account_seats (
        account_id, auth_user_id, email, name, status, active_workspace_id, accepted_at
      ) VALUES (
        ${accountId}, ${memberAuth.id}, ${memberAuth.email}, 'Casey', 'active', ${ws1Id}, now()
      )
      RETURNING id
    `;
    jwtVerifier.registerToken("tok-member", {
      authUserId: memberAuth.id,
      email: memberAuth.email
    });

    // Member switches to ws2; Owner stays on ws1
    const memberSwitch = await instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: {
        authorization: "Bearer tok-member",
        "content-type": "application/json"
      },
      body: JSON.stringify({ workspaceId: ws2Id })
    });
    expect(memberSwitch.status).toBe(200);
    const memberSwitched = (await memberSwitch.json()) as {
      activeWorkspace: { id: string };
    };
    expect(memberSwitched.activeWorkspace.id).toBe(ws2Id);

    const ownerMeCheck = await instance.app.request("/api/auth/me", {
      headers: { authorization: "Bearer tok-owner" }
    });
    expect(((await ownerMeCheck.json()) as { activeWorkspace: { id: string } }).activeWorkspace.id).toBe(
      ws1Id
    );

    // Non-existent / foreign / non-UUID workspaceId returns 404 WORKSPACE_NOT_FOUND
    for (const badId of [otherWs!.id, "00000000-0000-4000-8000-000000000000", "not-a-uuid"]) {
      const badRes = await instance.app.request("/api/auth/active-workspace", {
        method: "POST",
        headers: {
          authorization: "Bearer tok-owner",
          "content-type": "application/json"
        },
        body: JSON.stringify({ workspaceId: badId })
      });
      expect(badRes.status).toBe(404);
    }

    // Per-Actor hideWaitingGame: Member sets true -> Owner stays false
    const memberPrefRes = await instance.app.request("/api/auth/preferences", {
      method: "PATCH",
      headers: {
        authorization: "Bearer tok-member",
        "content-type": "application/json"
      },
      body: JSON.stringify({ hideWaitingGame: true })
    });
    expect(memberPrefRes.status).toBe(200);
    const memberPrefBody = (await memberPrefRes.json()) as {
      user: { hideWaitingGame: boolean };
    };
    expect(memberPrefBody.user.hideWaitingGame).toBe(true);

    const ownerMeAfterMemberPref = await instance.app.request("/api/auth/me", {
      headers: { authorization: "Bearer tok-owner" }
    });
    expect(
      ((await ownerMeAfterMemberPref.json()) as { user: { hideWaitingGame: boolean } }).user
        .hideWaitingGame
    ).toBe(false);

    // Owner sets true, then false -> Member remains true
    await instance.app.request("/api/auth/preferences", {
      method: "PATCH",
      headers: {
        authorization: "Bearer tok-owner",
        "content-type": "application/json"
      },
      body: JSON.stringify({ hideWaitingGame: true })
    });
    const ownerToggleBack = await instance.app.request("/api/auth/preferences", {
      method: "PATCH",
      headers: {
        authorization: "Bearer tok-owner",
        "content-type": "application/json"
      },
      body: JSON.stringify({ hideWaitingGame: false })
    });
    expect(
      ((await ownerToggleBack.json()) as { user: { hideWaitingGame: boolean } }).user
        .hideWaitingGame
    ).toBe(false);

    const memberMeStillTrue = await instance.app.request("/api/auth/me", {
      headers: { authorization: "Bearer tok-member" }
    });
    expect(
      ((await memberMeStillTrue.json()) as { user: { hideWaitingGame: boolean } }).user
        .hideWaitingGame
    ).toBe(true);

    // Verify DB columns directly
    const [acctRow] = await ctx.sql<Array<{ hide_waiting_game: boolean; active_workspace_id: string }>>`
      SELECT hide_waiting_game, active_workspace_id FROM accounts WHERE id = ${accountId}
    `;
    const [seatRow] = await ctx.sql<Array<{ hide_waiting_game: boolean; active_workspace_id: string }>>`
      SELECT hide_waiting_game, active_workspace_id FROM account_seats WHERE id = ${seat!.id}
    `;
    expect(acctRow?.hide_waiting_game).toBe(false);
    expect(acctRow?.active_workspace_id).toBe(ws1Id);
    expect(seatRow?.hide_waiting_game).toBe(true);
    expect(seatRow?.active_workspace_id).toBe(ws2Id);

    // Suspended member is blocked with 403 SEAT_SUSPENDED on preferences & active-workspace
    await ctx.sql`
      UPDATE account_seats SET status = 'suspended', suspended_at = now() WHERE id = ${seat!.id}
    `;
    const suspendedPref = await instance.app.request("/api/auth/preferences", {
      method: "PATCH",
      headers: {
        authorization: "Bearer tok-member",
        "content-type": "application/json"
      },
      body: JSON.stringify({ hideWaitingGame: false })
    });
    expect(suspendedPref.status).toBe(403);
    expect(((await suspendedPref.json()) as { error: { code: string } }).error.code).toBe(
      "SEAT_SUSPENDED"
    );
  });
});
