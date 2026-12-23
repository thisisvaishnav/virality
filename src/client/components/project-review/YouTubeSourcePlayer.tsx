import "./moment-preview-player.css";
import { youtubeSourceEmbedUrl } from "../../lib/youtube-source-preview.js";

export function YouTubeSourcePlayer({ videoId, startSec, endSec }: { videoId: string; startSec: number; endSec: number }) {
  const src = youtubeSourceEmbedUrl(videoId, startSec, endSec);
  if (!src) return null;
  return <div className="sv-stack-xs sv-w-full">
    <iframe className="sv-youtube-source-player" title="YouTube source playback" src={src}
      referrerPolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
    <a href={`https://www.youtube.com/watch?v=${videoId}&t=${Math.floor(startSec)}s`} target="_blank" rel="noopener noreferrer">Open original on YouTube</a>
  </div>;
}
