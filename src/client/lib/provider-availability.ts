import { useEffect, useState } from "react";
import type { ProviderAvailabilityDto } from "../../shared/types.js";
import { fetchPublicConfig } from "./supabase.js";

const UNAVAILABLE: ProviderAvailabilityDto = {
  billing: false,
  socialPublishing: false
};

export function useProviderAvailability(): ProviderAvailabilityDto | null {
  const [availability, setAvailability] = useState<ProviderAvailabilityDto | null>(null);

  useEffect(() => {
    let active = true;
    void fetchPublicConfig()
      .then((config) => {
        if (active) setAvailability(config.providerAvailability ?? UNAVAILABLE);
      })
      .catch(() => {
        if (active) setAvailability(UNAVAILABLE);
      });
    return () => { active = false; };
  }, []);

  return availability;
}
