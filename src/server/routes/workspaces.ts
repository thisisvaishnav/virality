import { Hono } from "hono";
import type { AuthService } from "../services/auth.js";
import type { WorkspaceService } from "../services/workspace.js";
import { createAuthMiddleware, type AppVariables } from "./middleware.js";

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

  return router;
}
