import { useEffect, useState } from "react";
import { fetchPublicConfig } from "./supabase.js";

export function useMediaUnavailable(): boolean {
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let active = true;
    void fetchPublicConfig().then((cfg) => {
      if (active) setUnavailable(cfg.mediaGenerationAvailable === false);
    }).catch(() => {
      // The server still rejects unsupported actions if config cannot be loaded.
    });
    return () => { active = false; };
  }, []);

  return unavailable;
}
