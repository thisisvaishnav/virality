/** A short, watermarked source excerpt for interactive Configure playback. */
export const FRAMING_PREVIEW_SECONDS = 15;

export function framingPreviewWindow(durationSec: number, startSec: number) {
  if (!Number.isFinite(durationSec) || !Number.isSafeInteger(startSec) || startSec < 0 || startSec >= durationSec) return null;
  return { startSec, endSec: Math.min(durationSec, startSec + FRAMING_PREVIEW_SECONDS) };
}
