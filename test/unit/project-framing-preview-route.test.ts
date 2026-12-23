import { describe, expect, it, vi } from "vitest";
import { createProjectRoutes } from "../../src/server/routes/projects.js";
import type { SourceService } from "../../src/server/services/source.js";
import type { AnalysisService } from "../../src/server/services/analysis.js";
import type { RenderService } from "../../src/server/services/render.js";
import type { AuthMiddlewareDeps } from "../../src/server/routes/middleware.js";
import { AppError } from "../../src/server/services/errors.js";
import { Hono } from "hono";

vi.mock("../../src/server/routes/middleware.js", () => ({
  createAuthMiddleware: () => async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
    c.set("auth", { user: { id: "account" }, activeWorkspace: { id: "workspace" } });
    await next();
  }
}));

function harness(workspaceId = "workspace") {
  const project = { id: "project", workspaceId, sourceId: "source", status: "configuring" };
  const source = { id: "source", durationSec: 200, status: "ready" };
  const getProjectAndSource = vi.fn(async () => ({ project, source }));
  const previewSourceWindow = vi.fn(async () => Uint8Array.from([1, 2, 3]));
  const app = new Hono();
  app.onError((error, c) => error instanceof AppError ? c.json({ error: error.message }, error.status as 400 | 404 | 409) : c.json({ error: error.message }, 500));
  app.route("/projects", createProjectRoutes({} as AuthMiddlewareDeps,
    { getProjectAndSource } as unknown as SourceService, {} as AnalysisService,
    { previewSourceWindow } as unknown as RenderService));
  const post = (body: unknown) => app.request("/projects/project/framing-preview", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  });
  return { post, getProjectAndSource, previewSourceWindow, project, source };
}

describe("project framing preview route before analysis", () => {
  it("uses the owned source, limits the interval, and sends private preview bytes", async () => {
    const h = harness();
    const res = await h.post({ startSec: 190 });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(Uint8Array.from([1, 2, 3]));
    expect(h.getProjectAndSource).toHaveBeenCalledWith("project", "account");
    expect(h.previewSourceWindow).toHaveBeenCalledOnce();
    expect(h.previewSourceWindow).toHaveBeenCalledWith(expect.objectContaining({ project: h.project, source: h.source,
      userId: "account", startSec: 190, endSec: 200 }));
  });
  it("rejects invalid ranges and an inactive workspace before acquiring media", async () => {
    const h = harness();
    expect((await h.post({ startSec: -1 })).status).toBe(400);
    expect((await h.post({ startSec: 200 })).status).toBe(400);
    expect(h.previewSourceWindow).not.toHaveBeenCalled();
    const inactive = harness("other-workspace");
    expect((await inactive.post({ startSec: 0 })).status).toBe(404);
    expect(inactive.previewSourceWindow).not.toHaveBeenCalled();
  });
});
