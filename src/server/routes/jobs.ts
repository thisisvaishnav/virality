import { Hono } from "hono";
import { z } from "zod";
import { AppError } from "../services/errors.js";
import type { QueueService } from "../services/queue.js";
import { parseJsonBody } from "./http.js";
import {
  createAuthMiddleware,
  type AppVariables,
  type AuthMiddlewareDeps
} from "./middleware.js";

const hideWaitingGameBodySchema = z
  .object({
    hide: z.boolean().optional()
  })
  .optional();

export function createJobRoutes(
  authDeps: AuthMiddlewareDeps,
  queueService: QueueService
): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireAuth = createAuthMiddleware(authDeps);

  router.use("*", requireAuth);

  router.get("/", async (c) => {
    const auth = c.get("auth");
    const workspaceId = c.req.query("workspaceId") || undefined;
    const jobs = await queueService.listJobsForUser(auth.user.id, workspaceId);
    return c.json({ jobs }, 200);
  });

  router.post("/waiting-game/hide", async (c) => {
    const auth = c.get("auth");
    if (!authDeps.pgAuth) {
      throw new AppError(500, "INTERNAL_ERROR", "Postgres auth service is not configured.");
    }
    const rawBody = await c.req.text();
    let hide = true;
    if (rawBody.trim().length > 0) {
      const parsed = await parseJsonBody(
        new Request(c.req.url, { method: "POST", body: rawBody }),
        hideWaitingGameBodySchema
      );
      hide = parsed?.hide ?? true;
    }
    const user = await authDeps.pgAuth.setHideWaitingGame(
      auth.user.id,
      hide,
      auth.actor.seatId
    );
    return c.json({ user, hideWaitingGame: user.hideWaitingGame }, 200);
  });

  router.get("/:id", async (c) => {
    const auth = c.get("auth");
    const jobId = c.req.param("id");
    const status = await queueService.getJobStatus(jobId, auth.user.id, auth.actor.seatId);
    queueService.resumeQueuedWork(status.job);
    return c.json(status, 200);
  });

  return router;
}
