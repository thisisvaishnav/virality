import { Hono } from "hono";
import { z } from "zod";
import { AppError } from "../services/errors.js";
import { extractRequestFingerprint } from "../services/trial.js";
import { parseJsonBody } from "./http.js";
import {
  createAuthMiddleware,
  createJwtAuthMiddleware,
  type AppVariables,
  type AuthMiddlewareDeps
} from "./middleware.js";

const pendingSourceMetaSchema = z.object({
  videoId: z.string().optional(),
  title: z.string().optional(),
  thumbnailUrl: z.string().optional(),
  durationSec: z.number().nonnegative().optional(),
  requiredMinutes: z.number().nonnegative().optional()
});

const bootstrapBodySchema = z
  .object({
    pendingSource: z
      .object({
        url: z.string().trim().min(1).max(2048),
        meta: pendingSourceMetaSchema.nullable().optional()
      })
      .nullable()
      .optional()
  })
  .optional();

const activeWorkspaceBodySchema = z.object({
  workspaceId: z.string().min(1)
});

const preferencesBodySchema = z.object({
  hideWaitingGame: z.boolean()
});

const acceptInviteBodySchema = z
  .object({
    expectedEmail: z.string().trim().email().optional(),
    seatId: z.string().trim().min(1).optional()
  })
  .optional();

export function createAuthRoutes(
  authDeps: AuthMiddlewareDeps
): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireJwt = createJwtAuthMiddleware(authDeps.jwtVerifier);
  const requireAuth = createAuthMiddleware(authDeps);

  router.post("/accept-invite", requireJwt, async (c) => {
    if (!authDeps.pgAuth) {
      throw new AppError(500, "INTERNAL_ERROR", "Postgres auth service is not configured.");
    }

    const rawText = await c.req.text();
    let expectedEmail: string | null = null;
    let seatId: string | null = null;
    if (rawText.trim().length > 0) {
      let jsonBody: unknown;
      try {
        jsonBody = JSON.parse(rawText);
      } catch {
        throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
      }
      const validation = acceptInviteBodySchema.safeParse(jsonBody);
      if (!validation.success) {
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "Invalid invite acceptance payload.",
          validation.error.flatten()
        );
      }
      const parsed = validation.data;
      expectedEmail = parsed?.expectedEmail ?? null;
      seatId = parsed?.seatId ?? null;
    }

    const session = await authDeps.pgAuth.acceptSeatInvite({
      claims: c.get("authClaims"),
      expectedEmail,
      seatId
    });
    return c.json(session, 200);
  });

  router.post("/bootstrap", requireJwt, async (c) => {
    if (!authDeps.pgAuth) {
      throw new AppError(500, "INTERNAL_ERROR", "Postgres auth service is not configured.");
    }

    const rawText = await c.req.text();
    let pendingSource = null;
    if (rawText.trim().length > 0) {
      let jsonBody: unknown;
      try {
        jsonBody = JSON.parse(rawText);
      } catch {
        throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON.");
      }
      const validation = bootstrapBodySchema.safeParse(jsonBody);
      if (!validation.success) {
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "Invalid bootstrap payload.",
          validation.error.flatten()
        );
      }
      const parsed = validation.data;
      if (parsed?.pendingSource) {
        pendingSource = {
          url: parsed.pendingSource.url,
          meta: parsed.pendingSource.meta ?? null
        };
      }
    }

    const fingerprint = extractRequestFingerprint((name) => c.req.header(name));
    const result = await authDeps.pgAuth.bootstrap({
      claims: c.get("authClaims"),
      pendingSource,
      fingerprint
    });

    return c.json(result, 200);
  });

  router.get("/me", requireAuth, (c) => {
    return c.json(c.get("auth"), 200);
  });

  router.post("/active-workspace", requireAuth, async (c) => {
    if (!authDeps.pgAuth) {
      throw new AppError(500, "INTERNAL_ERROR", "Postgres auth service is not configured.");
    }
    const body = await parseJsonBody(c.req.raw, activeWorkspaceBodySchema);
    const updated = await authDeps.pgAuth.setActiveWorkspace(
      c.get("auth").actor,
      body.workspaceId
    );
    return c.json(updated, 200);
  });

  router.patch("/preferences", requireAuth, async (c) => {
    if (!authDeps.pgAuth) {
      throw new AppError(500, "INTERNAL_ERROR", "Postgres auth service is not configured.");
    }
    const body = await parseJsonBody(c.req.raw, preferencesBodySchema);
    const auth = c.get("auth");
    const user = await authDeps.pgAuth.setHideWaitingGame(
      auth.user.id,
      body.hideWaitingGame,
      auth.actor.seatId
    );
    return c.json({ user }, 200);
  });

  return router;
}
