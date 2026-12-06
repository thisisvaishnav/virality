import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { AppError } from "../services/errors.js";
import type {
  AuthAdminPort,
  AuthAdminUser,
  InviteAuthUserInput,
  JwtVerifier,
  VerifiedJwtClaims
} from "./ports.js";

export interface SupabaseJwksJwtVerifierOptions {
  jwksUrl: string;
  issuer?: string;
  audience?: string;
  cooldownDurationMs?: number;
  cacheMaxAgeMs?: number;
}

/**
 * Verifies Supabase Auth ES256 Bearer JWTs locally against Supabase's JWKS
 * endpoint with in-memory key caching.
 */
export class SupabaseJwksJwtVerifier implements JwtVerifier {
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;
  private readonly issuer?: string;
  private readonly audience?: string;

  constructor(options: SupabaseJwksJwtVerifierOptions) {
    this.jwks = createRemoteJWKSet(new URL(options.jwksUrl), {
      cooldownDuration: options.cooldownDurationMs ?? 30_000,
      cacheMaxAge: options.cacheMaxAgeMs ?? 600_000
    });
    this.issuer = options.issuer;
    this.audience = options.audience;
  }

  async verify(token: string): Promise<VerifiedJwtClaims> {
    const trimmed = token.trim();
    if (!trimmed) {
      throw new Error("Missing JWT token.");
    }

    const { payload } = await jwtVerify(trimmed, this.jwks, {
      algorithms: ["ES256"],
      ...(this.issuer ? { issuer: this.issuer } : {}),
      ...(this.audience ? { audience: this.audience } : {})
    });

    return extractVerifiedClaims(payload);
  }
}

function extractVerifiedClaims(payload: JWTPayload): VerifiedJwtClaims {
  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!sub) {
    throw new Error("JWT missing subject claim.");
  }

  // Reject anon or non-authenticated role tokens.
  const role = (payload as Record<string, unknown>).role;
  if (role !== undefined && role !== "authenticated") {
    throw new Error("JWT role is not authenticated.");
  }

  const rawEmail = (payload as Record<string, unknown>).email;
  const email =
    typeof rawEmail === "string" && rawEmail.trim().length > 0
      ? rawEmail.trim().toLowerCase()
      : null;

  return {
    authUserId: sub,
    email,
    emailVerified: true
  };
}

/** Creates a `SupabaseJwksJwtVerifier` targeting `<supabaseUrl>/auth/v1`. */
export function createSupabaseJwtVerifier(supabaseUrl: string): SupabaseJwksJwtVerifier {
  const normalizedBase = supabaseUrl.trim().replace(/\/+$/, "");
  return new SupabaseJwksJwtVerifier({
    jwksUrl: `${normalizedBase}/auth/v1/.well-known/jwks.json`,
    issuer: `${normalizedBase}/auth/v1`,
    audience: "authenticated"
  });
}

function toAuthAdminUser(user: User): AuthAdminUser {
  return {
    id: user.id,
    email: (user.email ?? "").trim().toLowerCase(),
    emailConfirmedAt: user.email_confirmed_at ?? null,
    invitedAt: user.invited_at ?? null,
    createdAt: user.created_at
  };
}

function isNotFoundAuthError(error: { status?: number; message?: string }): boolean {
  if (error.status === 404) {
    return true;
  }
  const msg = (error.message ?? "").toLowerCase();
  return msg.includes("not found") || msg.includes("user_not_found");
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Server-only Supabase Auth Admin adapter backed by `SUPABASE_SECRET_KEY`.
 */
export class SupabaseAuthAdminAdapter implements AuthAdminPort {
  private readonly client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseSecretKey: string) {
    const normalizedBase = supabaseUrl.trim().replace(/\/+$/, "");
    const secret = supabaseSecretKey.trim();
    if (!normalizedBase || !secret) {
      throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY are required for AuthAdminPort.");
    }
    this.client = createClient(normalizedBase, secret, {
      auth: {
        autoRefreshToken: false,
        persistSession: false
      }
    });
  }

  async getUserById(authUserId: string): Promise<AuthAdminUser | null> {
    if (!UUID_REGEX.test(authUserId)) {
      return null;
    }
    const { data, error } = await this.client.auth.admin.getUserById(authUserId);
    if (error) {
      if (isNotFoundAuthError(error)) {
        return null;
      }
      throw new AppError(502, "AUTH_ADMIN_ERROR", error.message);
    }
    return data.user ? toAuthAdminUser(data.user) : null;
  }

  async findUserByEmail(email: string): Promise<AuthAdminUser | null> {
    const normalized = email.trim().toLowerCase();
    const perPage = 1000;
    for (let page = 1; page <= 20; page++) {
      const { data, error } = await this.client.auth.admin.listUsers({ page, perPage });
      if (error) {
        throw new AppError(502, "AUTH_ADMIN_ERROR", error.message);
      }
      const match = data.users.find(
        (u) => (u.email ?? "").trim().toLowerCase() === normalized
      );
      if (match) {
        return toAuthAdminUser(match);
      }
      if (data.users.length < perPage) {
        break;
      }
    }
    return null;
  }

  async inviteUserByEmail(input: InviteAuthUserInput): Promise<AuthAdminUser> {
    const normalized = input.email.trim().toLowerCase();
    const { data, error } = await this.client.auth.admin.inviteUserByEmail(normalized, {
      ...(input.redirectTo ? { redirectTo: input.redirectTo } : {}),
      ...(input.data ? { data: input.data } : {})
    });
    if (error || !data.user) {
      throw new AppError(
        error?.status === 422 ? 409 : 502,
        error?.status === 422 ? "EMAIL_OR_SEAT_UNAVAILABLE" : "AUTH_ADMIN_ERROR",
        error?.message ?? "Failed to invite user via Supabase Auth."
      );
    }
    return toAuthAdminUser(data.user);
  }

  async deleteUser(authUserId: string): Promise<void> {
    if (!UUID_REGEX.test(authUserId)) {
      return;
    }
    const { error } = await this.client.auth.admin.deleteUser(authUserId);
    if (error && !isNotFoundAuthError(error)) {
      throw new AppError(502, "AUTH_ADMIN_ERROR", error.message);
    }
  }
}
