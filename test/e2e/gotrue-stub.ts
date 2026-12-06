import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, jwtVerify, SignJWT, type JWK } from "jose";
import type { Clock } from "../../src/server/adapters/ports.js";
import type { StubEmailAdapter } from "../../src/server/adapters/stubs.js";
import type { PgTestContext } from "../helpers/pg-test.js";

interface GoTrueStubUser {
  id: string;
  email: string;
  password: string | null;
  emailConfirmedAt: string | null;
  invitedAt: string | null;
  createdAt: string;
  updatedAt: string;
  appMetadata: {
    provider: string;
    providers: string[];
  };
  userMetadata: Record<string, unknown>;
}

interface PendingActionToken {
  type: "signup" | "invite" | "recovery";
  userId: string;
  email: string;
  redirectTo: string;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
}

interface PendingPkceCode {
  userId: string;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
}

interface OAuthUserConfig {
  email: string;
  name?: string;
}

export interface GoTrueStubHandle {
  app: Hono;
  setNextOAuthUser: (user: OAuthUserConfig) => void;
  getUserByEmail: (email: string) => GoTrueStubUser | null;
}

const KEY_ID = "virality-e2e-es256-1";

function toApiUser(user: GoTrueStubUser): Record<string, unknown> {
  return {
    id: user.id,
    aud: "authenticated",
    role: "authenticated",
    email: user.email,
    email_confirmed_at: user.emailConfirmedAt,
    confirmed_at: user.emailConfirmedAt,
    invited_at: user.invitedAt,
    created_at: user.createdAt,
    updated_at: user.updatedAt,
    app_metadata: user.appMetadata,
    user_metadata: user.userMetadata,
    identities: [
      {
        id: user.id,
        user_id: user.id,
        identity_id: user.id,
        provider: user.appMetadata.provider,
        identity_data: {
          sub: user.id,
          email: user.email
        },
        created_at: user.createdAt,
        updated_at: user.updatedAt
      }
    ],
    is_anonymous: false
  };
}

function goTrueError(
  c: { json: (body: unknown, status: number) => Response },
  status: number,
  errorCode: string,
  message: string
): Response {
  return c.json(
    {
      code: status,
      error_code: errorCode,
      msg: message,
      error: errorCode,
      error_description: message
    },
    status
  );
}

function verifyPkceChallenge(
  codeVerifier: string | undefined,
  codeChallenge: string | null,
  codeChallengeMethod: string | null
): boolean {
  if (!codeChallenge) {
    return true;
  }
  if (!codeVerifier) {
    return false;
  }
  const method = (codeChallengeMethod ?? "plain").toLowerCase();
  if (method === "s256") {
    const computed = createHash("sha256").update(codeVerifier).digest("base64url");
    return computed === codeChallenge;
  }
  return codeVerifier === codeChallenge;
}

function appendRedirectQueryParams(
  rawRedirectTo: string,
  params: Record<string, string>,
  fallbackOrigin: string
): string {
  let target: URL;
  try {
    target = new URL(rawRedirectTo, fallbackOrigin);
  } catch {
    target = new URL(fallbackOrigin);
  }
  for (const [key, value] of Object.entries(params)) {
    target.searchParams.set(key, value);
  }
  return target.toString();
}

function appendRedirectErrorHash(
  rawRedirectTo: string,
  error: string,
  description: string,
  fallbackOrigin: string
): string {
  let target: URL;
  try {
    target = new URL(rawRedirectTo, fallbackOrigin);
  } catch {
    target = new URL(fallbackOrigin);
  }
  const hashParams = new URLSearchParams({
    error,
    error_description: description
  });
  target.hash = hashParams.toString();
  return target.toString();
}

/**
 * Creates a test-only GoTrue `/auth/v1/*` stub router backed by ephemeral ES256 keys,
 * `auth.users` in Postgres, and `StubEmailAdapter.outbox` (`/api/dev/outbox`).
 */
export async function createGoTrueStub(options: {
  baseUrl: string;
  secretKey: string;
  pgCtx: PgTestContext;
  clock: Clock;
  email: StubEmailAdapter;
}): Promise<GoTrueStubHandle> {
  const { baseUrl, secretKey, pgCtx, clock, email } = options;
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const publicJwk: JWK = {
    ...(await exportJWK(publicKey)),
    kid: KEY_ID,
    alg: "ES256",
    use: "sig"
  };

  const usersById = new Map<string, GoTrueStubUser>();
  const actionTokens = new Map<string, PendingActionToken>();
  const otpTokens = new Map<string, { type: "invite" | "signup" | "recovery"; userId: string }>();
  const pkceCodes = new Map<string, PendingPkceCode>();
  const refreshTokens = new Map<string, string>();
  let nextOAuthUser: OAuthUserConfig = {
    email: "google.user.e2e@example.com",
    name: "Google Creator"
  };

  const findUserByEmail = (rawEmail: string): GoTrueStubUser | null => {
    const normalized = rawEmail.trim().toLowerCase();
    for (const user of usersById.values()) {
      if (user.email === normalized) {
        return user;
      }
    }
    return null;
  };

  const issueSessionPayload = async (user: GoTrueStubUser): Promise<Record<string, unknown>> => {
    const nowEpoch = Math.floor(Date.now() / 1000);
    const expiresIn = 3600;
    const accessToken = await new SignJWT({
      aud: "authenticated",
      role: "authenticated",
      email: user.email,
      app_metadata: user.appMetadata,
      user_metadata: user.userMetadata
    })
      .setProtectedHeader({ alg: "ES256", typ: "JWT", kid: KEY_ID })
      .setIssuer(`${baseUrl}/auth/v1`)
      .setSubject(user.id)
      .setIssuedAt(nowEpoch)
      .setExpirationTime(nowEpoch + expiresIn)
      .sign(privateKey);

    const refreshToken = `rt_${randomBytes(16).toString("hex")}`;
    refreshTokens.set(refreshToken, user.id);

    return {
      access_token: accessToken,
      token_type: "bearer",
      expires_in: expiresIn,
      expires_at: nowEpoch + expiresIn,
      refresh_token: refreshToken,
      user: toApiUser(user)
    };
  };

  const verifyBearerJwt = async (authHeader: string | undefined): Promise<GoTrueStubUser | null> => {
    const match = authHeader ? /^Bearer\s+(\S+)$/i.exec(authHeader.trim()) : null;
    const token = match?.[1];
    if (!token) {
      return null;
    }
    try {
      const { payload } = await jwtVerify(token, publicKey, {
        algorithms: ["ES256"],
        issuer: `${baseUrl}/auth/v1`,
        audience: "authenticated"
      });
      const sub = typeof payload.sub === "string" ? payload.sub : "";
      return usersById.get(sub) ?? null;
    } catch {
      return null;
    }
  };

  const isAdminAuthorized = (authHeader: string | undefined, apiKeyHeader: string | undefined): boolean => {
    const match = authHeader ? /^Bearer\s+(\S+)$/i.exec(authHeader.trim()) : null;
    return match?.[1] === secretKey || apiKeyHeader?.trim() === secretKey;
  };

  const toRelativeVerifyPath = (
    token: string,
    type: "signup" | "invite" | "recovery",
    redirectTo: string
  ): string => {
    const params = new URLSearchParams({
      token,
      type,
      redirect_to: redirectTo
    });
    return `/auth/v1/verify?${params.toString()}`;
  };

  const app = new Hono();

  app.get("/.well-known/jwks.json", (c) => {
    return c.json({ keys: [publicJwk] }, 200);
  });

  app.post("/signup", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      email?: string;
      password?: string;
      data?: Record<string, unknown>;
      code_challenge?: string;
      code_challenge_method?: string;
    };
    const normalizedEmail = body.email?.trim().toLowerCase() ?? "";
    const password = body.password ?? "";
    if (!normalizedEmail || !password) {
      return goTrueError(c, 400, "validation_failed", "Email and password are required.");
    }

    const existing = findUserByEmail(normalizedEmail);
    if (existing && existing.emailConfirmedAt !== null) {
      return goTrueError(c, 422, "user_already_exists", "User already registered");
    }

    const nowIso = clock.now().toISOString();
    const user: GoTrueStubUser = existing ?? {
      id: randomUUID(),
      email: normalizedEmail,
      password,
      emailConfirmedAt: null,
      invitedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      appMetadata: {
        provider: "email",
        providers: ["email"]
      },
      userMetadata: body.data ?? {}
    };
    user.password = password;
    user.updatedAt = nowIso;
    if (!existing) {
      await pgCtx.insertAuthUser(user.id, user.email);
      usersById.set(user.id, user);
    }

    const rawRedirectTo = c.req.query("redirect_to") ?? `${baseUrl}/auth/callback`;
    const token = randomBytes(16).toString("hex");
    actionTokens.set(token, {
      type: "signup",
      userId: user.id,
      email: user.email,
      redirectTo: rawRedirectTo,
      codeChallenge: body.code_challenge ?? null,
      codeChallengeMethod: body.code_challenge_method ?? null
    });

    await email.sendVerificationEmail({
      to: user.email,
      token,
      verifyUrl: toRelativeVerifyPath(token, "signup", rawRedirectTo),
      pendingSourceUrl: null
    });

    return c.json(toApiUser(user), 200);
  });

  app.post("/recover", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      email?: string;
      code_challenge?: string;
      code_challenge_method?: string;
    };
    const normalizedEmail = body.email?.trim().toLowerCase() ?? "";
    const rawRedirectTo = c.req.query("redirect_to") ?? `${baseUrl}/reset-password`;

    const user = normalizedEmail ? findUserByEmail(normalizedEmail) : null;
    if (user) {
      const token = randomBytes(16).toString("hex");
      actionTokens.set(token, {
        type: "recovery",
        userId: user.id,
        email: user.email,
        redirectTo: rawRedirectTo,
        codeChallenge: body.code_challenge ?? null,
        codeChallengeMethod: body.code_challenge_method ?? null
      });
      await email.sendPasswordResetEmail({
        to: user.email,
        token,
        resetUrl: toRelativeVerifyPath(token, "recovery", rawRedirectTo)
      });
    }

    return c.json({}, 200);
  });

  app.get("/authorize", async (c) => {
    const provider = c.req.query("provider") ?? "google";
    const redirectTo = c.req.query("redirect_to") ?? `${baseUrl}/auth/callback`;
    const codeChallenge = c.req.query("code_challenge") ?? null;
    const codeChallengeMethod = c.req.query("code_challenge_method") ?? null;

    const normalizedEmail = nextOAuthUser.email.trim().toLowerCase();
    const nowIso = clock.now().toISOString();
    let user = findUserByEmail(normalizedEmail);
    if (!user) {
      user = {
        id: randomUUID(),
        email: normalizedEmail,
        password: null,
        emailConfirmedAt: nowIso,
        invitedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        appMetadata: {
          provider,
          providers: [provider]
        },
        userMetadata: nextOAuthUser.name ? { full_name: nextOAuthUser.name } : {}
      };
      await pgCtx.insertAuthUser(user.id, user.email);
      usersById.set(user.id, user);
    } else {
      user.emailConfirmedAt = user.emailConfirmedAt ?? nowIso;
      user.appMetadata = {
        provider,
        providers: Array.from(new Set([...user.appMetadata.providers, provider]))
      };
      user.updatedAt = nowIso;
    }

    const authCode = randomUUID();
    pkceCodes.set(authCode, {
      userId: user.id,
      codeChallenge,
      codeChallengeMethod
    });

    const destination = appendRedirectQueryParams(redirectTo, { code: authCode }, baseUrl);
    return c.redirect(destination, 302);
  });

  app.get("/verify", async (c) => {
    const token = c.req.query("token") ?? "";
    const type = (c.req.query("type") ?? "signup") as "signup" | "invite" | "recovery";
    const fallbackRedirect =
      type === "invite"
        ? `${baseUrl}/accept-invite`
        : type === "recovery"
          ? `${baseUrl}/reset-password`
          : `${baseUrl}/auth/callback`;
    const requestedRedirect = c.req.query("redirect_to") ?? fallbackRedirect;

    const pending = actionTokens.get(token);
    if (!pending || pending.type !== type) {
      return c.redirect(
        appendRedirectErrorHash(
          requestedRedirect,
          "access_denied",
          "Link is invalid or has expired.",
          baseUrl
        ),
        302
      );
    }
    actionTokens.delete(token);

    const user = usersById.get(pending.userId);
    if (!user) {
      return c.redirect(
        appendRedirectErrorHash(
          pending.redirectTo,
          "access_denied",
          "Account not found.",
          baseUrl
        ),
        302
      );
    }

    user.emailConfirmedAt = user.emailConfirmedAt ?? clock.now().toISOString();
    user.updatedAt = clock.now().toISOString();

    if (pending.type === "invite") {
      const otpHash = randomBytes(16).toString("hex");
      otpTokens.set(otpHash, { type: "invite", userId: user.id });
      const destination = appendRedirectQueryParams(
        pending.redirectTo,
        { token_hash: otpHash, type: "invite" },
        baseUrl
      );
      return c.redirect(destination, 302);
    }

    const authCode = randomUUID();
    pkceCodes.set(authCode, {
      userId: user.id,
      codeChallenge: pending.codeChallenge,
      codeChallengeMethod: pending.codeChallengeMethod
    });
    const destination = appendRedirectQueryParams(
      pending.redirectTo,
      { code: authCode, type: pending.type },
      baseUrl
    );
    return c.redirect(destination, 302);
  });

  app.post("/verify", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      token_hash?: string;
      type?: string;
    };
    const tokenHash = body.token_hash?.trim() ?? "";
    const entry = otpTokens.get(tokenHash);
    if (!entry || (body.type && body.type !== entry.type)) {
      return goTrueError(c, 403, "otp_expired", "Token has expired or is invalid.");
    }
    otpTokens.delete(tokenHash);

    const user = usersById.get(entry.userId);
    if (!user) {
      return goTrueError(c, 404, "user_not_found", "User not found.");
    }
    user.emailConfirmedAt = user.emailConfirmedAt ?? clock.now().toISOString();
    user.updatedAt = clock.now().toISOString();

    return c.json(await issueSessionPayload(user), 200);
  });

  app.post("/token", async (c) => {
    const grantType = c.req.query("grant_type") ?? "";
    const body = (await c.req.json().catch(() => ({}))) as {
      email?: string;
      password?: string;
      auth_code?: string;
      code_verifier?: string;
      refresh_token?: string;
    };

    if (grantType === "pkce") {
      const authCode = body.auth_code?.trim() ?? "";
      const pkce = pkceCodes.get(authCode);
      if (!pkce) {
        return goTrueError(c, 400, "invalid_grant", "Invalid PKCE authorization code.");
      }
      pkceCodes.delete(authCode);

      if (!verifyPkceChallenge(body.code_verifier, pkce.codeChallenge, pkce.codeChallengeMethod)) {
        return goTrueError(c, 400, "invalid_grant", "PKCE code_verifier mismatch.");
      }

      const user = usersById.get(pkce.userId);
      if (!user) {
        return goTrueError(c, 404, "user_not_found", "User not found.");
      }
      user.emailConfirmedAt = user.emailConfirmedAt ?? clock.now().toISOString();
      return c.json(await issueSessionPayload(user), 200);
    }

    if (grantType === "password") {
      const normalizedEmail = body.email?.trim().toLowerCase() ?? "";
      const password = body.password ?? "";
      const user = normalizedEmail ? findUserByEmail(normalizedEmail) : null;
      if (!user || user.password !== password) {
        return goTrueError(c, 400, "invalid_credentials", "Invalid login credentials");
      }
      if (!user.emailConfirmedAt) {
        return goTrueError(c, 400, "email_not_confirmed", "Email not confirmed");
      }
      return c.json(await issueSessionPayload(user), 200);
    }

    if (grantType === "refresh_token") {
      const rt = body.refresh_token?.trim() ?? "";
      const userId = refreshTokens.get(rt);
      const user = userId ? usersById.get(userId) : null;
      if (!user) {
        return goTrueError(c, 400, "invalid_grant", "Invalid refresh token.");
      }
      refreshTokens.delete(rt);
      return c.json(await issueSessionPayload(user), 200);
    }

    return goTrueError(c, 400, "unsupported_grant_type", "Unsupported grant type.");
  });

  app.get("/user", async (c) => {
    const user = await verifyBearerJwt(c.req.header("authorization"));
    if (!user) {
      return goTrueError(c, 401, "bad_jwt", "Unauthorized.");
    }
    return c.json(toApiUser(user), 200);
  });

  app.put("/user", async (c) => {
    const user = await verifyBearerJwt(c.req.header("authorization"));
    if (!user) {
      return goTrueError(c, 401, "bad_jwt", "Unauthorized.");
    }
    const body = (await c.req.json().catch(() => ({}))) as {
      password?: string;
      data?: Record<string, unknown>;
    };
    if (typeof body.password === "string" && body.password.length > 0) {
      user.password = body.password;
    }
    if (body.data && typeof body.data === "object") {
      user.userMetadata = { ...user.userMetadata, ...body.data };
    }
    user.updatedAt = clock.now().toISOString();
    return c.json(toApiUser(user), 200);
  });

  app.post("/logout", (c) => {
    return c.body(null, 204);
  });

  app.post("/invite", async (c) => {
    if (!isAdminAuthorized(c.req.header("authorization"), c.req.header("apikey"))) {
      return goTrueError(c, 403, "not_admin", "User not allowed");
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      email?: string;
      data?: Record<string, unknown>;
    };
    const normalizedEmail = body.email?.trim().toLowerCase() ?? "";
    if (!normalizedEmail) {
      return goTrueError(c, 400, "validation_failed", "Email is required.");
    }

    const existing = findUserByEmail(normalizedEmail);
    if (existing && existing.emailConfirmedAt !== null) {
      return goTrueError(
        c,
        422,
        "email_exists",
        "A user with this email address has already been registered"
      );
    }

    const nowIso = clock.now().toISOString();
    const user: GoTrueStubUser = existing ?? {
      id: randomUUID(),
      email: normalizedEmail,
      password: null,
      emailConfirmedAt: null,
      invitedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
      appMetadata: {
        provider: "email",
        providers: ["email"]
      },
      userMetadata: body.data ?? {}
    };
    user.invitedAt = nowIso;
    user.updatedAt = nowIso;
    if (body.data) {
      user.userMetadata = { ...user.userMetadata, ...body.data };
    }
    if (!existing) {
      await pgCtx.insertAuthUser(user.id, user.email);
      usersById.set(user.id, user);
    }

    const redirectTo = c.req.query("redirect_to") ?? `${baseUrl}/accept-invite`;
    const token = randomBytes(16).toString("hex");
    actionTokens.set(token, {
      type: "invite",
      userId: user.id,
      email: user.email,
      redirectTo,
      codeChallenge: null,
      codeChallengeMethod: null
    });

    const memberName =
      typeof user.userMetadata.name === "string" && user.userMetadata.name.trim()
        ? user.userMetadata.name.trim()
        : normalizedEmail;
    const invitedByEmail =
      typeof user.userMetadata.invitedByEmail === "string" &&
      user.userMetadata.invitedByEmail.trim()
        ? user.userMetadata.invitedByEmail.trim()
        : "owner@virality.local";

    await email.sendTeamInviteEmail({
      to: user.email,
      token,
      inviteUrl: toRelativeVerifyPath(token, "invite", redirectTo),
      memberName,
      invitedByEmail,
      expiresAt: new Date(clock.now().getTime() + 7 * 86_400_000).toISOString()
    });

    return c.json(toApiUser(user), 200);
  });

  app.get("/admin/users", (c) => {
    if (!isAdminAuthorized(c.req.header("authorization"), c.req.header("apikey"))) {
      return goTrueError(c, 403, "not_admin", "User not allowed");
    }
    const list = Array.from(usersById.values()).map(toApiUser);
    return c.json({ users: list, aud: "authenticated", total: list.length }, 200);
  });

  app.get("/admin/users/:id", (c) => {
    if (!isAdminAuthorized(c.req.header("authorization"), c.req.header("apikey"))) {
      return goTrueError(c, 403, "not_admin", "User not allowed");
    }
    const user = usersById.get(c.req.param("id"));
    if (!user) {
      return goTrueError(c, 404, "user_not_found", "User not found");
    }
    return c.json(toApiUser(user), 200);
  });

  app.delete("/admin/users/:id", async (c) => {
    if (!isAdminAuthorized(c.req.header("authorization"), c.req.header("apikey"))) {
      return goTrueError(c, 403, "not_admin", "User not allowed");
    }
    const id = c.req.param("id");
    const existing = usersById.get(id);
    if (!existing) {
      return goTrueError(c, 404, "user_not_found", "User not found");
    }
    usersById.delete(id);
    await pgCtx.deleteAuthUser(id);
    return c.json({}, 200);
  });

  return {
    app,
    setNextOAuthUser(nextUser: OAuthUserConfig) {
      nextOAuthUser = nextUser;
    },
    getUserByEmail(targetEmail: string) {
      return findUserByEmail(targetEmail);
    }
  };
}
