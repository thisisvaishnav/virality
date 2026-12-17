import { describe, expect, it } from "vitest";
import { readVideoWindow } from "../../src/client/lib/local-video-window.js";

describe("local video window", () => {
  it("accepts a window near the end of a source", () => {
    expect(readVideoWindow("1770", "1800")).toEqual({ start: 1770, end: 1800 });
  });

  it.each([["", "30"], ["-1", "30"], ["4", "4"], ["0", "61"], ["1", "15"], ["Infinity", "30"]])(
    "rejects invalid or unbounded timestamps (%s, %s)",
    (start, end) => expect(() => readVideoWindow(start, end)).toThrow()
  );
});
