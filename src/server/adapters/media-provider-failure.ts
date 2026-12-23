import type { YouTubeFailureCode } from "./ports.js";

type DiscoveryCode = Extract<YouTubeFailureCode, "provider_access_rejected" | "provider_temporary_outage" |
  "provider_network_failure" | "unsupported_video" | "metadata_unavailable">;

const messages = {
  provider_access_rejected: "The video provider rejected access from this worker. Upload an authorized original to continue.",
  provider_temporary_outage: "The video provider is temporarily unavailable or rate-limited. Try again later or upload the original.",
  provider_network_failure: "The worker could not reach the video provider. Retry or upload the original.",
  unsupported_video: "This source is not available as a supported public recording. Upload the original to continue.",
  metadata_unavailable: "The video provider could not verify this source. Upload the original to continue."
} satisfies Record<DiscoveryCode, string>;

export class MediaProviderFailure extends Error {
  constructor(readonly code: DiscoveryCode, readonly scope: "source" | "session" = "source",
    readonly diagnosticHint?: "format_unavailable" | "ffmpeg_failed" | "section_unsupported") { super(messages[code]); }
}

export function classifyDiscoveryFailure(failure: unknown): MediaProviderFailure {
  if (failure instanceof MediaProviderFailure) return failure;
  const details = (failure ?? {}) as { stderr?: unknown; code?: unknown; name?: unknown };
  const stderr = typeof details.stderr === "string" ? details.stderr.slice(-16_384) : "";
  if (/sign in to confirm you|cookies?.*(?:no longer valid|expired)/iu.test(stderr)) {
    return new MediaProviderFailure("provider_access_rejected", "session");
  }
  if (/HTTP Error (?:401|403|451)\b|not available in your country|login required/iu.test(stderr)) {
    return new MediaProviderFailure("provider_access_rejected");
  }
  if (/HTTP Error (?:429|50[0234])\b|temporarily unavailable|too many requests/iu.test(stderr)) {
    return new MediaProviderFailure("provider_temporary_outage");
  }
  if (/^(?:EAI_AGAIN|ENOTFOUND|ECONNRESET|ETIMEDOUT|ECONNREFUSED)$/u.test(String(details.code ?? "")) ||
      details.name === "TimeoutError" ||
      /connection (?:refused|reset|timed out)|name or service not known|name resolution|unable to resolve host|network is unreachable|read timed out/iu.test(stderr)) {
    return new MediaProviderFailure("provider_network_failure");
  }
  if (/video unavailable|video is private|has been removed|unsupported url|not a supported video/iu.test(stderr)) {
    return new MediaProviderFailure("unsupported_video");
  }
  if (/requested format is not available|no video formats found/iu.test(stderr)) {
    return new MediaProviderFailure("metadata_unavailable", "source", "format_unavailable");
  }
  if (/cannot be partially downloaded/iu.test(stderr)) {
    return new MediaProviderFailure("metadata_unavailable", "source", "section_unsupported");
  }
  if (/ffmpeg exited with code|error opening input|error initializing output stream|error applying option|error while filtering|conversion failed/iu.test(stderr)) {
    return new MediaProviderFailure("metadata_unavailable", "source", "ffmpeg_failed");
  }
  return new MediaProviderFailure("metadata_unavailable");
}
