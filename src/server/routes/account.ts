import { Hono } from "hono";
import { z } from "zod";
import { AppError } from "../services/errors.js";
import {
  createAuthMiddleware,
  requireOwner,
  type AppVariables,
  type AuthMiddlewareDeps
} from "./middleware.js";

const deleteAccountBodySchema = z
  .object({
    confirmation: z.string().trim().optional()
  })
  .optional();

export function createAccountRoutes(
  authDeps: AuthMiddlewareDeps
): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireAuth = createAuthMiddleware(authDeps);

  router.use("*", requireAuth, requireOwner());

  router.delete("/", async (c) => {
    if (!authDeps.pgAuth) {
      throw new AppError(500, "INTERNAL_ERROR", "Postgres auth service is not configured.");
    }

    const rawText = await c.req.text();
    if (rawText.trim().length > 0) {
      let jsonBody: unknown;
      try {
        jsonBody = JSON.parse(rawText);
      } catch {
        throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
      }
      const validation = deleteAccountBodySchema.safeParse(jsonBody);
      if (!validation.success) {
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "Invalid account deletion payload.",
          validation.error.flatten()
        );
      }
      const parsed = validation.data;
      if (
        parsed?.confirmation !== undefined &&
        parsed.confirmation.toUpperCase() !== "DELETE"
      ) {
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          'Type "DELETE" to confirm permanent account deletion.'
        );
      }
    }

    const auth = c.get("auth");
    const result = await authDeps.pgAuth.deleteAccount(auth.user.id);
    return c.json(
      {
        ok: true,
        deleted: true,
        accountId: result.deletedAccountId,
        deletedAuthUsersCount: result.deletedAuthUserIds.length
      },
      200
    );
  });

  return router;
}
