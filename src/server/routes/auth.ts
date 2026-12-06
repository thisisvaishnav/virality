import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import type { AuthService } from "../services/auth.js";
import { extractRequestFingerprint } from "../services/trial.js";
import { parseJsonBody } from "./http.js";
import {
  createAuthMiddleware,
  SESSION_COOKIE_NAME,
  type AppVariables
} from "./middleware.js";

const signupBodySchema = z.object({
  email: z.string().email("Enter a valid email address."),
  password: z.string().min(8, "Password must be at least 8 characters."),
  pendingSourceUrl: z.string().max(2048).optional(),
  pendingSourceMeta: z
    .object({
      videoId: z.string().optional(),
      title: z.string().optional(),
      thumbnailUrl: z.string().optional(),
      durationSec: z.number().nonnegative().optional(),
      requiredMinutes: z.number().nonnegative().optional()
    })
    .optional()
});

const verifyEmailBodySchema = z.object({
  token: z.string().min(1, "Verification token is required.")
});

const loginBodySchema = z.object({
  email: z.string().email("Enter a valid email address."),
  password: z.string().min(1, "Password is required.")
});

const acceptInviteBodySchema = z.object({
  token: z.string().min(1, "Invite token is required."),
  email: z.string().email("Enter a valid email address."),
  password: z.string().min(8, "Password must be at least 8 characters.")
});

const activeWorkspaceBodySchema = z.object({
  workspaceId: z.string().min(1)
});

const preferencesBodySchema = z.object({
  hideWaitingGame: z.boolean()
});

export function createAuthRoutes(authService: AuthService): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireAuth = createAuthMiddleware(authService);

  router.post("/signup", async (c) => {
    const body = await parseJsonBody(c.req.raw, signupBodySchema);
    const fingerprint = extractRequestFingerprint((name) => c.req.header(name));
    const result = await authService.signup({ ...body, fingerprint });
    return c.json(result, 201);
  });

  router.post("/verify-email", async (c) => {
    const body = await parseJsonBody(c.req.raw, verifyEmailBodySchema);
    const fingerprint = extractRequestFingerprint((name) => c.req.header(name));
    const { sessionId, result } = authService.verifyEmail(body.token, fingerprint);
    setCookie(c, SESSION_COOKIE_NAME, sessionId, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      maxAge: 7 * 24 * 60 * 60
    });
    return c.json(result, 200);
  });

  router.get("/invites/inspect", (c) => {
    const token = c.req.query("token") ?? "";
    const preview = authService.inspectInvite(token);
    return c.json(preview, 200);
  });

  router.post("/accept-invite", async (c) => {
    const body = await parseJsonBody(c.req.raw, acceptInviteBodySchema);
    const { sessionId, session } = authService.acceptInvite(body);
    setCookie(c, SESSION_COOKIE_NAME, sessionId, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      maxAge: 7 * 24 * 60 * 60
    });
    return c.json(session, 200);
  });

  router.post("/login", async (c) => {
    const body = await parseJsonBody(c.req.raw, loginBodySchema);
    const { sessionId, session } = authService.login(body.email, body.password);
    setCookie(c, SESSION_COOKIE_NAME, sessionId, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      maxAge: 7 * 24 * 60 * 60
    });
    return c.json(session, 200);
  });

  router.post("/logout", (c) => {
    const sessionId = getCookie(c, SESSION_COOKIE_NAME);
    if (sessionId) {
      authService.logout(sessionId);
    }
    deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
    return c.json({ ok: true }, 200);
  });

  router.get("/me", requireAuth, (c) => {
    return c.json(c.get("auth"), 200);
  });

  router.post("/active-workspace", requireAuth, async (c) => {
    const body = await parseJsonBody(c.req.raw, activeWorkspaceBodySchema);
    const auth = c.get("auth");
    const sessionId = c.get("sessionId");
    const updated = authService.setActiveWorkspace(sessionId, auth.user.id, body.workspaceId);
    return c.json(updated, 200);
  });

  router.delete("/pending-source", requireAuth, (c) => {
    authService.clearPendingSource(c.get("sessionId"));
    return c.json({ ok: true }, 200);
  });

  router.patch("/preferences", requireAuth, async (c) => {
    const body = await parseJsonBody(c.req.raw, preferencesBodySchema);
    const auth = c.get("auth");
    const user = authService.setHideWaitingGame(
      auth.user.id,
      body.hideWaitingGame,
      auth.actor.seatId
    );
    return c.json({ user }, 200);
  });

  return router;
}
