import { describe, it, expect } from "vitest";
import { PG_TABLE_NAMES } from "../../src/server/db/pg-schema.js";
import {
  extractYouTubeVideoId,
  MutableClock,
  StubYouTubeMetadataAdapter
} from "../../src/server/adapters/stubs.js";

describe("Schema metadata and adapter foundations", () => {
  it("declares all 16 greenfield Postgres tables and omits legacy SQLite auth tables", () => {
    expect(PG_TABLE_NAMES).toHaveLength(16);
    expect(PG_TABLE_NAMES).toEqual([
      "accounts",
      "workspaces",
      "account_seats",
      "trial_guards",
      "workspace_presets",
      "social_connections",
      "sources",
      "cached_transcripts",
      "projects",
      "analysis_jobs",
      "candidate_moments",
      "clips",
      "publish_jobs",
      "minute_ledger",
      "topup_packs",
      "analytics_events"
    ]);
  });

  it("advances MutableClock deterministically across hours, days, and months", () => {
    const clock = new MutableClock("2026-01-15T12:00:00.000Z");
    clock.advanceHours(24);
    expect(clock.now().toISOString()).toBe("2026-01-16T12:00:00.000Z");

    clock.advanceDays(30);
    expect(clock.now().toISOString()).toBe("2026-02-15T12:00:00.000Z");

    clock.advanceMonths(12);
    expect(clock.now().toISOString()).toBe("2027-02-15T12:00:00.000Z");
  });

  it("extracts YouTube video IDs and maps deterministic metadata and error fixtures", async () => {
    expect(extractYouTubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
      "dQw4w9WgXcQ"
    );
    expect(extractYouTubeVideoId("https://youtu.be/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://youtube.com/shorts/abc123XYZ00")).toBe(
      "abc123XYZ00"
    );
    expect(extractYouTubeVideoId("not-a-url")).toBeNull();

    const yt = new StubYouTubeMetadataAdapter();
    const ok = await yt.inspectUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.durationSec).toBe(480);
    }

    const priv = await yt.inspectUrl("https://www.youtube.com/watch?v=private_vid");
    expect(priv).toMatchObject({ ok: false, code: "private" });
  });
});
