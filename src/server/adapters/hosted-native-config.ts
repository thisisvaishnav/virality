import { constants } from "node:fs";
import { access, lstat } from "node:fs/promises";
import { isAbsolute, parse } from "node:path";
import { getDatabaseSchema } from "../db/env.js";

function httpsOrigin(raw: string | undefined, name: string): string {
  let url: URL;
  try { url = new URL(raw ?? ""); } catch { throw new Error(`${name} must be an HTTPS origin.`); }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`${name} must be an HTTPS origin without credentials, path, query or fragment.`);
  }
  return url.origin;
}

export async function getHostedNativeConfig(env: NodeJS.ProcessEnv, databaseUrl: string) {
  if (env.NODE_ENV !== "production" || env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    throw new Error("Hosted native media requires production mode and TLS verification.");
  }
  const appUrl = httpsOrigin(env.APP_URL, "APP_URL");
  const authUrl = httpsOrigin(env.SUPABASE_URL, "SUPABASE_URL");
  const preproduction = getDatabaseSchema(env) !== "public";
  if (preproduction && env.SUPABASE_SECRET_KEY?.trim()) {
    throw new Error("Pre-production must not receive a shared Supabase admin secret.");
  }
  if (!env.SUPABASE_PUBLISHABLE_KEY?.trim() || (!preproduction && !env.SUPABASE_SECRET_KEY?.trim())) {
    throw new Error("Hosted native media requires configured Supabase authentication.");
  }
  const database = new URL(databaseUrl);
  if (!["postgres:", "postgresql:"].includes(database.protocol) || !database.hostname || !database.username ||
      database.pathname.length < 2 || database.hash || database.port === "6543" ||
      database.searchParams.getAll("sslmode").join() !== "verify-full" ||
      [...database.searchParams.keys()].some((key) => key !== "sslmode")) {
    throw new Error("Hosted native media requires direct PostgreSQL with only sslmode=verify-full.");
  }
  const mediaDirectory = env.VIRALITY_MEDIA_ROOT?.trim() ?? "";
  if (!isAbsolute(mediaDirectory) || mediaDirectory === parse(mediaDirectory).root) {
    throw new Error("VIRALITY_MEDIA_ROOT must be an absolute persistent directory.");
  }
  try {
    const info = await lstat(mediaDirectory);
    if (!info.isDirectory() || (info.mode & 0o777) !== 0o700 ||
        (process.getuid && info.uid !== process.getuid())) throw new Error("Not private.");
    await access(mediaDirectory, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    throw new Error("VIRALITY_MEDIA_ROOT must already exist, be owned by the service user, and have mode 0700.");
  }
  return { appUrl, authUrl, mediaDirectory };
}
