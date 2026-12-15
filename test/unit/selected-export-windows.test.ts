import { describe, expect, it } from "vitest";
import { planSelectedExportWindows } from "../../src/server/services/selected-export-windows.js";

describe("bounded selected export window planning", () => {
  const bounds = { sourceDurationSec: 1846, maxMergedDurationSec: 90 };

  it("merges overlapping late selections without bridging to unselected footage", () => {
    expect(planSelectedExportWindows([
      { clipId: "c", startSec: 1780, endSec: 1810 },
      { clipId: "b", startSec: 1720, endSec: 1750 },
      { clipId: "a", startSec: 1700, endSec: 1730 }
    ], bounds)).toEqual([
      { startSec: 1700, endSec: 1750, clipIds: ["a", "b"] },
      { startSec: 1780, endSec: 1810, clipIds: ["c"] }
    ]);
  });

  it("partitions overlaps when their union exceeds the duration cap", () => {
    expect(planSelectedExportWindows([
      { clipId: "a", startSec: 1000, endSec: 1060 },
      { clipId: "b", startSec: 1040, endSec: 1100 },
      { clipId: "c", startSec: 1055, endSec: 1120 }
    ], bounds)).toEqual([
      { startSec: 1000, endSec: 1060, clipIds: ["a"] },
      { startSec: 1040, endSec: 1120, clipIds: ["b", "c"] }
    ]);
  });

  it("does not merge a union that reaches both ends of the source", () => {
    expect(planSelectedExportWindows([
      { clipId: "a", startSec: 0, endSec: 35 },
      { clipId: "b", startSec: 30, endSec: 60 }
    ], { ...bounds, sourceDurationSec: 60 })).toHaveLength(2);
  });

  it.each([
    { clipId: "bad", startSec: 0, endSec: Infinity },
    { clipId: "bad", startSec: -1, endSec: 30 },
    { clipId: "bad", startSec: 10, endSec: 10 },
    { clipId: "bad", startSec: 1800, endSec: 1850 },
    { clipId: "bad", startSec: 100, endSec: 200 }
  ])("rejects invalid selection %o", (selection) => {
    expect(() => planSelectedExportWindows([selection], bounds)).toThrow();
  });

  it("preserves original clip IDs while absorbing contained intervals", () => {
    expect(planSelectedExportWindows([
      { clipId: "first", startSec: 75, endSec: 135 },
      { clipId: "second", startSec: 85, endSec: 105 }
    ], bounds)).toEqual([
      { startSec: 75, endSec: 135, clipIds: ["first", "second"] }
    ]);
  });
});
