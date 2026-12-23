import { Hono } from "hono";
import { z } from "zod";
import type {
  ProviderAvailabilityDto,
  PublicConfigDto,
  TrustClaimsDto,
  YouTubeMetadataPreviewDto
} from "../../shared/types.js";
import type { Clock, YouTubeMetadataPort } from "../adapters/ports.js";
import type { PgSql } from "../db/pg-client.js";
import type { AnalyticsService } from "../services/analytics.js";
import { AppError } from "../services/errors.js";
import { parseJsonBody } from "./http.js";

const youtubeMetadataBodySchema = z.object({
  url: z.string().trim().min(1, "Enter a YouTube link to continue.").max(2048)
});

export interface PublicRouteDeps {
  youtubeMetadata: YouTubeMetadataPort;
  analytics: AnalyticsService;
  trustClaims: TrustClaimsDto;
  providerAvailability: ProviderAvailabilityDto;
  mediaGenerationAvailable: boolean;
  youtubeGenerationAvailable: boolean;
  authorizedYouTubeGenerationAvailable?: boolean;
  publisherSourceAvailable?: boolean;
  publisherCanaryAvailable?: boolean;
  maxUploadBytes?: number;
  originalUploadMaxBytes?: number;
  export4kAvailable?: boolean;
  framingStudioAvailable?: boolean;
  referenceFramesAvailable?: boolean;
  framingVideoPreviewAvailable?: boolean;
  supabaseConfig: {
    url: string;
    publishableKey: string;
  };
  pg?: PgSql | null;
  clock?: Clock;
}

export function createPublicRoutes(deps: PublicRouteDeps): Hono {
  const router = new Hono();

  router.get("/config", (c) => {
    const payload: PublicConfigDto = {
      supabaseUrl: deps.supabaseConfig.url,
      supabasePublishableKey: deps.supabaseConfig.publishableKey,
      trustClaims: deps.trustClaims,
      providerAvailability: deps.providerAvailability,
      mediaGenerationAvailable: deps.mediaGenerationAvailable,
      youtubeGenerationAvailable: deps.youtubeGenerationAvailable,
      ...(deps.authorizedYouTubeGenerationAvailable ? { authorizedYouTubeGenerationAvailable: true } : {}),
      ...(deps.publisherSourceAvailable ? { publisherSourceAvailable: true } : {}),
      ...(deps.publisherCanaryAvailable ? { publisherCanaryAvailable: true } : {}),
      ...(deps.export4kAvailable ? { export4kAvailable: true } : {}),
      ...(deps.framingStudioAvailable !== undefined ? { framingStudioAvailable: deps.framingStudioAvailable } : {}),
      ...(deps.referenceFramesAvailable ? { referenceFramesAvailable: true } : {}),
      ...(deps.framingVideoPreviewAvailable ? { framingVideoPreviewAvailable: true } : {}),
      ...(deps.maxUploadBytes !== undefined ? { maxUploadBytes: deps.maxUploadBytes } : {}),
      ...(deps.originalUploadMaxBytes !== undefined ? { originalUploadMaxBytes: deps.originalUploadMaxBytes } : {})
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

    const properties = {
      videoId: result.videoId,
      durationSec: result.durationSec,
      requiredMinutes
    };

    if (deps.pg) {
      await deps.analytics.track({
        userId: null,
        workspaceId: null,
        eventName: "landing_video_pasted",
        properties
      });
    }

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
