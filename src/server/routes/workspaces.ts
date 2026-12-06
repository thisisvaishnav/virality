import { Hono } from "hono";
import { z } from "zod";
import {
  ASPECT_RATIOS,
  CLIP_TYPES,
  DURATION_MODES,
  QUALITY_MODES,
  SOCIAL_PLATFORMS
} from "../../shared/types.js";
import type { AuthService } from "../services/auth.js";
import {
  postingScheduleSchema,
  workspacePresetConfigSchema,
  type WorkspaceService
} from "../services/workspace.js";
import { parseJsonBody } from "./http.js";
import { createAuthMiddleware, type AppVariables } from "./middleware.js";

const workspacePayloadSchema = z.object({
  name: z.string().trim().min(1, "Workspace name is required.").max(80),
  creatorName: z.string().trim().max(80).optional(),
  captionStyle: z.string().trim().min(1).max(64).optional(),
  fontFamily: z.string().trim().min(1).max(64).optional(),
  primaryColor: z.string().trim().min(1).max(32).optional(),
  accentColor: z.string().trim().min(1).max(32).optional(),
  logoUrl: z.string().trim().max(512).nullable().optional(),
  watermarkEnabled: z.boolean().optional(),
  defaultClipType: z.enum(CLIP_TYPES).optional(),
  aspectRatio: z.enum(ASPECT_RATIOS).optional(),
  durationMode: z.enum(DURATION_MODES).optional(),
  durationMinSec: z.number().int().min(5).max(180).optional(),
  durationMaxSec: z.number().int().min(5).max(180).optional(),
  language: z.string().trim().min(1).max(16).optional(),
  qualityMode: z.enum(QUALITY_MODES).optional(),
  autoHook: z.boolean().optional(),
  smartReframing: z.boolean().optional(),
  aiMusic: z.boolean().optional(),
  splitScreenEnabled: z.boolean().optional(),
  splitScreenPreset: z.string().trim().nullable().optional(),
  splitRatio: z.string().trim().min(1).max(16).optional(),
  postingSchedule: postingScheduleSchema.nullable().optional(),
  activate: z.boolean().optional()
});

const workspacePatchSchema = workspacePayloadSchema.partial().omit({ activate: true });

const duplicateBodySchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    creatorName: z.string().trim().max(80).optional()
  })
  .optional();

const createPresetSchema = z.object({
  name: z.string().trim().min(1, "Preset name is required.").max(80),
  config: workspacePresetConfigSchema.partial().optional()
});

const updatePresetSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  config: workspacePresetConfigSchema.partial().optional()
});

const connectSocialSchema = z.object({
  platform: z.enum(SOCIAL_PLATFORMS),
  accountLabel: z.string().trim().min(1).max(80).optional(),
  handle: z.string().trim().min(1).max(80).optional()
});

const addSeatSchema = z.object({
  email: z.string().trim().email("Enter a valid team member email."),
  name: z.string().trim().max(80).optional()
});

export function createWorkspaceRoutes(
  authService: AuthService,
  workspaceService: WorkspaceService
): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireAuth = createAuthMiddleware(authService);

  router.use("*", requireAuth);

  router.get("/", (c) => {
    const auth = c.get("auth");
    const workspaces = workspaceService.listForUser(auth.user.id);
    const overviews = workspaceService.listOverviewsForUser(auth.user.id);
    const limits = workspaceService.getLimitsForUser(auth.user.id);
    const seats = workspaceService.getSeatSummary(auth.user.id);
    return c.json(
      {
        workspaces,
        activeWorkspaceId: auth.activeWorkspace.id,
        overviews,
        limits,
        seats
      },
      200
    );
  });

  router.post("/", async (c) => {
    const auth = c.get("auth");
    const sessionId = c.get("sessionId");
    const body = await parseJsonBody(c.req.raw, workspacePayloadSchema);
    const { activate, ...input } = body;
    const workspace = workspaceService.createWorkspace(auth.user.id, input);
    if (activate) {
      authService.setActiveWorkspace(sessionId, auth.user.id, workspace.id);
    }
    const overview = workspaceService.getOverview(auth.user.id, workspace.id);
    return c.json({ workspace, overview }, 201);
  });

  // Seat management endpoints (registered before /:id to avoid path collision)
  router.get("/seats", (c) => {
    const auth = c.get("auth");
    const summary = workspaceService.getSeatSummary(auth.user.id);
    return c.json(summary, 200);
  });

  router.post("/seats", async (c) => {
    const auth = c.get("auth");
    const body = await parseJsonBody(c.req.raw, addSeatSchema);
    const result = workspaceService.addTeamSeat(auth.user.id, body);
    return c.json(result, 201);
  });

  router.delete("/seats/:seatId", (c) => {
    const auth = c.get("auth");
    const summary = workspaceService.removeTeamSeat(auth.user.id, c.req.param("seatId"));
    return c.json({ ok: true, summary }, 200);
  });

  router.get("/:id", (c) => {
    const auth = c.get("auth");
    const overview = workspaceService.getOverview(auth.user.id, c.req.param("id"));
    return c.json(overview, 200);
  });

  router.patch("/:id", async (c) => {
    const auth = c.get("auth");
    const body = await parseJsonBody(c.req.raw, workspacePatchSchema);
    const workspace = workspaceService.updateWorkspace(
      auth.user.id,
      c.req.param("id"),
      body
    );
    return c.json({ workspace }, 200);
  });

  router.delete("/:id", (c) => {
    const auth = c.get("auth");
    const { fallbackWorkspaceId } = workspaceService.deleteWorkspace(
      auth.user.id,
      c.req.param("id")
    );
    return c.json({ ok: true, activeWorkspaceId: fallbackWorkspaceId }, 200);
  });

  router.post("/:id/duplicate", async (c) => {
    const auth = c.get("auth");
    const rawBody = await c.req.json().catch(() => undefined);
    const parsed = duplicateBodySchema.parse(rawBody);
    const overview = workspaceService.duplicateWorkspace(
      auth.user.id,
      c.req.param("id"),
      parsed
    );
    return c.json(overview, 201);
  });

  router.get("/:id/presets", (c) => {
    const auth = c.get("auth");
    const presets = workspaceService.listPresets(auth.user.id, c.req.param("id"));
    return c.json({ presets }, 200);
  });

  router.post("/:id/presets", async (c) => {
    const auth = c.get("auth");
    const body = await parseJsonBody(c.req.raw, createPresetSchema);
    const preset = workspaceService.createPreset(auth.user.id, c.req.param("id"), body);
    return c.json({ preset }, 201);
  });

  router.patch("/:id/presets/:presetId", async (c) => {
    const auth = c.get("auth");
    const body = await parseJsonBody(c.req.raw, updatePresetSchema);
    const preset = workspaceService.updatePreset(
      auth.user.id,
      c.req.param("id"),
      c.req.param("presetId"),
      body
    );
    return c.json({ preset }, 200);
  });

  router.post("/:id/presets/:presetId/apply", (c) => {
    const auth = c.get("auth");
    const result = workspaceService.applyPreset(
      auth.user.id,
      c.req.param("id"),
      c.req.param("presetId")
    );
    return c.json(result, 200);
  });

  router.delete("/:id/presets/:presetId", (c) => {
    const auth = c.get("auth");
    workspaceService.deletePreset(
      auth.user.id,
      c.req.param("id"),
      c.req.param("presetId")
    );
    return c.json({ ok: true }, 200);
  });

  router.get("/:id/connections", (c) => {
    const auth = c.get("auth");
    const socialConnections = workspaceService.listSocialConnections(
      auth.user.id,
      c.req.param("id")
    );
    return c.json({ socialConnections }, 200);
  });

  router.post("/:id/connections", async (c) => {
    const auth = c.get("auth");
    const body = await parseJsonBody(c.req.raw, connectSocialSchema);
    const connection = await workspaceService.connectSocialDestination(
      auth.user.id,
      c.req.param("id"),
      body
    );
    return c.json({ connection }, 201);
  });

  router.delete("/:id/connections/:platform", (c) => {
    const auth = c.get("auth");
    const platform = z.enum(SOCIAL_PLATFORMS).parse(c.req.param("platform"));
    workspaceService.disconnectSocialDestination(
      auth.user.id,
      c.req.param("id"),
      platform
    );
    return c.json({ ok: true }, 200);
  });

  return router;
}
