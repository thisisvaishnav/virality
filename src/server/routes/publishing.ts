import { Hono } from "hono";
import { z } from "zod";
import { APPROVAL_STATUSES, SOCIAL_PLATFORMS } from "../../shared/types.js";
import type { AuthService } from "../services/auth.js";
import { AppError } from "../services/errors.js";
import type { PublishingService } from "../services/publishing.js";
import { createAuthMiddleware, type AppVariables } from "./middleware.js";

const updateApprovalSchema = z.object({
  approvalStatus: z.enum(APPROVAL_STATUSES)
});

const publishTargetSchema = z.object({
  platform: z.enum(SOCIAL_PLATFORMS),
  title: z.string().trim().min(1, "Title is required.").max(200),
  description: z.string().trim().max(2200),
  hashtags: z.array(z.string().trim().max(64)).max(30).default([])
});

const publishClipBodySchema = z.object({
  workspaceId: z.string().min(1).optional(),
  targets: z.array(publishTargetSchema).min(1).max(2),
  scheduledFor: z.string().nullable().optional(),
  recommendedTime: z.string().nullable().optional()
});

export function createBoardRoutes(
  authService: AuthService,
  publishingService: PublishingService
): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireAuth = createAuthMiddleware(authService);

  router.use("*", requireAuth);

  router.get("/", (c) => {
    const auth = c.get("auth");
    const workspaceId = c.req.query("workspaceId") || auth.activeWorkspace.id;
    const rawStatus = c.req.query("status");
    let statusFilter: (typeof APPROVAL_STATUSES)[number] | undefined;
    if (rawStatus) {
      const parsedStatus = z.enum(APPROVAL_STATUSES).safeParse(rawStatus);
      if (!parsedStatus.success) {
        throw new AppError(
          400,
          "VALIDATION_ERROR",
          "Invalid approval status filter.",
          parsedStatus.error.flatten()
        );
      }
      statusFilter = parsedStatus.data;
    }

    const board = publishingService.getBoard(auth.user.id, workspaceId, statusFilter);
    return c.json(board, 200);
  });

  return router;
}

export function registerClipPublishingRoutes(
  router: Hono<{ Variables: AppVariables }>,
  publishingService: PublishingService
): void {
  router.patch("/:id/approval", async (c) => {
    const auth = c.get("auth");
    const clipId = c.req.param("id");
    const rawBody = await c.req.json().catch(() => null);
    const parsed = updateApprovalSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid approval status payload.",
        parsed.error.flatten()
      );
    }

    const result = publishingService.updateClipApprovalStatus({
      clipId,
      userId: auth.user.id,
      approvalStatus: parsed.data.approvalStatus
    });
    return c.json(result, 200);
  });

  router.get("/:id/publish-prepare", async (c) => {
    const auth = c.get("auth");
    const clipId = c.req.param("id");
    const result = await publishingService.preparePublish({
      clipId,
      userId: auth.user.id
    });
    return c.json(result, 200);
  });

  router.post("/:id/publish", async (c) => {
    const auth = c.get("auth");
    const clipId = c.req.param("id");
    const rawBody = await c.req.json().catch(() => null);
    const parsed = publishClipBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid publishing payload. Only YouTube Shorts and Instagram Reels are supported.",
        parsed.error.flatten()
      );
    }

    const result = await publishingService.publishClip({
      clipId,
      userId: auth.user.id,
      workspaceId: parsed.data.workspaceId,
      targets: parsed.data.targets,
      scheduledFor: parsed.data.scheduledFor ?? null,
      recommendedTime: parsed.data.recommendedTime ?? null
    });
    return c.json(result, 201);
  });
}
