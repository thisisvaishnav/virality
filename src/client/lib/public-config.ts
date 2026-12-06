import { useEffect, useState } from "react";
import type { TrustClaimsDto } from "../../shared/types.js";
import { api } from "./api.js";

const DEFAULT_UNVERIFIED_TRUST_CLAIMS: TrustClaimsDto = {
  noModelTraining: false,
  deleteAnytime: true,
  noCardRequired: true
};

export function usePublicTrustClaims(): TrustClaimsDto {
  const [trustClaims, setTrustClaims] = useState<TrustClaimsDto>(
    DEFAULT_UNVERIFIED_TRUST_CLAIMS
  );

  useEffect(() => {
    let active = true;
    api
      .getPublicConfig()
      .then((cfg) => {
        if (active) {
          setTrustClaims(cfg.trustClaims);
        }
      })
      .catch(() => {
        // Keep conservative unverified defaults if config fails to load
      });
    return () => {
      active = false;
    };
  }, []);

  return trustClaims;
}
