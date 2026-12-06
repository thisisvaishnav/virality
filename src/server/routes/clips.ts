import { Hono } from "hono";
import { z } from "zod";
import type { AuthService } from "../services/auth.js";
import { AppError } from "../services/errors.js";
import type { PublishingService } from "../services/publishing.js";
import type { RenderService } from "../services/render.js";
import { createAuthMiddleware, type AppVariables } from "./middleware.js";
import { registerClipPublishingRoutes } from "./publishing.js";

const updateClipBodySchema = z.object({
  title: z.string().min(1).max(160).optional(),
  startSec: z.number().min(0).optional(),
  endSec: z.number().min(0).optional(),
  cropOffsetX: z.number().min(-50).max(50).optional(),
  captionCues: z
    .array(
      z.object({
        startSec: z.number().min(0),
        endSec: z.number().min(0),
        text: z.string()
      })
    )
    .optional(),
  appearance: z
    .object({
      captionStyle: z.string().min(1).optional(),
      fontFamily: z.string().min(1).optional(),
      primaryColor: z.string().min(1).optional(),
      accentColor: z.string().min(1).optional()
    })
    .optional()
});

export function createClipRoutes(
  authService: AuthService,
  renderService: RenderService,
  publishingService?: PublishingService
): Hono<{ Variables: AppVariables }> {
  const router = new Hono<{ Variables: AppVariables }>();
  const requireAuth = createAuthMiddleware(authService);

  router.use("*", requireAuth);

  if (publishingService) {
    registerClipPublishingRoutes(router, publishingService);
  }

  router.get("/:id", (c) => {
    const auth = c.get("auth");
    const clipId = c.req.param("id");
    const result = renderService.getClip(clipId, auth.user.id);
    return c.json(result, 200);
  });

  router.delete("/:id", (c) => {
    const auth = c.get("auth");
    const clipId = c.req.param("id");
    const result = renderService.deleteClip(clipId, auth.user.id);
    return c.json(result, 200);
  });

  router.patch("/:id", async (c) => {
    const auth = c.get("auth");
    const clipId = c.req.param("id");
    const rawBody = await c.req.json().catch(() => null);
    const parsed = updateClipBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Invalid clip edit payload.",
        parsed.error.flatten()
      );
    }

    const updated = await renderService.updateClip({
      clipId,
      userId: auth.user.id,
      ...parsed.data
    });
    return c.json(updated, 200);
  });

  router.post("/:id/retry", (c) => {
    const auth = c.get("auth");
    const clipId = c.req.param("id");
    const result = renderService.retryClip(clipId, auth.user.id);
    return c.json(result, 202);
  });

  router.get("/:id/download", (c) => {
    const auth = c.get("auth");
    const clipId = c.req.param("id");
    const inline = c.req.query("inline") === "1";
    const requestedResolution = c.req.query("resolution");
    const requestedClean =
      c.req.query("clean") === "1" || c.req.query("clean") === "true";
    const { clip, mediaBytes } = renderService.getClipDownload(clipId, auth.user.id, {
      inline,
      requestedResolution,
      requestedClean
    });
    const filename = `virality-clip-${clip.id.slice(0, 8)}-${clip.resolution}.mp4`;

    return new Response(new Uint8Array(mediaBytes), {
      status: 200,
      headers: {
        "content-type": "video/mp4",
        "content-length": String(mediaBytes.byteLength),
        "content-disposition": `${inline ? "inline" : "attachment"}; filename="${filename}"`,
        "x-virality-clip-id": clip.id,
        "x-virality-resolution": clip.resolution,
        "x-virality-watermarked": clip.watermarked ? "true" : "false",
        "x-virality-crop-offset-x": String(clip.cropOffsetX)
      }
    });
  });

  router.get("/:id/captions.vtt", (c) => {
    const auth = c.get("auth");
    const clipId = c.req.param("id");
    const vtt = renderService.getClipCaptions(clipId, auth.user.id);
    return new Response(vtt, {
      status: 200,
      headers: {
        "content-type": "text/vtt; charset=utf-8"
      }
    });
  });

  return router;
}
