export function youtubeSourceEmbedUrl(videoId: string, startSec: number, endSec: number): string | null {
  if (!/^[A-Za-z0-9_-]{11}$/u.test(videoId) || !Number.isFinite(startSec) || !Number.isFinite(endSec) ||
      startSec < 0 || endSec <= startSec) return null;
  const query = new URLSearchParams({ start: String(Math.floor(startSec)), end: String(Math.ceil(endSec)),
    autoplay: "1", playsinline: "1", rel: "0" });
  return `https://www.youtube-nocookie.com/embed/${videoId}?${query}`;
}
