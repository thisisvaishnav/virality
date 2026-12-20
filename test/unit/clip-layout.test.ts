import { describe, expect, it } from "vitest";
import { clipLayoutSchema } from "../../src/shared/clip-layout.js";

const top = { x: 0.1, y: 0.2, width: 0.6, height: 0.4 };
const bottom = { x: 0, y: 0.5, width: 0.5, height: 0.5 };

describe("clip composition contract", () => {
  it("round-trips two distinct source regions and full frame", () => {
    expect(clipLayoutSchema.parse({ mode: "top-bottom", top, bottom })).toEqual({ mode: "top-bottom", top, bottom });
    expect(clipLayoutSchema.parse({ mode: "full-frame" })).toEqual({ mode: "full-frame" });
  });

  it("rejects invalid source bounds and incomplete splits", () => {
    for (const rect of [{ ...top, x: -0.1 }, { ...top, y: 0.8 }, { ...top, width: 0 }, { ...top, height: Infinity }]) {
      expect(clipLayoutSchema.safeParse({ mode: "top-bottom", top: rect, bottom }).success).toBe(false);
    }
    expect(clipLayoutSchema.safeParse({ mode: "top-bottom", top }).success).toBe(false);
  });
});
