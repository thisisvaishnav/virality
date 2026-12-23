import { useEffect, useState } from "react";
import { api } from "./api.js";
import { fetchPublicConfig } from "./supabase.js";

export function useMediaAvailability(authenticated = false) {
  const [availability, setAvailability] = useState<{
    mediaUnavailable: boolean;
    youtubeUnavailable: boolean;
    publisherSourceAvailable: boolean;
    referenceFramesAvailable: boolean;
    framingVideoPreviewAvailable: boolean;
    maxUploadBytes?: number;
    originalUploadMaxBytes?: number;
  }>({ mediaUnavailable: false, youtubeUnavailable: false, publisherSourceAvailable: false, referenceFramesAvailable: false, framingVideoPreviewAvailable: false });

  useEffect(() => {
    let active = true;
    void fetchPublicConfig().then(async (cfg) => {
      const canaryAvailable = authenticated && cfg.publisherCanaryAvailable === true &&
        await api.getPublisherCapability().then(result => result.publisherSourceAvailable === true).catch(() => false);
      if (!active) return;
      const mediaUnavailable = cfg.mediaGenerationAvailable === false;
      setAvailability({
        mediaUnavailable,
        referenceFramesAvailable: cfg.referenceFramesAvailable === true,
        framingVideoPreviewAvailable: cfg.framingVideoPreviewAvailable === true,
        publisherSourceAvailable: authenticated && (cfg.publisherSourceAvailable === true || canaryAvailable),
        youtubeUnavailable: mediaUnavailable || (cfg.youtubeGenerationAvailable === false &&
          !(authenticated && (cfg.authorizedYouTubeGenerationAvailable === true || canaryAvailable))),
        maxUploadBytes: cfg.maxUploadBytes,
        originalUploadMaxBytes: cfg.originalUploadMaxBytes
      });
    }).catch(() => {
      // The server still rejects unsupported actions if config cannot be loaded.
    });
    return () => { active = false; };
  }, [authenticated]);

  return availability;
}
