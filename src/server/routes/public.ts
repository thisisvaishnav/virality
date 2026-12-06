import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import type {
  PublicConfigDto,
  TrustClaimsDto,
  YouTubeMetadataPreviewDto
} from "../../shared/types.js";
import type { YouTubeMetadataPort } from "../adapters/ports.js";
import type { AnalyticsService } from "../services/analytics.js";
import type { AuthService } from "../services/auth.js";
import { AppError } from "../services/errors.js";
import { parseJsonBody } from "./http.js";
import { SESSION_COOKIE_NAME } from "./middleware.js";

const youtubeMetadataBodySchema = z.object({
  url: z.string().trim().min(1, "Enter a YouTube link to continue.").max(2048)
});

export interface PublicRouteDeps {
  youtubeMetadata: YouTubeMetadataPort;
  analytics: AnalyticsService;
  trustClaims: TrustClaimsDto;
  authService?: AuthService;
}

export function createPublicRoutes(deps: PublicRouteDeps): Hono {
  const router = new Hono();

  router.get("/config", (c) => {
    const payload: PublicConfigDto = {
      trustClaims: deps.trustClaims
    };
    return c.json(payload, 200);
  });

  router.post("/youtube-metadata", async (c) => {
    const body = await parseJsonBody(c.req.raw, youtubeMetadataBodySchema);
    const trimmedUrl = body.url.trim();
    const result = await deps.youtubeMetadata.inspectUrl(trimmedUrl);

    if (!result.ok) {
      if (result.code === "invalid_url") {
        throw new AppError(400, "INVALID_YOUTUBE_URL", result.reason, {
          reasonCode: result.code,
          manualUploadFallback: false
        });
      }
      throw new AppError(422, "YOUTUBE_UNAVAILABLE", result.reason, {
        reasonCode: result.code,
        manualUploadFallback: true
      });
    }

    const requiredMinutes =
      result.durationSec > 0 ? Math.max(1, Math.ceil(result.durationSec / 60)) : 0;

    const sessionId = getCookie(c, SESSION_COOKIE_NAME);
    const session = sessionId && deps.authService
      ? deps.authService.getSession(sessionId)
      : null;

    deps.analytics.track({
      userId: session?.user.id ?? null,
      workspaceId: session?.activeWorkspace.id ?? null,
      eventName: "landing_video_pasted",
      properties: {
        videoId: result.videoId,
        durationSec: result.durationSec,
        requiredMinutes
      }
    });

    const preview: YouTubeMetadataPreviewDto = {
      url: trimmedUrl,
      videoId: result.videoId,
      title: result.title,
      thumbnailUrl: result.thumbnailUrl,
      durationSec: result.durationSec,
      requiredMinutes
    };
    return c.json(preview, 200);
  });

  return router;
}
