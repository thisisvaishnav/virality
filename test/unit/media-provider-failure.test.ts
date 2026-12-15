import { describe, expect, it } from "vitest";
import { classifyDiscoveryFailure } from "../../src/server/adapters/media-provider-failure.js";
describe("YouTube discovery error classification", () => {
  it.each([
    ["Sign in to confirm you’re not a bot. This helps protect our community.", "provider_access_rejected"],
    ["HTTP Error 403: Forbidden https://example.test/a?token=private", "provider_access_rejected"],
    ["HTTP Error 503: Service Unavailable", "provider_temporary_outage"],
    ["HTTP Error 429: Too Many Requests", "provider_temporary_outage"],
    ["[Errno 61] Connection refused", "provider_network_failure"],
    ["Unable to download webpage: [Errno -2] Name or service not known", "provider_network_failure"],
    ["Video unavailable", "unsupported_video"],
    ["Unexpected error", "metadata_unavailable"],
  ])("classifies %s without exposing stderr", (stderr, code) => {
    const result = classifyDiscoveryFailure({stderr});
    expect(result.code).toBe(code);
    expect(result.message).not.toContain("token=private");
    expect(result.message).not.toContain("https://");
  });
});
