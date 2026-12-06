import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { PublicConfigDto } from "../../shared/types.js";

let configPromise: Promise<PublicConfigDto> | null = null;
let clientPromise: Promise<SupabaseClient> | null = null;

async function fetchPublicConfig(): Promise<PublicConfigDto> {
  if (!configPromise) {
    configPromise = fetch("/api/public/config", {
      credentials: "same-origin"
    }).then(async (res) => {
      if (!res.ok) {
        throw new Error(`Failed to load public config (${res.status}).`);
      }
      return (await res.json()) as PublicConfigDto;
    });
  }
  return configPromise;
}

export function getSupabaseClient(): Promise<SupabaseClient> {
  if (!clientPromise) {
    clientPromise = fetchPublicConfig().then((cfg) => {
      if (!cfg.supabaseUrl || !cfg.supabasePublishableKey) {
        throw new Error("Supabase public configuration is not available.");
      }
      return createClient(cfg.supabaseUrl, cfg.supabasePublishableKey, {
        auth: {
          flowType: "pkce",
          detectSessionInUrl: true,
          persistSession: true,
          autoRefreshToken: true
        }
      });
    });
  }
  return clientPromise;
}

export async function getCurrentAccessToken(): Promise<string | null> {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const supabase = await getSupabaseClient();
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}
