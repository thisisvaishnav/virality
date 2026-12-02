import { InvalidVideoUrlError, type VideoId } from "./types.ts";

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

export function isVideoId(value: string): value is VideoId {
  return VIDEO_ID_REGEX.test(value);
}

/**
 * Parses a YouTube watch, youtu.be, shorts, embed URL, or raw 11-character ID into a branded VideoId.
 */
export function parseVideoId(input: string): VideoId {
  const trimmed = input.trim();
  if (isVideoId(trimmed)) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new InvalidVideoUrlError(input);
  }

  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  let candidate: string | null = null;

  if (host === "youtu.be") {
    candidate = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
    if (parsed.pathname === "/watch") {
      candidate = parsed.searchParams.get("v");
    } else {
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "live") {
        candidate = parts[1] ?? null;
      }
    }
  }

  if (candidate !== null && isVideoId(candidate)) {
    return candidate;
  }

  throw new InvalidVideoUrlError(input);
}
