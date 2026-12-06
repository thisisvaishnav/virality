import type {
  PendingSource,
  PendingSourceMeta,
  YouTubeMetadataPreviewDto
} from "../../shared/types.js";

const PENDING_STORAGE_KEY = "virality.pendingSource";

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

export function savePendingSource(pending: PendingSource): void {
  try {
    sessionStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(pending));
  } catch {
    // sessionStorage may be unavailable in restricted contexts
  }
}

export function clearStoredPendingSource(): void {
  try {
    sessionStorage.removeItem(PENDING_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function readStoredPendingSource(): PendingSource | null {
  try {
    const raw = sessionStorage.getItem(PENDING_STORAGE_KEY);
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

export function readPendingSourceFromContext(search: string): PendingSource | null {
  const params = new URLSearchParams(search);
  const queryUrl = params.get("source")?.trim();
  const stored = readStoredPendingSource();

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
