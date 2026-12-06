import type { Context, Next } from "hono";
import {
  isOwnerActor,
  type AuthSessionDto,
  type OwnerActor
} from "../../shared/types.js";
import type { JwtVerifier, VerifiedJwtClaims } from "../adapters/ports.js";
import type { PgAuthService } from "../services/pg-auth.js";
import { AppError } from "../services/errors.js";

export interface AppVariables {
  authClaims: VerifiedJwtClaims;
  auth: AuthSessionDto;
}

export interface AuthMiddlewareDeps {
  jwtVerifier: JwtVerifier;
  pgAuth: PgAuthService | null;
}

export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

async function verifyBearerClaims(
  jwtVerifier: JwtVerifier,
  authorizationHeader: string | undefined
): Promise<VerifiedJwtClaims> {
  const token = extractBearerToken(authorizationHeader);
  if (!token) {
    throw new AppError(401, "UNAUTHORIZED", "Sign in to continue.");
  }

  try {
    return await jwtVerifier.verify(token);
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError(401, "UNAUTHORIZED", "Invalid or expired authentication token.");
  }
}

/**
 * Verifies the Bearer JWT without requiring an existing `accounts` or `account_seats` row.
 * Used by `POST /api/auth/bootstrap` to lazily provision the Account on first login.
 */
export function createJwtAuthMiddleware(jwtVerifier: JwtVerifier) {
  return async (c: Context<{ Variables: AppVariables }>, next: Next) => {
    const claims = await verifyBearerClaims(jwtVerifier, c.req.header("authorization"));
    c.set("authClaims", claims);
    await next();
  };
}

/**
 * Verifies the Bearer JWT locally against JWKS and resolves the Actor (Account Owner
 * or active Member) from Postgres on every request.
 */
export function createAuthMiddleware(deps: AuthMiddlewareDeps) {
  return async (c: Context<{ Variables: AppVariables }>, next: Next) => {
    const claims = await verifyBearerClaims(
      deps.jwtVerifier,
      c.req.header("authorization")
    );
    if (!deps.pgAuth) {
      throw new AppError(500, "INTERNAL_ERROR", "Postgres auth service is not configured.");
    }

    const auth = await deps.pgAuth.resolveActorByAuthUserId(claims.authUserId);
    if (!auth) {
      throw new AppError(
        401,
        "UNAUTHORIZED",
        "Account is not provisioned. Complete sign-in bootstrap to continue."
      );
    }

    c.set("authClaims", claims);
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
