export interface SelectedExportInterval {
  clipId: string;
  startSec: number;
  endSec: number;
}

export interface SelectedExportWindow {
  startSec: number;
  endSec: number;
  clipIds: readonly string[];
}

/**
 * Coalesce overlapping selections from one authorized source, output tier and
 * audio track. The caller must supply already-claimed clip revisions.
 *
 * This returns original source times. It deliberately does not add keyframe
 * padding (the acquirer does it once), share files, or grant access. Choose
 * maxMergedDurationSec conservatively so there is room for decoder preroll and
 * the media transfer budget; a time bound does not imply a byte bound.
 */
export function planSelectedExportWindows(
  selections: readonly SelectedExportInterval[],
  bounds: { sourceDurationSec: number; maxMergedDurationSec: number }
): readonly SelectedExportWindow[] {
  const { sourceDurationSec, maxMergedDurationSec } = bounds;
  if (!Number.isFinite(sourceDurationSec) || sourceDurationSec <= 0 ||
      !Number.isFinite(maxMergedDurationSec) || maxMergedDurationSec <= 0) {
    throw new RangeError("Invalid selected export window limits.");
  }

  const seen = new Set<string>();
  for (const { clipId, startSec, endSec } of selections) {
    if (!clipId || seen.has(clipId) || !Number.isFinite(startSec) || !Number.isFinite(endSec) ||
        startSec < 0 || endSec > sourceDurationSec || endSec <= startSec ||
        endSec - startSec > maxMergedDurationSec || (startSec === 0 && endSec === sourceDurationSec)) {
      throw new RangeError("A clip selection is outside the bounded export window.");
    }
    seen.add(clipId);
  }

  const windows: Array<{ startSec: number; endSec: number; clipIds: string[] }> = [];
  const ordered = [...selections].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  for (const selection of ordered) {
    const previous = windows.at(-1);
    const endSec = Math.max(previous?.endSec ?? 0, selection.endSec);
    if (previous && selection.startSec <= previous.endSec &&
        endSec - previous.startSec <= maxMergedDurationSec &&
        (previous.startSec > 0 || endSec < sourceDurationSec)) {
      previous.endSec = endSec;
      previous.clipIds.push(selection.clipId);
    } else {
      const { clipId, startSec, endSec } = selection;
      windows.push({ startSec, endSec, clipIds: [clipId] });
    }
  }

  return windows;
}
