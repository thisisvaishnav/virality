import { describe, expect, it, vi } from "vitest";
import type { YouTubeMetadataPort } from "../../src/server/adapters/ports.js";
import { bootstrapPgOwner, createPgAppHarness } from "../helpers/pg-app.js";

const url = "https://www.youtube.com/watch?v=anDdQrdE7KE";

describe("YouTube source permission and provider errors", () => {
  it.each([
    ["provider_access_rejected", 422, "YOUTUBE_PROVIDER_ACCESS_REJECTED"],
    ["provider_temporary_outage", 503, "YOUTUBE_PROVIDER_TEMPORARILY_UNAVAILABLE"],
    ["provider_network_failure", 502, "YOUTUBE_PROVIDER_NETWORK_FAILURE"]
  ] as const)("reports %s without calling it a missing source grant", async (code, status, apiCode) => {
    const metadata: YouTubeMetadataPort = {
      inspectUrl: async () => ({ ok: false, code, reason: "Source discovery failed safely." })
    };
    const h = await createPgAppHarness({ youtubeMetadata: metadata,
      stagedYouTube: { publicSections: true, metadata, permission: { isVideoPermitted: async () => false } }
    });
    try {
      const owner = await bootstrapPgOwner(h, `provider-${code}@example.com`);
      const response = await h.instance.app.request("/api/sources/youtube/inspect", {
        method: "POST", headers: { ...owner.headers, "content-type": "application/json" }, body: JSON.stringify({ url })
      });
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ error: { code: apiCode } });
    } finally { h.instance.close(); await h.ctx.cleanup(); }
  });

  it.each([false, true])("retains source denial for an unpermitted successful discovery (public sections: %s)", async publicSections => {
    const inspectUrl = vi.fn<YouTubeMetadataPort["inspectUrl"]>(async () => ({ ok: true,
      videoId: "anDdQrdE7KE", title: "Public source", durationSec: 60,
      thumbnailUrl: "https://i.ytimg.com/vi/anDdQrdE7KE/hqdefault.jpg"
    }));
    const metadata = { inspectUrl };
    const h = await createPgAppHarness({ youtubeMetadata: metadata,
      ...(publicSections ? {} : { youtubeGenerationAvailable: false as const }),
      stagedYouTube: { ...(publicSections ? { publicSections: true as const } : {}), metadata,
        permission: { isVideoPermitted: async () => false } }
    });
    try {
      const owner = await bootstrapPgOwner(h, `denied-${publicSections}@example.com`);
      const response = await h.instance.app.request("/api/sources/youtube/inspect", {
        method: "POST", headers: { ...owner.headers, "content-type": "application/json" }, body: JSON.stringify({ url })
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "YOUTUBE_SOURCE_NOT_PERMITTED" } });
      expect(inspectUrl).toHaveBeenCalledTimes(publicSections ? 1 : 0);
    } finally { h.instance.close(); await h.ctx.cleanup(); }
  });
});
