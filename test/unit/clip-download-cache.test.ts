import { describe, expect, it, vi } from "vitest";
import type { PgAuthService } from "../../src/server/services/pg-auth.js";
import type { RenderService } from "../../src/server/services/render.js";
import { createClipRoutes } from "../../src/server/routes/clips.js";

function createRoutes() {
  const pgAuth = {
    resolveActorByAuthUserId: vi.fn(async () => ({ user: { id: "member-id" } }))
  } as unknown as PgAuthService;
  const getClipDownload = vi.fn(async () => ({
    clip: { id: "clip-id", resolution: "1080p", watermarked: false, cropOffsetX: 0 },
    mediaBytes: new Uint8Array([0, 1, 2])
  }));
  const getClipCaptions = vi.fn(async () => "WEBVTT\n");
  const renderService = { getClipDownload, getClipCaptions } as unknown as RenderService;
  return {
    routes: createClipRoutes({ pgAuth,
      jwtVerifier: { verify: async () => ({ authUserId: "member-sub", email: null, emailVerified: true }) }
    }, renderService),
    getClipDownload,
    getClipCaptions
  };
}

describe("Private clip media cache policy", () => {
  it.each([
    { path: "/clip-id/download", disposition: "attachment" },
    { path: "/clip-id/download?inline=1", disposition: "inline" }
  ])("disables caching for MP4 responses ($disposition)", async ({ path, disposition }) => {
    const { routes, getClipDownload } = createRoutes();
    const res = await routes.request(path, { headers: { Authorization: "Bearer fixture" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-disposition")).toBe(`${disposition}; filename="virality-clip-clip-id-1080p.mp4"`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([0, 1, 2]));
    expect(getClipDownload).toHaveBeenCalledWith("clip-id", "member-id", expect.anything());
  });

  it("disables caching for the signed-in member's VTT response", async () => {
    const { routes, getClipCaptions } = createRoutes();
    const res = await routes.request("/clip-id/captions.vtt", { headers: { Authorization: "Bearer fixture" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-type")).toBe("text/vtt; charset=utf-8");
    expect(await res.text()).toBe("WEBVTT\n");
    expect(getClipCaptions).toHaveBeenCalledWith("clip-id", "member-id");
  });
});
