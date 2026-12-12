import { describe, expect, it } from "vitest";
import type { BoardClipDto, PublishJobDto } from "../../src/shared/types.js";
import { calendarDay, calendarGrid, calendarMonth, calendarPosts, calendarTimezone, dayFormatter, stepMonth } from "../../src/client/lib/publishing-calendar.js";

describe("publishing calendar dates", () => {
  it("uses the workspace date across UTC midnight and keeps the selected timezone name", () => {
    const zone = calendarTimezone("Asia/Kolkata");
    expect(zone).toBe("Asia/Kolkata");
    expect(calendarDay(new Date("2026-12-31T23:45:00Z"), dayFormatter(zone))).toBe("2027-01-01");
    expect(() => dayFormatter(calendarTimezone("invalid-zone"))).not.toThrow();
  });

  it("makes full Sunday-first weeks, includes leap day, and steps across years", () => {
    const february = calendarMonth("2028-02-29");
    const grid = calendarGrid(february);
    expect(grid[0]?.day).toBe("2028-01-30");
    expect(grid.filter((day) => day.inMonth)).toHaveLength(29);
    expect(grid.at(-1)?.day).toBe("2028-03-04");
    expect(stepMonth(calendarMonth("2026-12-01"), 1).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("uses actual publication time, orders destinations chronologically, and omits drafts", () => {
    const fixture = (id: string, status: PublishJobDto["status"], scheduledFor: string | null, publishedAt: string | null = null): PublishJobDto => ({
      id, status, scheduledFor, publishedAt, clipId: "clip", workspaceId: "workspace", platform: "youtube",
      title: id, description: "", destinationLabel: "Channel", hashtags: [], errorMessage: null,
      recommendedTime: null, externalPostId: null
    });
    const pending = "2026-12-31T22:00:00Z";
    const clips = [{ id: "clip", publishJobs: [
      fixture("published", "published", pending, "2027-01-02T06:00:00Z"),
      fixture("draft", "draft", pending),
      fixture("scheduled", "scheduled", pending),
      fixture("invalid", "failed", "not-a-date"),
      fixture("failed", "failed", "2027-01-01T06:00:00Z")
    ] }] as BoardClipDto[];
    expect(calendarPosts(clips, dayFormatter("Asia/Kolkata")).map((post) => [post.job.id, post.day])).toEqual([
      ["scheduled", "2027-01-01"], ["failed", "2027-01-01"], ["published", "2027-01-02"]
    ]);
  });
});
