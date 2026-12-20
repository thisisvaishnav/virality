import { describe, expect, it } from "vitest";
import { readReferenceFrame, REFERENCE_FRAME_FRACTIONS } from "../../src/client/lib/reference-frame.js";

function response(bytes: Uint8Array, time = "12.5", type = "image/jpeg") {
  return new Response(new Uint8Array(bytes), { headers: { "content-type": type, "x-virality-frame-time": time } });
}

describe("source reference frames", () => {
  it("accepts a bounded JPEG with a real timestamp", async () => {
    const result = await readReferenceFrame(response(new Uint8Array([255, 216, 255, 217])));
    expect(result.timeSec).toBe(12.5);
    expect(result.blob.type).toBe("image/jpeg");
    expect(result.blob.size).toBe(4);
    expect(REFERENCE_FRAME_FRACTIONS).toEqual([0.12, 0.36, 0.6, 0.84]);
  });
  it("rejects an invented timestamp or substitute content", async () => {
    await expect(readReferenceFrame(response(new Uint8Array([1]), ""))).rejects.toThrow();
    await expect(readReferenceFrame(response(new Uint8Array([1]), "-1"))).rejects.toThrow();
    await expect(readReferenceFrame(response(new Uint8Array([1]), "12", "video/mp4"))).rejects.toThrow();
    await expect(readReferenceFrame(response(new Uint8Array([1]), "12"))).rejects.toThrow();
  });
  it("cancels an oversized body rather than buffering an original video", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); },
      cancel() { cancelled = true; }
    });
    const res = new Response(body, { headers: { "content-type": "image/jpeg", "x-virality-frame-time": "12" } });
    await expect(readReferenceFrame(res)).rejects.toThrow(/limit/);
    expect(cancelled).toBe(true);
  });
});
