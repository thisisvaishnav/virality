import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import { MutableClock, StubEmailAdapter } from "../../src/server/adapters/stubs.js";

type RoutePolicy = "public" | "authenticated" | "owner";

interface RoutePolicySpec {
  policy: RoutePolicy;
  pathParams?: Record<string, string>;
  query?: string;
  body?: unknown;
}

/**
 * Exhaustive route-policy manifest for every concrete HTTP route mounted on `createApp()`.
 * Any newly added route missing from this table causes the route-permissions suite to fail.
 */
const ROUTE_POLICY_MANIFEST: Record<string, RoutePolicySpec> = {
  // Public / auth-exempt routes
  "GET /api/health": { policy: "public" },
  "GET /api/public/config": { policy: "public" },
  "POST /api/public/youtube-metadata": {
    policy: "public",
    body: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }
  },
  "POST /api/auth/signup": { policy: "public", body: {} },
  "POST /api/auth/verify-email": { policy: "public", body: {} },
  "GET /api/auth/invites/inspect": { policy: "public" },
  "POST /api/auth/accept-invite": { policy: "public", body: {} },
  "POST /api/auth/login": { policy: "public", body: {} },
  "POST /api/auth/logout": { policy: "public" },
  "GET /api/dev/outbox": { policy: "public" },

  // Authenticated Account Owner + Member routes
  "GET /api/auth/me": { policy: "authenticated" },
  "POST /api/auth/active-workspace": {
    policy: "authenticated",
    body: { workspaceId: "__DEFAULT_WORKSPACE_ID__" }
  },
  "DELETE /api/auth/pending-source": { policy: "authenticated" },
  "PATCH /api/auth/preferences": {
    policy: "authenticated",
    body: { hideWaitingGame: false }
  },

  "GET /api/workspaces": { policy: "authenticated" },
  "POST /api/workspaces": { policy: "authenticated", body: {} },
  "GET /api/workspaces/:id": {
    policy: "authenticated",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__" }
  },
  "PATCH /api/workspaces/:id": {
    policy: "authenticated",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__" },
    body: {}
  },
  "POST /api/workspaces/:id/duplicate": {
    policy: "authenticated",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__" },
    body: {}
  },
  "GET /api/workspaces/:id/presets": {
    policy: "authenticated",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__" }
  },
  "POST /api/workspaces/:id/presets": {
    policy: "authenticated",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__" },
    body: {}
  },
  "PATCH /api/workspaces/:id/presets/:presetId": {
    policy: "authenticated",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__", presetId: "preset_missing" },
    body: {}
  },
  "POST /api/workspaces/:id/presets/:presetId/apply": {
    policy: "authenticated",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__", presetId: "preset_missing" }
  },
  "DELETE /api/workspaces/:id/presets/:presetId": {
    policy: "authenticated",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__", presetId: "preset_missing" }
  },
  "GET /api/workspaces/:id/connections": {
    policy: "authenticated",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__" }
  },
  "POST /api/workspaces/:id/connections": {
    policy: "authenticated",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__" },
    body: { platform: "youtube" }
  },
  "DELETE /api/workspaces/:id/connections/:platform": {
    policy: "authenticated",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__", platform: "youtube" }
  },
  "POST /api/workspaces/:id/auto-generate": {
    policy: "authenticated",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__" },
    body: { decision: "decline" }
  },

  "POST /api/sources/youtube/inspect": { policy: "authenticated", body: {} },
  "POST /api/sources/youtube": { policy: "authenticated", body: {} },
  "POST /api/sources/upload": { policy: "authenticated", body: {} },
  "GET /api/sources/:id": {
    policy: "authenticated",
    pathParams: { id: "source_missing" }
  },
  "DELETE /api/sources/:id": {
    policy: "authenticated",
    pathParams: { id: "source_missing" }
  },

  "GET /api/projects": { policy: "authenticated" },
  "GET /api/projects/configure-context": { policy: "authenticated" },
  "GET /api/projects/:id": {
    policy: "authenticated",
    pathParams: { id: "project_missing" }
  },
  "DELETE /api/projects/:id": {
    policy: "authenticated",
    pathParams: { id: "project_missing" }
  },
  "PUT /api/projects/:id/config": {
    policy: "authenticated",
    pathParams: { id: "project_missing" },
    body: {}
  },
  "POST /api/projects/:id/analyze": {
    policy: "authenticated",
    pathParams: { id: "project_missing" },
    body: {}
  },
  "GET /api/projects/:id/moments": {
    policy: "authenticated",
    pathParams: { id: "project_missing" }
  },
  "PATCH /api/projects/:id/moments/:momentId": {
    policy: "authenticated",
    pathParams: { id: "project_missing", momentId: "moment_missing" },
    body: {}
  },
  "POST /api/projects/:id/moments/bulk": {
    policy: "authenticated",
    pathParams: { id: "project_missing" },
    body: {}
  },
  "POST /api/projects/:id/render": {
    policy: "authenticated",
    pathParams: { id: "project_missing" },
    body: {}
  },
  "GET /api/projects/:id/clips": {
    policy: "authenticated",
    pathParams: { id: "project_missing" }
  },

  "PATCH /api/clips/:id/approval": {
    policy: "authenticated",
    pathParams: { id: "clip_missing" },
    body: {}
  },
  "GET /api/clips/:id/publish-prepare": {
    policy: "authenticated",
    pathParams: { id: "clip_missing" }
  },
  "POST /api/clips/:id/publish": {
    policy: "authenticated",
    pathParams: { id: "clip_missing" },
    body: {}
  },
  "GET /api/clips/:id": {
    policy: "authenticated",
    pathParams: { id: "clip_missing" }
  },
  "DELETE /api/clips/:id": {
    policy: "authenticated",
    pathParams: { id: "clip_missing" }
  },
  "PATCH /api/clips/:id": {
    policy: "authenticated",
    pathParams: { id: "clip_missing" },
    body: {}
  },
  "POST /api/clips/:id/retry": {
    policy: "authenticated",
    pathParams: { id: "clip_missing" }
  },
  "GET /api/clips/:id/download": {
    policy: "authenticated",
    pathParams: { id: "clip_missing" }
  },
  "GET /api/clips/:id/captions.vtt": {
    policy: "authenticated",
    pathParams: { id: "clip_missing" }
  },

  "GET /api/board": { policy: "authenticated" },
  "GET /api/analytics/events": { policy: "authenticated" },
  "POST /api/analytics/events": { policy: "authenticated", body: {} },
  "GET /api/jobs": { policy: "authenticated" },
  "POST /api/jobs/waiting-game/hide": { policy: "authenticated", body: { hide: false } },
  "GET /api/jobs/:id": {
    policy: "authenticated",
    pathParams: { id: "job_missing" }
  },

  // Owner-only routes (reject unauthenticated with 401 and active Member with 403 OWNER_REQUIRED)
  "GET /api/billing/summary": { policy: "owner" },
  "GET /api/billing/downgrade-preview": { policy: "owner" },
  "POST /api/billing/upgrade-intent": { policy: "owner", body: {} },
  "POST /api/billing/checkout": { policy: "owner", body: {} },
  "POST /api/billing/topups": { policy: "owner", body: {} },
  "POST /api/billing/seats": { policy: "owner", body: {} },
  "GET /api/workspaces/seats": { policy: "owner" },
  "POST /api/workspaces/seats": { policy: "owner", body: {} },
  "POST /api/workspaces/seats/:seatId/resend": {
    policy: "owner",
    pathParams: { seatId: "__INVITED_SEAT_ID__" }
  },
  "DELETE /api/workspaces/seats/:seatId": {
    policy: "owner",
    pathParams: { seatId: "seat_nonexistent" }
  },
  "DELETE /api/workspaces/:id": {
    policy: "owner",
    pathParams: { id: "__DEFAULT_WORKSPACE_ID__" }
  }
};

function isFrameworkCatchAllOrMiddleware(method: string, path: string): boolean {
  if (method === "GET" && path === "/*") {
    return true;
  }
  if (method === "ALL" && path === "/api/*") {
    return true;
  }
  if (method === "ALL" && /^\/api\/[a-z0-9-]+\/\*$/.test(path)) {
    return true;
  }
  return false;
}

function discoverConcreteRoutes(instance: AppInstance): Array<{
  key: string;
  method: string;
  path: string;
}> {
  const seen = new Set<string>();
  const routes: Array<{ key: string; method: string; path: string }> = [];

  for (const route of instance.app.routes) {
    if (isFrameworkCatchAllOrMiddleware(route.method, route.path)) {
      continue;
    }
    const key = `${route.method} ${route.path}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    routes.push({ key, method: route.method, path: route.path });
  }

  return routes;
}

function materializePath(
  pathTemplate: string,
  spec: RoutePolicySpec,
  vars: Record<string, string>
): string {
  const resolved = pathTemplate.replace(/:([a-zA-Z0-9_]+)/g, (_m, paramName: string) => {
    const rawVal = spec.pathParams?.[paramName] ?? `${paramName}_sample`;
    return encodeURIComponent(vars[rawVal] ?? rawVal);
  });
  return spec.query ? `${resolved}?${spec.query}` : resolved;
}

async function sendRouteRequest(
  instance: AppInstance,
  method: string,
  url: string,
  opts: { cookie?: string; body?: unknown } = {}
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (opts.cookie) {
    headers["cookie"] = opts.cookie;
  }
  const init: RequestInit = { method, headers };
  if (opts.body !== undefined && method !== "GET" && method !== "DELETE") {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  }
  return instance.app.request(url, init);
}

describe("Route authorization & ownership contract suite", () => {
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
      queueOptions: { autoStart: false }
    });
  });

  afterEach(() => {
    instance.close();
  });

  async function setupAgencyOwnerAndMember() {
    const signup = await instance.app.request("/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "contract.owner@example.com",
        password: "owner-password-123"
      })
    });
    expect(signup.status).toBe(201);
    const verif = [...email.outbox].reverse().find((m) => m.kind === "verification");
    if (!verif || verif.kind !== "verification") {
      throw new Error("Missing owner verification email");
    }

    const verifyRes = await instance.app.request("/api/auth/verify-email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: verif.token })
    });
    expect(verifyRes.status).toBe(200);
    const ownerCookie = verifyRes.headers.get("set-cookie")!.split(";")[0]!;
    const verifyBody = (await verifyRes.json()) as { activeWorkspace: { id: string } };
    const defaultWorkspaceId = verifyBody.activeWorkspace.id;

    const checkoutRes = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ plan: "agency", interval: "monthly" })
    });
    expect(checkoutRes.status).toBe(200);

    // Invite Member 1 (accepts -> active Member cookie) and Member 2 (stays invited for resend test)
    const invite1 = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ email: "contract.member@example.com", name: "Contract Member" })
    });
    expect(invite1.status).toBe(201);
    const invite1Msg = [...email.outbox]
      .reverse()
      .find((m) => m.kind === "team_invite" && m.to === "contract.member@example.com");
    if (!invite1Msg || invite1Msg.kind !== "team_invite") {
      throw new Error("Missing member 1 invite");
    }
    const acceptRes = await instance.app.request("/api/auth/accept-invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: invite1Msg.token,
        email: "contract.member@example.com",
        password: "member-password-123"
      })
    });
    expect(acceptRes.status).toBe(200);
    const memberCookie = acceptRes.headers.get("set-cookie")!.split(";")[0]!;

    const invite2 = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ email: "contract.pending@example.com", name: "Pending Member" })
    });
    expect(invite2.status).toBe(201);
    const invitedSeatId = ((await invite2.json()) as { seat: { id: string } }).seat.id;

    return { ownerCookie, memberCookie, defaultWorkspaceId, invitedSeatId };
  }

  it("accounts for every registered route on createApp() with zero unclassified or stale entries", () => {
    const discovered = discoverConcreteRoutes(instance);
    const discoveredKeys = discovered.map((r) => r.key).sort();
    const manifestKeys = Object.keys(ROUTE_POLICY_MANIFEST).sort();

    const missingFromManifest = discoveredKeys.filter((k) => !(k in ROUTE_POLICY_MANIFEST));
    const staleInManifest = manifestKeys.filter((k) => !discoveredKeys.includes(k));

    expect(
      missingFromManifest,
      `Unclassified route(s) registered on createApp(): ${missingFromManifest.join(", ")}`
    ).toEqual([]);
    expect(
      staleInManifest,
      `Stale route(s) in ROUTE_POLICY_MANIFEST not registered on createApp(): ${staleInManifest.join(", ")}`
    ).toEqual([]);

    // Ensure Owner-only paths cannot be downgraded to "authenticated" or "public" in the manifest
    for (const [key, spec] of Object.entries(ROUTE_POLICY_MANIFEST)) {
      const [method, path] = key.split(" ") as [string, string];
      const mustBeOwner =
        path.startsWith("/api/billing/") ||
        path === "/api/workspaces/seats" ||
        path.startsWith("/api/workspaces/seats/") ||
        (method === "DELETE" && path === "/api/workspaces/:id");
      if (mustBeOwner) {
        expect(spec.policy, `Route ${key} must remain policy "owner"`).toBe("owner");
      }
    }
  });

  it("enforces 401 on all protected routes, 403 OWNER_REQUIRED on all Owner-only routes for Members, and omits Member seats slice", async () => {
    const { ownerCookie, memberCookie, defaultWorkspaceId, invitedSeatId } =
      await setupAgencyOwnerAndMember();
    const vars: Record<string, string> = {
      __DEFAULT_WORKSPACE_ID__: defaultWorkspaceId,
      __INVITED_SEAT_ID__: invitedSeatId
    };

    const discovered = discoverConcreteRoutes(instance);

    for (const route of discovered) {
      const spec = ROUTE_POLICY_MANIFEST[route.key];
      expect(spec, `Missing route policy for ${route.key}`).toBeDefined();
      if (!spec) {
        continue;
      }

      const url = materializePath(route.path, spec, vars);

      if (spec.policy === "public") {
        const unauthRes = await sendRouteRequest(instance, route.method, url, {
          body: spec.body
        });
        expect(
          unauthRes.status,
          `Public route ${route.key} unexpectedly returned 401`
        ).not.toBe(401);
        expect(
          unauthRes.status,
          `Public route ${route.key} unexpectedly returned 403`
        ).not.toBe(403);
        continue;
      }

      // 1. All protected routes (authenticated + owner) MUST reject unauthenticated callers with 401
      const unauthRes = await sendRouteRequest(instance, route.method, url, {
        body: spec.body
      });
      expect(
        unauthRes.status,
        `Protected route ${route.key} allowed unauthenticated request (got ${unauthRes.status})`
      ).toBe(401);
      const unauthBody = (await unauthRes.json()) as { error?: { code?: string } };
      expect(unauthBody.error?.code, `Expected UNAUTHORIZED for ${route.key}`).toBe(
        "UNAUTHORIZED"
      );

      // 2. Owner-only routes MUST reject active Member cookies with 403 OWNER_REQUIRED
      if (spec.policy === "owner") {
        const memberRes = await sendRouteRequest(instance, route.method, url, {
          cookie: memberCookie,
          body: spec.body
        });
        expect(
          memberRes.status,
          `Owner-only route ${route.key} did not reject Member with 403 (got ${memberRes.status})`
        ).toBe(403);
        const memberBody = (await memberRes.json()) as { error?: { code?: string } };
        expect(
          memberBody.error?.code,
          `Expected OWNER_REQUIRED for Member on ${route.key}`
        ).toBe("OWNER_REQUIRED");

        // Sanity: Owner cookie is not rejected by auth/ownership gates
        const ownerRes = await sendRouteRequest(instance, route.method, url, {
          cookie: ownerCookie,
          body: spec.body
        });
        expect(
          ownerRes.status,
          `Owner cookie rejected with 401 on ${route.key}`
        ).not.toBe(401);
        if (ownerRes.status === 403) {
          const ownerBody = (await ownerRes.json()) as { error?: { code?: string } };
          expect(
            ownerBody.error?.code,
            `Owner cookie rejected with OWNER_REQUIRED on ${route.key}`
          ).not.toBe("OWNER_REQUIRED");
        }
        continue;
      }

      // 3. Authenticated Member-allowed routes MUST NOT fail with 401 or 403 OWNER_REQUIRED
      const memberRes = await sendRouteRequest(instance, route.method, url, {
        cookie: memberCookie,
        body: spec.body
      });
      expect(
        memberRes.status,
        `Member cookie rejected with 401 on ${route.key}`
      ).not.toBe(401);
      if (memberRes.status === 403) {
        const memberBody = (await memberRes.json()) as { error?: { code?: string } };
        expect(
          memberBody.error?.code,
          `Member cookie rejected with OWNER_REQUIRED on ${route.key}`
        ).not.toBe("OWNER_REQUIRED");
      }
    }

    // 4. Verify GET /api/workspaces masks seat roster for Members and exposes it to Owner
    const memberWsRes = await instance.app.request("/api/workspaces", {
      headers: { cookie: memberCookie }
    });
    expect(memberWsRes.status).toBe(200);
    const memberWsBody = (await memberWsRes.json()) as { seats: unknown };
    expect(memberWsBody.seats).toBeNull();

    const ownerWsRes = await instance.app.request("/api/workspaces", {
      headers: { cookie: ownerCookie }
    });
    expect(ownerWsRes.status).toBe(200);
    const ownerWsBody = (await ownerWsRes.json()) as {
      seats: { seats: Array<{ email: string }> } | null;
    };
    expect(ownerWsBody.seats).not.toBeNull();
    expect(ownerWsBody.seats!.seats.length).toBeGreaterThanOrEqual(2);
  });
});
