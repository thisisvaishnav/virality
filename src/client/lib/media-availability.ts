import { useEffect, useState } from "react";
import { fetchPublicConfig } from "./supabase.js";

export function useMediaAvailability(authenticated = false) {
  const [availability, setAvailability] = useState({ mediaUnavailable: false, youtubeUnavailable: false, publisherSourceAvailable: false });

  useEffect(() => {
    let active = true;
    void fetchPublicConfig().then((cfg) => {
      if (!active) return;
      const mediaUnavailable = cfg.mediaGenerationAvailable === false;
      setAvailability({
        mediaUnavailable,
        publisherSourceAvailable: authenticated && cfg.publisherSourceAvailable === true,
        youtubeUnavailable: mediaUnavailable || (cfg.youtubeGenerationAvailable === false &&
          !(authenticated && cfg.authorizedYouTubeGenerationAvailable === true))
      });
    }).catch(() => {
      // The server still rejects unsupported actions if config cannot be loaded.
    });
    return () => { active = false; };
  }, [authenticated]);

  return availability;
}
