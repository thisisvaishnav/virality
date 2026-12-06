import { Hono } from "hono";
import { z } from "zod";
import {
  ASPECT_RATIOS,
  CLIP_TYPES,
  DURATION_MODES,
  QUALITY_MODES
} from "../../shared/types.js";
import type { AuthService } from "../services/auth.js";
import { AppError } from "../services/errors.js";
import type { SourceService } from "../services/source.js";
import { createAuthMiddleware, type AppVariables } from "./middleware.js";

const updateConfigBodySchema = z.object({
  clipType: z.enum(CLIP_TYPES),
  durationMode: z.enum(DURATION_MODES),
  durationMinSec: z.number().int().optional(),
  durationMaxSec: z.number().int().optional(),
  aspectRatio: z.enum(ASPECT_RATIOS),
  language: z.string().min(1),
  qualityMode: z.enum(QUALITY_MODES).optional(),
  timeframeStartSec: z.number().min(0),
  timeframeEndSec: z.number().min(1),
  autoHook: z.boolean(),
  smartReframing: z.boolean(),
  aiMusic: z.boolean(),
  captionStyle: z.string().min(1),
  fontFamily: z.string().optional(),
  primaryColor: z.string().optional(),
  accentColor: z.string().optional(),
  splitScreenEnabled: z.boolean(),
  splitScreenPreset: z.string().nullable(),
  splitRatio: z.string().min(1),
  resumePending: z.boolean().optional()
});

function parseOptionalInt(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return undefined;
  }
  return Math.floor(parsed);
}

export function createProjectRoutes(
  authService: AuthService,
  sourceService: SourceService
): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireAuth = createAuthMiddleware(authService);

  router.use("*", requireAuth);

  router.get("/", (c) => {
    const auth = c.get("auth");
    const workspaceId = c.req.query("workspaceId");
    const projects = sourceService.listProjectsForUser(auth.user.id, workspaceId);
    return c.json({ projects }, 200);
  });

  router.get("/configure-context", (c) => {
    const auth = c.get("auth");
    const projectId = c.req.query("projectId") || undefined;
    const timeframeStartSec = parseOptionalInt(c.req.query("timeframeStartSec"));
    const timeframeEndSec = parseOptionalInt(c.req.query("timeframeEndSec"));
    const language = c.req.query("language") || undefined;
    const trackView = c.req.query("track") === "1";

    const context = sourceService.getConfigureContext({
      userId: auth.user.id,
      activeWorkspaceId: auth.activeWorkspace.id,
      projectId,
      timeframeStartSec,
      timeframeEndSec,
      language,
      trackView
    });

    return c.json(context, 200);
  });

  router.get("/:id", (c) => {
    const auth = c.get("auth");
    const projectId = c.req.param("id");
    const details = sourceService.getProjectDetails(projectId, auth.user.id);
    return c.json(details, 200);
  });

  router.put("/:id/config", async (c) => {
    const auth = c.get("auth");
    const sessionId = c.get("sessionId");
    const projectId = c.req.param("id");
    const rawBody = await c.req.json().catch(() => null);
    const parsed = updateConfigBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid project configuration payload.",
        parsed.error.flatten()
      );
    }

    const updated = sourceService.updateProjectConfig({
      projectId,
      userId: auth.user.id,
      patch: parsed.data
    });

    if (parsed.data.resumePending) {
      authService.clearPendingSource(sessionId);
    }

    return c.json(updated, 200);
  });

  return router;
}
