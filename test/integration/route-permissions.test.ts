import { afterEach, describe, expect, it } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";

const ROUTES = [
  "DELETE /api/account",
  "DELETE /api/clips/:id",
  "DELETE /api/projects/:id",
  "DELETE /api/sources/:id",
  "DELETE /api/workspaces/:id",
  "DELETE /api/workspaces/:id/connections/:platform",
  "DELETE /api/workspaces/:id/presets/:presetId",
  "DELETE /api/workspaces/seats/:seatId",
  "GET /api/analytics/events",
  "GET /api/auth/me",
  "GET /api/billing/downgrade-preview",
  "GET /api/billing/summary",
  "GET /api/board",
  "GET /api/clips/:id",
  "GET /api/clips/:id/captions.vtt",
  "GET /api/clips/:id/download",
  "GET /api/clips/:id/publish-prepare",
  "GET /api/dev/outbox",
  "GET /api/health",
  "GET /api/jobs",
  "GET /api/jobs/:id",
  "GET /api/projects",
  "GET /api/projects/:id",
  "GET /api/projects/:id/clips",
  "GET /api/projects/:id/moments",
  "GET /api/projects/configure-context",
  "GET /api/public/config",
  "GET /api/sources/:id",
  "GET /api/sources/:id/export-capabilities",
  "GET /api/sources/:id/preview-media",
  "GET /api/sources/:id/reference-frame",
  "GET /api/sources/publisher-capability",
  "GET /api/workspaces",
  "GET /api/workspaces/:id",
  "GET /api/workspaces/:id/connections",
  "GET /api/workspaces/:id/presets",
  "GET /api/workspaces/seats",
  "PATCH /api/auth/preferences",
  "PATCH /api/clips/:id",
  "PATCH /api/clips/:id/approval",
  "PATCH /api/projects/:id/moments/:momentId",
  "PATCH /api/workspaces/:id",
  "PATCH /api/workspaces/:id/presets/:presetId",
  "POST /api/analytics/events",
  "POST /api/auth/accept-invite",
  "POST /api/auth/active-workspace",
  "POST /api/auth/bootstrap",
  "POST /api/billing/checkout",
  "POST /api/billing/seats",
  "POST /api/billing/topups",
  "POST /api/billing/upgrade-intent",
  "POST /api/clips/:id/publish",
  "POST /api/clips/:id/rerender",
  "POST /api/clips/:id/retry",
  "POST /api/jobs/waiting-game/hide",
  "POST /api/projects/:id/analyze",
  "POST /api/projects/:id/framing-preview",
  "POST /api/projects/:id/moments/:momentId/preview",
  "POST /api/projects/:id/moments/bulk",
  "POST /api/projects/:id/render",
  "POST /api/public/youtube-metadata",
  "POST /api/sources/upload",
  "POST /api/sources/upload-original",
  "POST /api/sources/youtube",
  "POST /api/sources/youtube/inspect",
  "POST /api/workspaces",
  "POST /api/workspaces/:id/auto-generate",
  "POST /api/workspaces/:id/connections",
  "POST /api/workspaces/:id/duplicate",
  "POST /api/workspaces/:id/presets",
  "POST /api/workspaces/:id/presets/:presetId/apply",
  "POST /api/workspaces/seats",
  "POST /api/workspaces/seats/:seatId/resend",
  "PUT /api/projects/:id/config"
] as const;

const PUBLIC_ROUTES = new Set([
  "GET /api/dev/outbox",
  "GET /api/health",
  "GET /api/public/config",
  "POST /api/public/youtube-metadata"
]);

const OWNER_ROUTES = new Set([
  "DELETE /api/workspaces/:id",
  "DELETE /api/workspaces/seats/:seatId",
  "GET /api/billing/downgrade-preview",
  "GET /api/billing/summary",
  "GET /api/workspaces/seats",
  "POST /api/billing/checkout",
  "POST /api/billing/seats",
  "POST /api/billing/topups",
  "POST /api/billing/upgrade-intent",
  "POST /api/workspaces/seats",
  "POST /api/workspaces/seats/:seatId/resend"
]);

function discoverRoutes(instance: AppInstance): string[] {
  return [
    ...new Set(
      instance.app.routes
        .filter(
          (route) =>
            route.method !== "ALL" && !(route.method === "GET" && route.path === "/*")
        )
        .map((route) => `${route.method} ${route.path}`)
    )
  ].sort();
}

function materializePath(path: string): string {
  return path.replace(/:([a-zA-Z0-9_]+)/g, "00000000-0000-0000-0000-000000000001");
}

describe("Route authorization & ownership contract suite", () => {
  let instance: AppInstance;

  afterEach(() => {
    instance?.close();
  });

  it("classifies every concrete route and keeps owner-only routes protected", () => {
    instance = createApp({ enableDevOutbox: true });

    const discovered = discoverRoutes(instance);
    expect(discovered).toEqual([...ROUTES].sort());

    const policyRoutes = new Set([...PUBLIC_ROUTES, ...OWNER_ROUTES]);
    expect([...policyRoutes].every((route) => discovered.includes(route))).toBe(true);

    for (const route of discovered) {
      const [method, path] = route.split(" ") as [string, string];
      const mustBeOwner =
        path.startsWith("/api/billing/") ||
        path === "/api/workspaces/seats" ||
        path.startsWith("/api/workspaces/seats/") ||
        (method === "DELETE" && path === "/api/workspaces/:id");
      expect(OWNER_ROUTES.has(route), `${route} owner-only classification`).toBe(mustBeOwner);
    }
  });

  it("rejects unauthenticated requests on every protected route", async () => {
    instance = createApp({ enableDevOutbox: true });

    for (const route of discoverRoutes(instance)) {
      const [method, path] = route.split(" ") as [string, string];
      const headers = new Headers();
      const init: RequestInit = { method, headers };
      if (method === "POST") {
        headers.set("content-type", "application/json");
        init.body =
          route === "POST /api/public/youtube-metadata"
            ? JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
            : "{}";
      }

      const response = await instance.app.request(materializePath(path), init);
      if (PUBLIC_ROUTES.has(route)) {
        expect(response.status, `${route} should be public`).not.toBe(401);
      } else {
        expect(response.status, `${route} should require authentication`).toBe(401);
      }
    }
  });
});
