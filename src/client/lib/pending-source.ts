import type {
  PendingSource,
  PendingSourceMeta,
  YouTubeMetadataPreviewDto
} from "../../shared/types.js";

const PENDING_STORAGE_KEY = "virality.pendingSource";
const PENDING_INTENT_STORAGE_KEY = "virality.pendingAuthIntent";

export type PendingAuthIntent = "upload";

let pendingUploadFile: File | null = null;

export function setPendingUploadFile(file: File | null): void {
  pendingUploadFile = file;
}

export function takePendingUploadFile(): File | null {
  const file = pendingUploadFile;
  pendingUploadFile = null;
  return file;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface StoragePair {
  local?: StorageLike | null;
  session?: StorageLike | null;
}

function resolveStorages(storages?: StoragePair): {
  local: StorageLike | null;
  session: StorageLike | null;
} {
  if (storages) {
    return {
      local: storages.local ?? null,
      session: storages.session ?? null
    };
  }
  if (typeof window === "undefined") {
    return { local: null, session: null };
  }
  let local: StorageLike | null = null;
  let session: StorageLike | null = null;
  try {
    local = window.localStorage;
  } catch {
    local = null;
  }
  try {
    session = window.sessionStorage;
  } catch {
    session = null;
  }
  return { local, session };
}

function readRawFromStorages(key: string, storages?: StoragePair): string | null {
  const { local, session } = resolveStorages(storages);
  for (const store of [session, local]) {
    if (!store) continue;
    try {
      const value = store.getItem(key);
      if (value) {
        return value;
      }
    } catch {
      // Storage may be unavailable in restricted contexts
    }
  }
  return null;
}

function writeRawToStorages(key: string, value: string, storages?: StoragePair): void {
  const { local, session } = resolveStorages(storages);
  for (const store of [local, session]) {
    if (!store) continue;
    try {
      store.setItem(key, value);
    } catch {
      // Storage may be unavailable in restricted contexts
    }
  }
}

function removeKeyFromStorages(key: string, storages?: StoragePair): void {
  const { local, session } = resolveStorages(storages);
  for (const store of [local, session]) {
    if (!store) continue;
    try {
      store.removeItem(key);
    } catch {
      // Ignore storage errors
    }
  }
}

export function toPendingSourceFromPreview(preview: YouTubeMetadataPreviewDto): PendingSource {
  return {
    url: preview.url,
    meta: {
      videoId: preview.videoId,
      title: preview.title,
      thumbnailUrl: preview.thumbnailUrl,
      durationSec: preview.durationSec,
      requiredMinutes: preview.requiredMinutes
    }
  };
}

export function savePendingSource(pending: PendingSource, storages?: StoragePair): void {
  writeRawToStorages(PENDING_STORAGE_KEY, JSON.stringify(pending), storages);
  removeKeyFromStorages(PENDING_INTENT_STORAGE_KEY, storages);
}

export function clearStoredPendingSource(storages?: StoragePair): void {
  removeKeyFromStorages(PENDING_STORAGE_KEY, storages);
}

export function readStoredPendingSource(storages?: StoragePair): PendingSource | null {
  try {
    const raw = readRawFromStorages(PENDING_STORAGE_KEY, storages);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as { url?: unknown; meta?: PendingSourceMeta | null };
    if (typeof parsed.url === "string" && parsed.url.trim()) {
      return { url: parsed.url.trim(), meta: parsed.meta ?? null };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export function savePendingAuthIntent(intent: PendingAuthIntent, storages?: StoragePair): void {
  writeRawToStorages(PENDING_INTENT_STORAGE_KEY, intent, storages);
}

export function readPendingAuthIntent(storages?: StoragePair): PendingAuthIntent | null {
  const raw = readRawFromStorages(PENDING_INTENT_STORAGE_KEY, storages);
  return raw === "upload" ? "upload" : null;
}

export function clearPendingAuthIntent(storages?: StoragePair): void {
  removeKeyFromStorages(PENDING_INTENT_STORAGE_KEY, storages);
}

export function readPendingSourceFromContext(
  search: string,
  storages?: StoragePair
): PendingSource | null {
  const params = new URLSearchParams(search);
  const queryUrl = params.get("source")?.trim();
  const stored = readStoredPendingSource(storages);

  if (queryUrl) {
    const title = params.get("title")?.trim();
    const durationRaw = params.get("duration");
    const durationSec = durationRaw ? Number(durationRaw) : undefined;
    const queryMeta: PendingSourceMeta | null =
      title || Number.isFinite(durationSec)
        ? {
            ...(title ? { title } : {}),
            ...(Number.isFinite(durationSec) ? { durationSec } : {})
          }
        : null;

    if (stored && stored.url === queryUrl && stored.meta) {
      return {
        url: queryUrl,
        meta: { ...stored.meta, ...queryMeta }
      };
    }

    return { url: queryUrl, meta: queryMeta };
  }

  return stored;
}
