import { Hono } from "hono";
import { z } from "zod";
import type { AnalyticsService } from "../services/analytics.js";
import type { AuthService } from "../services/auth.js";
import { AppError } from "../services/errors.js";
import { createAuthMiddleware, type AppVariables } from "./middleware.js";

const trackEventBodySchema = z.object({
  eventName: z.enum(["upgrade_clicked"]),
  projectId: z.string().min(1).optional(),
  properties: z.record(z.string(), z.unknown()).optional()
});

export function createAnalyticsRoutes(
  authService: AuthService,
  analyticsService: AnalyticsService
): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireAuth = createAuthMiddleware(authService);

  router.use("*", requireAuth);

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
