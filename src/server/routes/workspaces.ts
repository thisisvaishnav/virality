import { Hono } from "hono";
import { z } from "zod";
import { ASPECT_RATIOS, CLIP_TYPES } from "../../shared/types.js";
import type { AuthService } from "../services/auth.js";
import { AppError } from "../services/errors.js";
import type { WorkspaceService } from "../services/workspace.js";
import { createAuthMiddleware, type AppVariables } from "./middleware.js";

const createWorkspaceBodySchema = z.object({
  name: z.string().trim().min(1, "Workspace name is required.").max(80),
  creatorName: z.string().trim().max(80).optional(),
  defaultClipType: z.enum(CLIP_TYPES).optional(),
  aspectRatio: z.enum(ASPECT_RATIOS).optional()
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
    return c.json(
      {
        workspaces,
        activeWorkspaceId: auth.activeWorkspace.id
      },
      200
    );
  });

  router.post("/", async (c) => {
    const auth = c.get("auth");
    const rawBody = await c.req.json().catch(() => null);
    const parsed = createWorkspaceBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid workspace creation payload.",
        parsed.error.flatten()
      );
    }

    const workspace = workspaceService.createWorkspace({
      userId: auth.user.id,
      name: parsed.data.name,
      creatorName: parsed.data.creatorName,
      defaultClipType: parsed.data.defaultClipType,
      aspectRatio: parsed.data.aspectRatio
    });

    return c.json({ workspace }, 201);
  });

  return router;
}
