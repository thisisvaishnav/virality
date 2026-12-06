import { describe, it, expect } from "vitest";
import { openDatabase } from "../../src/server/db/database.js";
import { applySchema } from "../../src/server/db/schema.js";
import {
  extractYouTubeVideoId,
  MutableClock,
  StubYouTubeMetadataAdapter
} from "../../src/server/adapters/stubs.js";

describe("Database schema and adapter foundations", () => {
  it("applies the full SQLite schema idempotently with all 16 tables", () => {
    const db = openDatabase(":memory:");
    try {
      applySchema(db);
      const rows = db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
        )
        .all() as Array<{ name: string }>;

      const names = rows.map((r) => r.name);
      expect(names).toEqual([
        "analysis_jobs",
        "analytics_events",
        "cached_transcripts",
        "candidate_moments",
        "clips",
        "email_verifications",
        "minute_ledger",
        "projects",
        "publish_jobs",
        "sessions",
        "social_connections",
        "sources",
        "topup_packs",
        "trial_guards",
        "users",
        "workspace_presets",
        "workspaces"
      ]);
    } finally {
      db.close();
    }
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
