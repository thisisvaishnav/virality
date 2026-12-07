import { describe, expect, it } from "vitest";
import {
  formatDuration,
  formatPlanName,
  formatUtcDate,
  formatUtcDateTime
} from "../../src/client/lib/format.js";

describe("Client formatting helpers", () => {
  it("formats durations consistently via shared formatDuration", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(65)).toBe("1:05");
    expect(formatDuration(2700)).toBe("45:00");
    expect(formatDuration(3665)).toBe("1:01:05");
  });

  it("formats UTC dates and date-times cleanly with safe fallbacks", () => {
    expect(formatUtcDate(null)).toBe("—");
    expect(formatUtcDate("not-a-date")).toBe("not-a-date");
    expect(formatUtcDate("2026-11-15T14:30:00.000Z")).toBe("Nov 15, 2026");

    expect(formatUtcDateTime("not-a-date")).toBe("not-a-date");
    const formattedDateTime = formatUtcDateTime("2026-11-15T14:30:00.000Z");
    expect(formattedDateTime).toContain("Nov 15");
    expect(formattedDateTime).toContain("UTC");
  });

  it("maps PlanTier values to canonical plan names", () => {
    expect(formatPlanName("free_trial")).toBe("Free Trial");
    expect(formatPlanName("pro")).toBe("Pro");
    expect(formatPlanName("agency")).toBe("Agency");
  });
});
