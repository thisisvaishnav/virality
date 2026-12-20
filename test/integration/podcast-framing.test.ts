import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultFramingTemplate } from "../../src/shared/framing.js";
import type {
  ClipDto,
  ProjectMomentsResultDto,
  SourceIngestResultDto
} from "../../src/shared/types.js";
import { bootstrapPgOwner, createPgAppHarness, type PgAppHarness } from "../helpers/pg-app.js";

describe("Podcast & stream framing API, persistence, batch ranking, and re-render state", () => {
  let harness: PgAppHarness;
  let ownerHeaders: Record<string, string>;
  let otherHeaders: Record<string, string>;
  let ownerUserId: string;

  beforeAll(async () => {
    harness = await createPgAppHarness();
    const owner = await bootstrapPgOwner(harness, "podcaster@example.com");
    ownerUserId = owner.userId;
    ownerHeaders = {
      ...owner.headers,
      "content-type": "application/json"
    };
    const other = await bootstrapPgOwner(harness, "other@example.com");
    otherHeaders = {
      ...other.headers,
      "content-type": "application/json"
    };

    // Upgrade owner to Pro so we can test batch counts > 3 and framing overrides
    await harness.ctx.sql`UPDATE accounts SET plan = 'pro' WHERE id = ${ownerUserId}`;
  });

  afterAll(async () => {
    harness.instance.close();
    await harness.ctx.cleanup();
  });

  it("migrates legacy configs, validates geometry & banner rules, increments revision, and tracks funnel events", async () => {
    const app = harness.instance.app;
    const ingestRes = await app.request("/api/sources/upload", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        fileName: "episode-42.mp4",
        mimeType: "video/mp4",
        sizeBytes: 120_000,
        durationHintSec: 600
      })
    });
    expect(ingestRes.status).toBe(201);
    const ingested = (await ingestRes.json()) as SourceIngestResultDto;
    const projectId = ingested.project.id;

    // Strip framing fields to simulate a legacy project config row
    const legacyConfig = {
      clipType: "viral_clips",
      durationMode: "auto",
      durationMinSec: 20,
      durationMaxSec: 60,
      aspectRatio: "9:16",
      language: "en",
      qualityMode: "balanced",
      timeframeStartSec: 0,
      timeframeEndSec: 600,
      autoHook: true,
      smartReframing: true,
      aiMusic: false,
      captionStyle: "bold_lime",
      fontFamily: "Geist",
      primaryColor: "#f8f8f0",
      accentColor: "#c5fa52",
      splitScreenEnabled: false,
      splitScreenPreset: null,
      splitRatio: "50:50"
    };
    await harness.ctx.sql`
      UPDATE projects SET config = ${harness.ctx.sql.json(legacyConfig)} WHERE id = ${projectId}
    `;

    // Reading legacy project migrates defaults cleanly to single centered crop
    const legacyGet = await app.request(`/api/projects/${projectId}`, {
      headers: ownerHeaders
    });
    expect(legacyGet.status).toBe(200);
    const legacyDetails = (await legacyGet.json()) as SourceIngestResultDto;
    expect(legacyDetails.config.framingTemplate?.layout).toBe("single");
    expect(legacyDetails.config.framingRevision).toBe(1);
    expect(legacyDetails.config.captionEnabled).toBe(true);
    expect(legacyDetails.config.bannerEnabled).toBe(false);

    // Reject out-of-bounds geometry server-side
    const badGeom = await app.request(`/api/projects/${projectId}/config`, {
      method: "PUT",
      headers: ownerHeaders,
      body: JSON.stringify({
        ...legacyConfig,
        framingTemplate: {
          version: 1,
          layout: "single",
          tracking: "off",
          regions: [{ id: "cam1", x: 0.75, y: 0, width: 0.5, height: 0.8 }]
        }
      })
    });
    expect(badGeom.status).toBe(400);

    // Reject banner in one-cam mode
    const badBanner = await app.request(`/api/projects/${projectId}/config`, {
      method: "PUT",
      headers: ownerHeaders,
      body: JSON.stringify({
        ...legacyConfig,
        framingTemplate: defaultFramingTemplate("single", "9:16", "off"),
        bannerEnabled: true
      })
    });
    expect(badBanner.status).toBe(400);

    // Save valid stacked 2-cam template with banner + captions ON + requestedClipCount=12
    const stacked = {
      ...defaultFramingTemplate("stacked", "9:16", "face"),
      referenceFrame: { sourceId: ingested.source.id, fraction: 0.36 as const, timestampSec: 216,
        previewWidth: 640, previewHeight: 360 }
    };
    const badReference = await app.request(`/api/projects/${projectId}/config`, {
      method: "PUT", headers: ownerHeaders,
      body: JSON.stringify({ ...legacyConfig, framingTemplate: { ...stacked,
        referenceFrame: { ...stacked.referenceFrame, sourceId: "01234567-0123-4123-8123-0123456789ab" } } })
    });
    expect(badReference.status).toBe(400);
    expect(await badReference.json()).toMatchObject({ error: { code: "INVALID_REFERENCE_FRAME" } });
    const saveRes = await app.request(`/api/projects/${projectId}/config`, {
      method: "PUT",
      headers: ownerHeaders,
      body: JSON.stringify({
        ...legacyConfig,
        framingTemplate: stacked,
        captionEnabled: true,
        bannerEnabled: true,
        requestedClipCount: 12
      })
    });
    expect(saveRes.status).toBe(200);
    const saved = (await saveRes.json()) as SourceIngestResultDto;
    expect(saved.config.framingTemplate?.layout).toBe("stacked");
    expect(saved.config.framingTemplate?.tracking).toBe("face");
    expect(saved.config.framingTemplate?.referenceFrame).toEqual(stacked.referenceFrame);
    expect(saved.config.bannerEnabled).toBe(true);
    expect(saved.config.requestedClipCount).toBe(12);
    expect(saved.config.framingRevision).toBe(2);
    const sought = await app.request(`/api/projects/${projectId}/config`, {
      method: "PUT", headers: ownerHeaders,
      body: JSON.stringify({ ...legacyConfig, framingTemplate: { ...stacked,
        referenceFrame: { ...stacked.referenceFrame, fraction: 0.6, timestampSec: 360 } },
        captionEnabled: true, bannerEnabled: true, requestedClipCount: 12 })
    });
    expect(sought.status).toBe(200);
    const soughtConfig = (await sought.json()) as SourceIngestResultDto;
    expect(soughtConfig.config.framingTemplate?.referenceFrame?.timestampSec).toBe(360);
    expect(soughtConfig.config.framingRevision).toBe(2); // Seeking does not change render geometry.


    // Cross-account access is blocked
    const forbidden = await app.request(`/api/projects/${projectId}`, {
      headers: otherHeaders
    });
    expect(forbidden.status).toBe(404);

    // Run analysis — stub returns fewer than 12 distinct moments so explanation must appear
    const analyzeRes = await app.request(`/api/projects/${projectId}/analyze`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ requestedClipCount: 12 })
    });
    expect(analyzeRes.status).toBe(201);
    const momentsResult = (await analyzeRes.json()) as ProjectMomentsResultDto;
    expect(momentsResult.moments.length).toBeGreaterThan(0);
    expect(momentsResult.moments.length).toBeLessThanOrEqual(12);
    expect(momentsResult.qualityFraming.requestedCount).toBe(12);
    if (momentsResult.moments.length < 12) {
      expect(momentsResult.qualityFraming.fewerResultsExplanation).toContain("12");
    }

    // Render one clip and confirm snapshot & ready download
    const firstMoment = momentsResult.moments[0]!;
    const renderRes = await app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ momentIds: [firstMoment.id] })
    });
    expect(renderRes.status).toBe(202);
    await harness.instance.waitForBackgroundTasks();

    const clipsRes = await app.request(`/api/projects/${projectId}/clips`, {
      headers: ownerHeaders
    });
    const clipsJson = (await clipsRes.json()) as { clips: ClipDto[] };
    const clip = clipsJson.clips[0]!;
    expect(clip.renderStatus).toBe("ready");
    expect(clip.effectiveFraming?.layout).toBe("stacked");
    expect(clip.bannerEnabled).toBe(true);
    expect(clip.needsRerender).toBe(false);

    // Changing project framing increments revision & marks clip needsRerender,
    // while keeping ready MP4 downloadable until re-rendered!
    const updateRes = await app.request(`/api/projects/${projectId}/config`, {
      method: "PUT",
      headers: ownerHeaders,
      body: JSON.stringify({
        ...legacyConfig,
        framingTemplate: defaultFramingTemplate("single", "9:16", "off"),
        captionEnabled: false,
        bannerEnabled: false,
        requestedClipCount: 12
      })
    });
    expect(updateRes.status).toBe(200);
    const updatedCfg = (await updateRes.json()) as SourceIngestResultDto;
    expect(updatedCfg.config.framingRevision).toBe(3);

    const afterEditClip = (await (await app.request(`/api/clips/${clip.id}`, {
      headers: ownerHeaders
    })).json()) as { clip: ClipDto };
    expect(afterEditClip.clip.needsRerender).toBe(true);
    expect(afterEditClip.clip.renderStatus).toBe("ready");

    // Existing ready MP4 stays downloadable
    const dlRes = await app.request(`/api/clips/${clip.id}/download`, {
      headers: ownerHeaders
    });
    expect(dlRes.status).toBe(200);

    // Explicit re-render clears needsRerender and applies new project template
    const rerenderRes = await app.request(`/api/clips/${clip.id}/rerender`, {
      method: "POST",
      headers: ownerHeaders
    });
    expect(rerenderRes.status).toBe(202);
    await harness.instance.waitForBackgroundTasks();

    const rerendered = (await (await app.request(`/api/clips/${clip.id}`, {
      headers: ownerHeaders
    })).json()) as { clip: ClipDto };
    expect(rerendered.clip.renderStatus).toBe("ready");
    expect(rerendered.clip.needsRerender).toBe(false);
    expect(rerendered.clip.effectiveFraming?.layout).toBe("single");
    expect(rerendered.clip.captionEnabled).toBe(false);

    // Verify per-clip framing override & banner text survive save
    const overrideRes = await app.request(`/api/clips/${clip.id}`, {
      method: "PATCH",
      headers: ownerHeaders,
      body: JSON.stringify({
        framingOverride: defaultFramingTemplate("stacked", "9:16", "off"),
        bannerText: "Custom clip headline"
      })
    });
    expect(overrideRes.status).toBe(200);
    const overridden = (await overrideRes.json()) as { clip: ClipDto };
    expect(overridden.clip.framingOverride?.layout).toBe("stacked");
    expect(overridden.clip.bannerText).toBe("Custom clip headline");

    // Verify funnel analytics events contain no raw transcript or media URLs
    const eventsRes = await app.request(`/api/analytics/events?projectId=${projectId}`, {
      headers: ownerHeaders
    });
    const eventsJson = (await eventsRes.json()) as {
      events: Array<{ eventName: string; properties: Record<string, unknown> }>;
    };
    const names = new Set(eventsJson.events.map((e) => e.eventName));
    expect(names.has("source_loaded")).toBe(true);
    expect(names.has("framing_saved")).toBe(true);
    expect(names.has("generation_started")).toBe(true);
    expect(names.has("candidates_shown")).toBe(true);
    expect(names.has("clip_exported")).toBe(true);

    const serialized = JSON.stringify(eventsJson.events);
    expect(serialized).not.toContain("transcript");
    expect(serialized).not.toContain("youtube.com");
  });
});
