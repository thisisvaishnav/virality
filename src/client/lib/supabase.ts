import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import type { PublicConfigDto } from "../../shared/types.js";

let configPromise: Promise<PublicConfigDto> | null = null;
let clientPromise: Promise<SupabaseClient> | null = null;
const inFlightCodeExchanges = new Map<string, Promise<Session | null>>();

export async function fetchPublicConfig(): Promise<PublicConfigDto> {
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

/**
 * Resolves the active Supabase session after an auth callback redirect, avoiding
 * duplicate PKCE `exchangeCodeForSession` calls when `detectSessionInUrl` already
 * exchanged the `?code=` during client initialization.
 */
export async function resolveCallbackSession(
  supabase: SupabaseClient,
  code: string | null
): Promise<Session | null> {
  const { data: initialData, error: initialError } = await supabase.auth.getSession();
  if (initialData.session) {
    return initialData.session;
  }
  if (!code) {
    if (initialError) {
      throw new Error(initialError.message);
    }
    return null;
  }

  let pending = inFlightCodeExchanges.get(code);
  if (!pending) {
    pending = (async () => {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        throw new Error(error.message);
      }
      const { data, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) {
        throw new Error(sessionError.message);
      }
      return data.session;
    })();
    inFlightCodeExchanges.set(code, pending);
  }
  return await pending;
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
