import { describe, expect, it } from "vitest";
import { nativeFfmpegThreads } from "../../src/server/adapters/node-clip-render.js";

describe("native FFmpeg thread configuration", () => {
  it("defaults to two threads and accepts one for a shared staging host", () => {
    expect(nativeFfmpegThreads(undefined)).toBe(2);
    expect(nativeFfmpegThreads("1")).toBe(1);
    expect(nativeFfmpegThreads("4")).toBe(4);
  });
  it.each(["0", "5", "1.5", "2junk", "01", "-1"])("rejects a nonbounded value %s", value => {
    expect(() => nativeFfmpegThreads(value)).toThrow("VIRALITY_FFMPEG_THREADS");
  });
});
