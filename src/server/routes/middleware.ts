import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import {
  isOwnerActor,
  type AuthSessionDto,
  type OwnerActor
} from "../../shared/types.js";
import type { AuthService } from "../services/auth.js";
import { AppError } from "../services/errors.js";

export const SESSION_COOKIE_NAME = "virality_session";

export interface AppVariables {
  sessionId: string;
  auth: AuthSessionDto;
}

export function createAuthMiddleware(authService: AuthService) {
  return async (c: Context<{ Variables: AppVariables }>, next: Next) => {
    const sessionId = getCookie(c, SESSION_COOKIE_NAME);
    if (!sessionId) {
      throw new AppError(401, "UNAUTHORIZED", "Sign in and verify your email to continue.");
    }
    const auth = authService.getSession(sessionId);
    if (!auth) {
      throw new AppError(401, "UNAUTHORIZED", "Your session has expired. Please sign in.");
    }
    c.set("sessionId", sessionId);
    c.set("auth", auth);
    await next();
  };
}

/**
 * Extracts and verifies the Account Owner actor from Hono context, rejecting
 * unauthenticated callers with 401 and active Member seats with 403 OWNER_REQUIRED.
 */
export function getOwnerActor(c: Context<{ Variables: AppVariables }>): OwnerActor {
  const auth = c.get("auth");
  if (!auth) {
    throw new AppError(401, "UNAUTHORIZED", "Sign in and verify your email to continue.");
  }
  if (!isOwnerActor(auth.actor)) {
    throw new AppError(
      403,
      "OWNER_REQUIRED",
      "Only the account owner can perform this action."
    );
  }
  return auth.actor;
}

export function requireOwner() {
  return async (c: Context<{ Variables: AppVariables }>, next: Next) => {
    getOwnerActor(c);
    await next();
  };
}
