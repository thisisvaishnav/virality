export const REFERENCE_FRAME_FRACTIONS = [0.12, 0.36, 0.6, 0.84] as const;
export type ReferenceFrameFraction = (typeof REFERENCE_FRAME_FRACTIONS)[number];
const MAX_FRAME_BYTES = 2 * 1024 * 1024;

/** Accept only a bounded still with a server-provided source timestamp. */
export async function readReferenceFrame(response: Response): Promise<{ blob: Blob; timeSec: number }> {
  const rawTime = response.headers.get("x-virality-frame-time");
  const timeSec = rawTime?.trim() ? Number(rawTime) : NaN;
  if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "image/jpeg" ||
      !Number.isFinite(timeSec) || timeSec < 0 || !response.body) {
    await response.body?.cancel();
    throw new Error("A verified source frame is unavailable.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_FRAME_BYTES) {
        await reader.cancel();
        throw new Error("Reference frame exceeds its transfer limit.");
      }
      chunks.push(new Uint8Array(value));
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  if (size < 4 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[size - 2] !== 255 || bytes[size - 1] !== 217) {
    throw new Error("The source reference frame is invalid.");
  }
  return { blob: new Blob([bytes], { type: "image/jpeg" }), timeSec };
}
