import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import { MutableClock, StubEmailAdapter } from "../../src/server/adapters/stubs.js";

describe("Auth, email verification, and default workspace", () => {
  let instance: AppInstance;
  let clock: MutableClock;
  let email: StubEmailAdapter;

  beforeEach(() => {
    clock = new MutableClock("2026-06-01T10:00:00.000Z");
    email = new StubEmailAdapter(clock);
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      enableDevOutbox: true
    });
  });

  afterEach(() => {
    instance.close();
  });

  it("registers a new user, sends a verification email, and blocks authenticated routes before verification", async () => {
    const signupRes = await instance.app.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "Clipper@Example.com",
        password: "secure-password-123"
      })
    });

    expect(signupRes.status).toBe(201);
    expect(signupRes.headers.get("set-cookie")).toBeNull();

    const body = (await signupRes.json()) as {
      user: { id: string; email: string; emailVerified: boolean };
      verificationRequired: boolean;
      pendingSource: unknown;
    };
    expect(body.user.email).toBe("clipper@example.com");
    expect(body.user.emailVerified).toBe(false);
    expect(body.verificationRequired).toBe(true);
    expect(body.pendingSource).toBeNull();

    expect(email.outbox).toHaveLength(1);
    const sent = email.outbox[0];
    expect(sent?.kind).toBe("verification");
    expect(sent?.to).toBe("clipper@example.com");
    if (sent?.kind === "verification") {
      expect(sent.verifyUrl).toContain(`/verify-email?token=${sent.token}`);
    }

    const meRes = await instance.app.request("/api/auth/me");
    expect(meRes.status).toBe(401);

    const wsRes = await instance.app.request("/api/workspaces");
    expect(wsRes.status).toBe(401);
  });

  it("rejects duplicate email registration", async () => {
    const first = await instance.app.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dup@example.com",
        password: "secure-password-123"
      })
    });
    expect(first.status).toBe(201);

    const second = await instance.app.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "DUP@example.com",
        password: "secure-password-123"
      })
    });
    expect(second.status).toBe(409);
    const err = (await second.json()) as { error: { code: string } };
    expect(err.error.code).toBe("EMAIL_EXISTS");
  });

  it("verifies email, provisions default workspace with launch defaults, and sets session cookie", async () => {
    await instance.app.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "creator@example.com",
        password: "secure-password-123"
      })
    });

    const sent = email.outbox[0];
    expect(sent?.kind).toBe("verification");
    if (sent?.kind !== "verification") {
      throw new Error("Expected verification email");
    }

    const verifyRes = await instance.app.request("/api/auth/verify-email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: sent.token })
    });
    expect(verifyRes.status).toBe(200);

    const cookie = verifyRes.headers.get("set-cookie");
    expect(cookie).toContain("virality_session=");

    const verified = (await verifyRes.json()) as {
      user: { emailVerified: boolean; plan: string };
      activeWorkspace: {
        name: string;
        isDefault: boolean;
        defaultClipType: string;
        aspectRatio: string;
        autoHook: boolean;
        smartReframing: boolean;
        aiMusic: boolean;
        splitScreenEnabled: boolean;
      };
      workspaces: unknown[];
      pendingSource: unknown;
      redirectTo: string;
    };

    expect(verified.user.emailVerified).toBe(true);
    expect(verified.user.plan).toBe("free_trial");
    expect(verified.redirectTo).toBe("/app");
    expect(verified.pendingSource).toBeNull();
    expect(verified.workspaces).toHaveLength(1);
    expect(verified.activeWorkspace.isDefault).toBe(true);
    expect(verified.activeWorkspace.defaultClipType).toBe("viral_clips");
    expect(verified.activeWorkspace.aspectRatio).toBe("9:16");
    expect(verified.activeWorkspace.autoHook).toBe(true);
    expect(verified.activeWorkspace.smartReframing).toBe(true);
    expect(verified.activeWorkspace.aiMusic).toBe(false);
    expect(verified.activeWorkspace.splitScreenEnabled).toBe(false);

    const sessionCookie = cookie!.split(";")[0]!;
    const meRes = await instance.app.request("/api/auth/me", {
      headers: { cookie: sessionCookie }
    });
    expect(meRes.status).toBe(200);

    const replayRes = await instance.app.request("/api/auth/verify-email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: sent.token })
    });
    expect(replayRes.status).toBe(409);
  });

  it("rejects expired verification tokens using injected clock", async () => {
    await instance.app.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "late@example.com",
        password: "secure-password-123"
      })
    });

    const sent = email.outbox[0];
    if (sent?.kind !== "verification") {
      throw new Error("Expected verification email");
    }

    clock.advanceHours(25);

    const verifyRes = await instance.app.request("/api/auth/verify-email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: sent.token })
    });
    expect(verifyRes.status).toBe(400);
    const body = (await verifyRes.json()) as { error: { code: string } };
    expect(body.error.code).toBe("TOKEN_EXPIRED");
  });

  it("preserves pending source URL and metadata across email verification and resumes to /app/configure", async () => {
    const sourceUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const sourceMeta = {
      videoId: "dQw4w9WgXcQ",
      title: "Creator Podcast Ep. 42",
      durationSec: 480,
      requiredMinutes: 8
    };

    const signupRes = await instance.app.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "pending@example.com",
        password: "secure-password-123",
        pendingSourceUrl: sourceUrl,
        pendingSourceMeta: sourceMeta
      })
    });
    expect(signupRes.status).toBe(201);

    const sent = email.outbox[0];
    if (sent?.kind !== "verification") {
      throw new Error("Expected verification email");
    }
    expect(sent.pendingSourceUrl).toBe(sourceUrl);

    const verifyRes = await instance.app.request("/api/auth/verify-email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: sent.token })
    });
    expect(verifyRes.status).toBe(200);

    const verified = (await verifyRes.json()) as {
      redirectTo: string;
      pendingSource: { url: string; meta: typeof sourceMeta } | null;
    };
    expect(verified.redirectTo).toBe("/app/configure");
    expect(verified.pendingSource).toEqual({
      url: sourceUrl,
      meta: sourceMeta
    });

    const sessionCookie = verifyRes.headers.get("set-cookie")!.split(";")[0]!;
    const meRes = await instance.app.request("/api/auth/me", {
      headers: { cookie: sessionCookie }
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as {
      pendingSource: { url: string; meta: typeof sourceMeta } | null;
    };
    expect(meBody.pendingSource).toEqual({
      url: sourceUrl,
      meta: sourceMeta
    });

    const clearRes = await instance.app.request("/api/auth/pending-source", {
      method: "DELETE",
      headers: { cookie: sessionCookie }
    });
    expect(clearRes.status).toBe(200);

    const meAfterClear = await instance.app.request("/api/auth/me", {
      headers: { cookie: sessionCookie }
    });
    const afterClearBody = (await meAfterClear.json()) as { pendingSource: unknown };
    expect(afterClearBody.pendingSource).toBeNull();
  });

  it("blocks login until verified, then supports login, logout, and active workspace switching", async () => {
    await instance.app.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "switcher@example.com",
        password: "secure-password-123"
      })
    });

    const unverifiedLogin = await instance.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "switcher@example.com",
        password: "secure-password-123"
      })
    });
    expect(unverifiedLogin.status).toBe(403);

    const sent = email.outbox[0];
    if (sent?.kind !== "verification") {
      throw new Error("Expected verification email");
    }

    const verifyRes = await instance.app.request("/api/auth/verify-email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: sent.token })
    });
    const verifyBody = (await verifyRes.json()) as {
      user: { id: string };
      activeWorkspace: { id: string };
    };
    const firstCookie = verifyRes.headers.get("set-cookie")!.split(";")[0]!;

    await instance.app.request("/api/auth/logout", {
      method: "POST",
      headers: { cookie: firstCookie }
    });

    const afterLogoutMe = await instance.app.request("/api/auth/me", {
      headers: { cookie: firstCookie }
    });
    expect(afterLogoutMe.status).toBe(401);

    const loginRes = await instance.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "switcher@example.com",
        password: "secure-password-123"
      })
    });
    expect(loginRes.status).toBe(200);
    const loginCookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

    // Seed a second workspace for the user to verify active workspace switching
    const secondWsId = "ws_client_two";
    instance.services.db
      .prepare(
        `INSERT INTO workspaces (id, owner_user_id, name, creator_name, is_default, created_at)
         VALUES (?, ?, 'Client Two', 'Alex', 0, ?)`
      )
      .run(secondWsId, verifyBody.user.id, clock.now().toISOString());

    const switchRes = await instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: loginCookie
      },
      body: JSON.stringify({ workspaceId: secondWsId })
    });
    expect(switchRes.status).toBe(200);
    const switched = (await switchRes.json()) as {
      activeWorkspace: { id: string; name: string };
      workspaces: Array<{ id: string }>;
    };
    expect(switched.activeWorkspace.id).toBe(secondWsId);
    expect(switched.activeWorkspace.name).toBe("Client Two");
    expect(switched.workspaces).toHaveLength(2);

    const invalidSwitch = await instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: loginCookie
      },
      body: JSON.stringify({ workspaceId: "nonexistent_ws" })
    });
    expect(invalidSwitch.status).toBe(404);
  });
});
