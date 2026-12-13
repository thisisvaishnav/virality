import { useEffect, useState } from "react";
import { fetchPublicConfig } from "./supabase.js";

export function useMediaAvailability() {
  const [availability, setAvailability] = useState({ mediaUnavailable: false, youtubeUnavailable: false });

  useEffect(() => {
    let active = true;
    void fetchPublicConfig().then((cfg) => {
      if (!active) return;
      const mediaUnavailable = cfg.mediaGenerationAvailable === false;
      setAvailability({
        mediaUnavailable,
        youtubeUnavailable: mediaUnavailable || cfg.youtubeGenerationAvailable === false
      });
    }).catch(() => {
      // The server still rejects unsupported actions if config cannot be loaded.
    });
    return () => { active = false; };
  }, []);

  return availability;
}
