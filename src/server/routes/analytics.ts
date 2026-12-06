import { Hono } from "hono";
import { z } from "zod";
import { ALL_ANALYTICS_EVENT_NAMES } from "../../shared/types.js";
import type { AnalyticsService } from "../services/analytics.js";
import type { AuthService } from "../services/auth.js";
import { AppError } from "../services/errors.js";
import { createAuthMiddleware, type AppVariables } from "./middleware.js";

const trackEventBodySchema = z.object({
  eventName: z.enum(["upgrade_clicked", "publish_clicked", "first_strong_moment_seen"]),
  projectId: z.string().min(1).optional(),
  properties: z.record(z.string(), z.unknown()).optional()
});

const listEventsQuerySchema = z.object({
  projectId: z.string().min(1).optional(),
  eventName: z.enum(ALL_ANALYTICS_EVENT_NAMES).optional()
});

export function createAnalyticsRoutes(
  authService: AuthService,
  analyticsService: AnalyticsService
): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireAuth = createAuthMiddleware(authService);

  router.use("*", requireAuth);

  router.get("/events", (c) => {
    const auth = c.get("auth");
    const rawProjectId = c.req.query("projectId")?.trim() || undefined;
    const rawEventName = c.req.query("eventName")?.trim() || undefined;
    const parsed = listEventsQuerySchema.safeParse({
      projectId: rawProjectId,
      eventName: rawEventName
    });
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid analytics query filter.",
        parsed.error.flatten()
      );
    }

    const result = analyticsService.listEventsForUser({
      userId: auth.user.id,
      projectId: parsed.data.projectId,
      eventName: parsed.data.eventName
    });

    return c.json(result, 200);
  });

  router.post("/events", async (c) => {
    const auth = c.get("auth");
    const rawBody = await c.req.json().catch(() => null);
    const parsed = trackEventBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid analytics event payload.",
        parsed.error.flatten()
      );
    }

    analyticsService.track({
      userId: auth.user.id,
      workspaceId: auth.activeWorkspace.id,
      projectId: parsed.data.projectId ?? null,
      eventName: parsed.data.eventName,
      properties: parsed.data.properties
    });

    return c.json({ ok: true }, 201);
  });

  return router;
}
