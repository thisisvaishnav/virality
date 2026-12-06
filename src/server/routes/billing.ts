import { Hono } from "hono";
import { z } from "zod";
import { BILLING_INTERVALS, PLAN_TIERS } from "../../shared/types.js";
import type { BillingService } from "../services/billing.js";
import { AppError } from "../services/errors.js";
import {
  createAuthMiddleware,
  getOwnerActor,
  requireOwner,
  type AppVariables,
  type AuthMiddlewareDeps
} from "./middleware.js";

const downgradePreviewQuerySchema = z.object({
  targetPlan: z.enum(PLAN_TIERS).default("pro")
});

const checkoutBodySchema = z.object({
  plan: z.enum(["pro", "agency"]),
  interval: z.enum(BILLING_INTERVALS).default("monthly")
});

const topupBodySchema = z.object({
  packCode: z.string().min(1)
});

const seatsBodySchema = z.object({
  addSeats: z.number().int().min(1).max(50)
});

const upgradeIntentBodySchema = z
  .object({
    targetPlan: z.enum(["pro", "agency"]).optional(),
    source: z.string().min(1).max(64).optional()
  })
  .optional();

export function createBillingRoutes(
  authDeps: AuthMiddlewareDeps,
  billingService: BillingService
): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireAuth = createAuthMiddleware(authDeps);

  router.use("*", requireAuth, requireOwner());

  router.get("/summary", async (c) => {
    const auth = c.get("auth");
    const summary = await billingService.getBillingSummary(auth.user.id);
    return c.json(summary, 200);
  });

  router.get("/downgrade-preview", async (c) => {
    const auth = c.get("auth");
    const parsed = downgradePreviewQuerySchema.safeParse({
      targetPlan: c.req.query("targetPlan")
    });
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid targetPlan query parameter.",
        parsed.error.flatten()
      );
    }
    const preview = await billingService.getDowngradePreview(
      auth.user.id,
      parsed.data.targetPlan
    );
    return c.json(preview, 200);
  });

  router.post("/upgrade-intent", async (c) => {
    const owner = getOwnerActor(c);
    const auth = c.get("auth");
    const rawBody = await c.req.json().catch(() => undefined);
    const parsed = upgradeIntentBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid upgrade intent payload.",
        parsed.error.flatten()
      );
    }

    await billingService.trackUpgradeIntent({
      userId: auth.user.id,
      workspaceId: auth.activeWorkspace.id,
      targetPlan: parsed.data?.targetPlan,
      source: parsed.data?.source
    });

    return c.json({ ok: true }, 200);
  });

  router.post("/checkout", async (c) => {
    const owner = getOwnerActor(c);
    const auth = c.get("auth");
    const rawBody = await c.req.json().catch(() => null);
    const parsed = checkoutBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid billing checkout payload.",
        parsed.error.flatten()
      );
    }

    const result = await billingService.checkoutPlan({
      userId: owner.userId,
      workspaceId: auth.activeWorkspace.id,
      plan: parsed.data.plan,
      interval: parsed.data.interval
    });

    return c.json(result, 200);
  });

  router.post("/topups", async (c) => {
    const owner = getOwnerActor(c);
    const rawBody = await c.req.json().catch(() => null);
    const parsed = topupBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid top-up pack payload.",
        parsed.error.flatten()
      );
    }

    const result = await billingService.purchaseTopup({
      userId: owner.userId,
      packCode: parsed.data.packCode
    });

    return c.json(result, 201);
  });

  router.post("/seats", async (c) => {
    const owner = getOwnerActor(c);
    const rawBody = await c.req.json().catch(() => null);
    const parsed = seatsBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Provide addSeats between 1 and 50.",
        parsed.error.flatten()
      );
    }

    const result = await billingService.addExtraSeats({
      userId: owner.userId,
      addSeats: parsed.data.addSeats
    });

    return c.json(result, 200);
  });

  return router;
}
