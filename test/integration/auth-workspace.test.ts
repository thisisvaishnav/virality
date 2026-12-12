import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bootstrapPgOwner,
  createPgAppHarness,
  type PgAppHarness
} from "../helpers/pg-app.js";

describe("Auth bootstrap, verification, and default workspace", () => {
  let harness: PgAppHarness;

  beforeEach(async () => {
    harness = await createPgAppHarness({
      initialIso: "2026-06-01T10:00:00.000Z"
    });
  });

  afterEach(async () => {
    harness.instance.close();
    await harness.ctx.cleanup();
  });

  it("blocks unauthenticated and unverified requests before bootstrap", async () => {
    const { ctx, jwtVerifier, authAdmin, instance } = harness;

    expect((await instance.app.request("/api/auth/me")).status).toBe(401);
    expect((await instance.app.request("/api/workspaces")).status).toBe(401);
    expect(
      (
        await instance.app.request("/api/auth/me", {
          headers: { cookie: "virality_session=legacy-cookie" }
        })
      ).status
    ).toBe(401);

    const unverifiedAuth = await ctx.insertAuthUser(undefined, "clipper@example.com");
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

    const bootstrapRes = await instance.app.request("/api/auth/bootstrap", {
      method: "POST",
      headers: { authorization: "Bearer tok-unverified" }
    });
    expect(bootstrapRes.status).toBe(403);
    expect(((await bootstrapRes.json()) as { error: { code: string } }).error.code).toBe(
      "EMAIL_NOT_VERIFIED"
    );

    expect(
      (
        await instance.app.request("/api/workspaces", {
          headers: { authorization: "Bearer tok-unverified" }
        })
      ).status
    ).toBe(401);
  });

  it("rejects duplicate email bootstrap when an Account or Seat already owns the email", async () => {
    await bootstrapPgOwner(harness, "dup@example.com");

    const secondAuth = await harness.ctx.insertAuthUser(undefined, "DUP@example.com");
    harness.authAdmin.seedUser({ id: secondAuth.id, email: secondAuth.email });
    harness.jwtVerifier.registerToken("tok-dup-auth", {
      authUserId: secondAuth.id,
      email: secondAuth.email,
      emailVerified: true
    });

    const dupRes = await harness.instance.app.request("/api/auth/bootstrap", {
      method: "POST",
      headers: { authorization: "Bearer tok-dup-auth" }
    });
    expect(dupRes.status).toBe(409);
    expect(((await dupRes.json()) as { error: { code: string } }).error.code).toBe("EMAIL_EXISTS");
  });

  it("bootstraps default workspace with launch defaults and is idempotent across retries", async () => {
    const owner = await bootstrapPgOwner(harness, "creator@example.com");
    const verified = owner.bootstrapBody;

    expect(verified.user.email).toBe("creator@example.com");
    expect(verified.user.plan).toBe("free_trial");
    expect(verified.redirectTo).toBe("/dashboard");
    expect(verified.pendingSource).toBeNull();
    expect(verified.workspaces).toHaveLength(1);
    expect(verified.activeWorkspace.isDefault).toBe(true);
    expect(verified.activeWorkspace.defaultClipType).toBe("viral_clips");
    expect(verified.activeWorkspace.aspectRatio).toBe("9:16");
    expect(verified.activeWorkspace.autoHook).toBe(true);
    expect(verified.activeWorkspace.smartReframing).toBe(true);
    expect(verified.activeWorkspace.aiMusic).toBe(false);
    expect(verified.activeWorkspace.splitScreenEnabled).toBe(false);

    const meRes = await harness.instance.app.request("/api/auth/me", {
      headers: owner.headers
    });
    expect(meRes.status).toBe(200);

    // Repeating /api/auth/bootstrap succeeds idempotently without creating duplicate rows
    const repeatRes = await harness.instance.app.request("/api/auth/bootstrap", {
      method: "POST",
      headers: owner.headers
    });
    expect(repeatRes.status).toBe(200);
    const repeatBody = (await repeatRes.json()) as typeof verified;
    expect(repeatBody.user.id).toBe(owner.userId);
    expect(repeatBody.workspaces).toHaveLength(1);
  });

  it("preserves pending source URL/metadata across bootstrap, resumes to /dashboard/configure, and attributes landing analytics", async () => {
    const sourceUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const pasteRes = await harness.instance.app.request("/api/public/youtube-metadata", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: sourceUrl })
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

    const owner = await bootstrapPgOwner(harness, "pending@example.com", {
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
    });

    expect(owner.bootstrapBody.redirectTo).toBe("/dashboard/configure");
    expect(owner.bootstrapBody.pendingSource?.url).toBe(sourceUrl);
    expect(owner.bootstrapBody.pendingSource?.meta?.videoId).toBe("dQw4w9WgXcQ");

    const attributedEvents = await harness.ctx.sql<
      Array<{ event_name: string; account_id: string | null; workspace_id: string | null }>
    >`
      SELECT event_name, account_id, workspace_id
      FROM analytics_events
      WHERE account_id = ${owner.userId}
      ORDER BY created_at ASC, seq ASC
    `;
    expect(attributedEvents.map((row) => row.event_name)).toEqual([
      "landing_video_pasted",
      "email_verified"
    ]);
    expect(attributedEvents[0]?.workspace_id).toBe(owner.defaultWorkspaceId);
  });

  it("supports active workspace switching and enforces cross-user isolation", async () => {
    const owner = await bootstrapPgOwner(harness, "switcher@example.com");

    const secondWsId = randomUUID();
    await harness.ctx.sql`
      INSERT INTO workspaces (id, account_id, name, creator_name, is_default)
      VALUES (${secondWsId}, ${owner.userId}, 'Client Two', 'Alex', false)
    `;

    const switchRes = await harness.instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...owner.headers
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

    const invalidSwitch = await harness.instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...owner.headers
      },
      body: JSON.stringify({ workspaceId: "nonexistent_ws" })
    });
    expect(invalidSwitch.status).toBe(404);

    // Second owner cannot view or switch into the first owner's workspaces
    const other = await bootstrapPgOwner(harness, "other.switcher@example.com");
    const foreignSwitch = await harness.instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...other.headers
      },
      body: JSON.stringify({ workspaceId: secondWsId })
    });
    expect(foreignSwitch.status).toBe(404);

    const foreignWs = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(secondWsId)}`,
      { headers: other.headers }
    );
    expect(foreignWs.status).toBe(404);
  });
});
