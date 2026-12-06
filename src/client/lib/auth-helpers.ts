import type { PendingSource } from "../../shared/types.js";
import type { PendingAuthIntent, StorageLike } from "./pending-source.js";

const ACTIVE_WORKSPACE_PREFIX = "virality.activeWorkspace.";

export interface AuthCallbackParams {
  code: string | null;
  type: string | null;
  errorMessage: string | null;
}

export function parseAuthCallbackParams(search: string, hash: string): AuthCallbackParams {
  const searchParams = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const hashParams = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);

  const code = searchParams.get("code")?.trim() || null;
  const type =
    searchParams.get("type")?.trim() || hashParams.get("type")?.trim() || null;
  const errorMessage =
    searchParams.get("error_description")?.trim() ||
    hashParams.get("error_description")?.trim() ||
    searchParams.get("error")?.trim() ||
    hashParams.get("error")?.trim() ||
    null;

  return {
    code,
    type,
    errorMessage
  };
}

export function resolvePostAuthRedirect(input: {
  isRecovery?: boolean;
  bootstrapRedirectTo?: "/app/configure" | "/app";
  pendingSource: PendingSource | null;
  pendingIntent: PendingAuthIntent | null;
}): "/reset-password" | "/app/configure" | "/app" {
  if (input.isRecovery) {
    return "/reset-password";
  }
  if (
    input.bootstrapRedirectTo === "/app/configure" ||
    input.pendingSource !== null ||
    input.pendingIntent === "upload"
  ) {
    return "/app/configure";
  }
  return "/app";
}

function resolveLocalStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function saveActiveWorkspacePreference(
  actorKey: string,
  workspaceId: string,
  storage?: StorageLike | null
): void {
  const target = resolveLocalStorage(storage);
  if (!target || !actorKey) {
    return;
  }
  try {
    target.setItem(`${ACTIVE_WORKSPACE_PREFIX}${actorKey}`, workspaceId);
  } catch {
    // Ignore storage errors
  }
}

export function readActiveWorkspacePreference(
  actorKey: string,
  storage?: StorageLike | null
): string | null {
  const target = resolveLocalStorage(storage);
  if (!target || !actorKey) {
    return null;
  }
  try {
    const value = target.getItem(`${ACTIVE_WORKSPACE_PREFIX}${actorKey}`)?.trim();
    return value || null;
  } catch {
    return null;
  }
}

export function buildRequestHeaders(
  existingHeaders: HeadersInit | undefined,
  options: {
    accessToken: string | null;
    deviceId: string | null;
    hasBody: boolean;
    isFormData: boolean;
  }
): Headers {
  const headers = new Headers(existingHeaders);
  if (options.accessToken && !headers.has("authorization")) {
    headers.set("authorization", `Bearer ${options.accessToken}`);
  }
  if (options.deviceId && !headers.has("x-device-id")) {
    headers.set("x-device-id", options.deviceId);
  }
  if (options.hasBody && !options.isFormData && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return headers;
}
