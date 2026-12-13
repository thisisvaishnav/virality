import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { ScoredCandidate } from "../../src/server/adapters/ports.js";
import {
  bootstrapPgOwner,
  createPgAppHarness,
  type PgAppHarness
} from "../helpers/pg-app.js";

function makeScoredCandidate(overrides: Partial<ScoredCandidate>): ScoredCandidate {
  return {
    startSec: 10,
    endSec: 40,
    suggestedStartSec: null,
    suggestedEndSec: null,
    autoFixed: false,
    fixConfidence: "none",
    fixNote: null,
    summary: "Default summary",
    oneLineReason: "Good hook",
    weakTraitWarning: null,
    overallScore: 85,
    strengthLabel: "strong",
    hookScore: 85,
    retentionScore: 85,
    emotionScore: 80,
    clarityScore: 85,
    trendScore: 80,
    isWeakerCandidate: false,
    transcriptExcerpt: "Unique excerpt text",
    ...overrides
  };
}

describe("Free trial guardrails, 24-hour expiry, and locked capabilities", () => {
  let harness: PgAppHarness;

  beforeEach(async () => {
    harness = await createPgAppHarness({
      initialIso: "2026-07-01T10:00:00.000Z",
      enableDevOutbox: true
    });
  });

  afterEach(async () => {
    harness.instance.close();
    await harness.ctx.cleanup();
  });

  it("enforces one trial attempt per verified account, sets trial_ineligible on matching device or IP headers, and prevents repeat attempts", async () => {
    const headersA = {
      "x-device-id": "device-alpha-01",
      "x-forwarded-for": "198.51.100.25"
    };
    const userA = await bootstrapPgOwner(harness, "trial.a@example.com", {
      headers: headersA
    });

    const ingest1 = await harness.instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", ...userA.headers },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    expect(ingest1.status).toBe(201);
    const ing1Body = (await ingest1.json()) as {
      source: { id: string };
      project: { id: string };
    };

    const trial = harness.instance.services.trial;
    await trial.assertTrialAnalysisEligible({
      userId: userA.userId,
      selectedDurationSec: 480,
      fingerprint: {
        deviceIdHash: null,
        ipHash: null
      }
    });

    await trial.consumeTrialAttempt({
      userId: userA.userId,
      projectId: ing1Body.project.id,
      sourceId: ing1Body.source.id
    });

    // Same verified account cannot run a second trial analysis
    await expect(
      trial.assertTrialAnalysisEligible({
        userId: userA.userId,
        selectedDurationSec: 300
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "TRIAL_ATTEMPT_USED"
    });

    // Different email from same x-device-id bootstraps with trialIneligible=true and is blocked
    const sameDeviceOwner = await bootstrapPgOwner(harness, "trial.b@example.com", {
      headers: {
        "x-device-id": "device-alpha-01",
        "x-forwarded-for": "203.0.113.99"
      }
    });
    const meSameDevice = await harness.instance.app.request("/api/auth/me", {
      headers: sameDeviceOwner.headers
    });
    expect(meSameDevice.status).toBe(200);
    const sameDeviceBody = (await meSameDevice.json()) as {
      user: { trialIneligible?: boolean };
      trial: { trialIneligible?: boolean; capabilities: { canAnalyze: boolean } };
    };
    expect(sameDeviceBody.user.trialIneligible).toBe(true);
    expect(sameDeviceBody.trial.trialIneligible).toBe(true);
    expect(sameDeviceBody.trial.capabilities.canAnalyze).toBe(false);

    await expect(
      trial.assertTrialAnalysisEligible({
        userId: sameDeviceOwner.userId,
        selectedDurationSec: 300
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "TRIAL_ABUSE_GUARD"
    });

    // Different email & device from same x-forwarded-for IP is also marked trial_ineligible and blocked
    const sameIpOwner = await bootstrapPgOwner(harness, "trial.c@example.com", {
      headers: {
        "x-device-id": "device-beta-99",
        "x-forwarded-for": "198.51.100.25"
      }
    });
    await expect(
      trial.assertTrialAnalysisEligible({
        userId: sameIpOwner.userId,
        selectedDurationSec: 300
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "TRIAL_ABUSE_GUARD"
    });

    // Different device AND different IP is eligible
    const userD = await bootstrapPgOwner(harness, "trial.d@example.com", {
      headers: {
        "x-device-id": "device-delta-02",
        "x-forwarded-for": "203.0.113.50"
      }
    });
    await expect(
      trial.assertTrialAnalysisEligible({
        userId: userD.userId,
        selectedDurationSec: 300
      })
    ).resolves.toBeUndefined();
  });

  it("rejects trial sources exceeding 10 minutes unless timeframe is trimmed to <= 600s", async () => {
    const owner = await bootstrapPgOwner(harness, "cap10m@example.com");

    // long_vid_001 is 2700s (45 min)
    const ingestRes = await harness.instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=long_vid_001" })
    });
    expect(ingestRes.status).toBe(201);
    const ingested = (await ingestRes.json()) as {
      source: { id: string };
      project: { id: string };
      costPreview: { exceedsTrialCap: boolean };
    };
    expect(ingested.costPreview.exceedsTrialCap).toBe(true);

    const trial = harness.instance.services.trial;
    await expect(
      trial.assertTrialAnalysisEligible({
        userId: owner.userId,
        selectedDurationSec: 2700
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "TRIAL_SOURCE_CAP_EXCEEDED"
    });

    // Trimming timeframe to 600s (10 min) via PUT /api/projects/:id/config passes the cap check
    const saveRes = await harness.instance.app.request(
      `/api/projects/${ingested.project.id}/config`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({
          clipType: "viral_clips",
          durationMode: "auto",
          aspectRatio: "9:16",
          language: "en",
          timeframeStartSec: 120,
          timeframeEndSec: 720,
          autoHook: true,
          smartReframing: true,
          aiMusic: false,
          captionStyle: "bold_lime",
          splitScreenEnabled: false,
          splitScreenPreset: null,
          splitRatio: "50:50"
        })
      }
    );
    expect(saveRes.status).toBe(200);
    const saved = (await saveRes.json()) as {
      costPreview: { exceedsTrialCap: boolean; selectedDurationSec: number };
    };
    expect(saved.costPreview.selectedDurationSec).toBe(600);
    expect(saved.costPreview.exceedsTrialCap).toBe(false);

    await expect(
      trial.assertTrialAnalysisEligible({
        userId: owner.userId,
        selectedDurationSec: 600
      })
    ).resolves.toBeUndefined();
  });

  it("caps trial runs at 3 strong, intentionally diverse clips without near-duplicates or padding", () => {
    const trial = harness.instance.services.trial;
    const candidates: ScoredCandidate[] = [
      makeScoredCandidate({
        startSec: 10,
        endSec: 42,
        overallScore: 95,
        summary: "Why the opening 3 seconds matter",
        transcriptExcerpt: "Most creators lose viewers in the first three seconds."
      }),
      makeScoredCandidate({
        // Near-duplicate of #1
        startSec: 13,
        endSec: 45,
        overallScore: 93,
        summary: "Why the opening 3 seconds matter (alt cut)",
        transcriptExcerpt: "Most creators lose viewers in the first three seconds."
      }),
      makeScoredCandidate({
        startSec: 120,
        endSec: 155,
        overallScore: 89,
        summary: "Client workspace handoff checklist",
        transcriptExcerpt: "Audit retention, lock presets, then batch weekly review."
      }),
      makeScoredCandidate({
        startSec: 250,
        endSec: 282,
        overallScore: 86,
        summary: "Studio mic echo laugh reaction",
        transcriptExcerpt: "Wait did you charge the client for that echo?"
      }),
      makeScoredCandidate({
        startSec: 340,
        endSec: 372,
        overallScore: 81,
        summary: "Extra 4th strong candidate",
        transcriptExcerpt: "Fourth distinct point."
      })
    ];

    const selected = trial.selectDiverseTrialCandidates(candidates);
    expect(selected).toHaveLength(3);
    expect(selected.map((c) => c.summary)).toEqual([
      "Why the opening 3 seconds matter",
      "Client workspace handoff checklist",
      "Studio mic echo laugh reaction"
    ]);

    const sparse = trial.selectDiverseTrialCandidates(candidates.slice(0, 2));
    expect(sparse).toHaveLength(1);
  });

  it("enforces locked capabilities (AI music, >3 render, advanced edit, 1080p/clean export, publish), restores failed attempts, and expires after 24h while keeping projects visible and workspace creation open", async () => {
    const owner = await bootstrapPgOwner(harness, "lifecycle@example.com");
    const trial = harness.instance.services.trial;

    const meInitial = await harness.instance.app.request("/api/auth/me", {
      headers: owner.headers
    });
    const meJson = (await meInitial.json()) as {
      trial: {
        isTrialUser: boolean;
        isExpired: boolean;
        capabilities: {
          canEditBasic: boolean;
          canEditAdvanced: boolean;
          canUseAiMusic: boolean;
          canExport1080p: boolean;
          canCleanExport: boolean;
          canDirectPublish: boolean;
          canCreateWorkspace: boolean;
        };
      };
    };
    expect(meJson.trial).toEqual(await trial.getTrialStatus(owner.userId));
    expect(meJson.trial.isTrialUser).toBe(true);
    expect(meJson.trial.isExpired).toBe(false);
    expect(meJson.trial.capabilities).toMatchObject({
      canEditBasic: true,
      canEditAdvanced: false,
      canUseAiMusic: false,
      canExport1080p: false,
      canCleanExport: false,
      canDirectPublish: false,
      canCreateWorkspace: true
    });

    // Capability guards
    await expect(
      trial.assertAiMusicAllowed({ userId: owner.userId, aiMusic: true })
    ).rejects.toMatchObject({ status: 403, code: "TRIAL_UPGRADE_REQUIRED" });
    await expect(
      trial.assertRenderCountAllowed(owner.userId, 4)
    ).rejects.toMatchObject({ status: 403, code: "TRIAL_CLIP_LIMIT_EXCEEDED" });
    await expect(
      trial.assertClipEditAllowed({
        userId: owner.userId,
        currentCropOffsetX: 0,
        nextCropOffsetX: 25,
        currentAppearance: {
          captionStyle: "bold_lime",
          fontFamily: "Geist",
          primaryColor: "#f8f8f0",
          accentColor: "#c5fa52"
        },
        nextAppearance: undefined
      })
    ).rejects.toMatchObject({ status: 403, code: "TRIAL_UPGRADE_REQUIRED" });
    await expect(
      trial.assertDownloadOptionAllowed({
        userId: owner.userId,
        requestedResolution: "1080p"
      })
    ).rejects.toMatchObject({ status: 403, code: "TRIAL_UPGRADE_REQUIRED" });
    await expect(
      trial.assertDownloadOptionAllowed({
        userId: owner.userId,
        requestedClean: true
      })
    ).rejects.toMatchObject({ status: 403, code: "TRIAL_UPGRADE_REQUIRED" });
    await expect(trial.assertPublishAllowed(owner.userId)).rejects.toMatchObject({
      status: 403,
      code: "TRIAL_UPGRADE_REQUIRED"
    });

    // Ingest source into trial project
    const ingestRes = await harness.instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    expect(ingestRes.status).toBe(201);
    const ingested = (await ingestRes.json()) as {
      source: { id: string };
      project: { id: string };
    };

    // Consume trial attempt, then restore it on simulated failure
    await trial.consumeTrialAttempt({
      userId: owner.userId,
      projectId: ingested.project.id,
      sourceId: ingested.source.id
    });
    const usedStatus = await trial.getTrialStatus(owner.userId);
    const usedSession = await harness.instance.app.request("/api/auth/me", { headers: owner.headers });
    expect(await usedSession.json()).toMatchObject({ trial: usedStatus });
    expect(usedStatus.hasUsedAttempt).toBe(true);

    await trial.restoreTrialAttemptOnFailure({
      userId: owner.userId,
      projectId: ingested.project.id,
      sourceId: ingested.source.id
    });
    expect((await trial.getTrialStatus(owner.userId)).hasUsedAttempt).toBe(false);

    // Re-consume attempt cleanly for 24h expiry test
    await trial.consumeTrialAttempt({
      userId: owner.userId,
      projectId: ingested.project.id,
      sourceId: ingested.source.id
    });

    // Track upgrade_clicked via analytics endpoint
    const trackUpgradeRes = await harness.instance.app.request("/api/analytics/events", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        eventName: "upgrade_clicked",
        projectId: ingested.project.id,
        properties: { source: "contextual_paywall", feature: "clean_export" }
      })
    });
    expect(trackUpgradeRes.status).toBe(201);

    const events = await harness.ctx.sql<Array<{ event_name: string }>>`
      SELECT event_name FROM analytics_events WHERE account_id = ${owner.userId}
    `;
    expect(events.map((e) => e.event_name)).toContain("upgrade_clicked");

    // Advance clock by 24 hours -> trial & project expire
    harness.clock.advanceHours(24);

    // Project remains visible via GET /api/projects clearly marked as expired
    const listProjectsRes = await harness.instance.app.request("/api/projects", {
      headers: owner.headers
    });
    expect(listProjectsRes.status).toBe(200);
    const listed = (await listProjectsRes.json()) as {
      projects: Array<{ id: string; status: string; isExpired: boolean }>;
    };
    expect(listed.projects).toHaveLength(1);
    expect(listed.projects[0]?.status).toBe("expired");
    expect(listed.projects[0]?.isExpired).toBe(true);

    // Expired project/clip guards reject mutations
    await expect(
      trial.assertProjectNotExpired(ingested.project.id, owner.userId)
    ).rejects.toMatchObject({ status: 403, code: "TRIAL_EXPIRED" });

    const dummyClipId = randomUUID();
    await expect(
      trial.assertClipNotExpired(dummyClipId, ingested.project.id, owner.userId)
    ).rejects.toMatchObject({ status: 403, code: "TRIAL_EXPIRED" });

    // Creating/preparing workspaces remains allowed even after trial expiry
    const createWsRes = await harness.instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        name: "Prepared Client Channel",
        creatorName: "Jordan"
      })
    });
    expect(createWsRes.status).toBe(201);
    const wsJson = (await createWsRes.json()) as {
      workspace: { id: string; name: string; creatorName: string };
    };
    expect(wsJson.workspace.name).toBe("Prepared Client Channel");
    expect(wsJson.workspace.creatorName).toBe("Jordan");
  });

  it("runs full HTTP /analyze -> /render -> /clips lifecycle end-to-end on Postgres", async () => {
    const owner = await bootstrapPgOwner(harness, "full.trial.e2e@example.com");

    const ingestRes = await harness.instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    expect(ingestRes.status).toBe(201);
    const ingested = (await ingestRes.json()) as {
      project: { id: string; isTrial: boolean };
    };
    expect(ingested.project.isTrial).toBe(true);

    // Analysis works once on free trial and caps moments at <= 3
    const analyzeRes = await harness.instance.app.request(
      `/api/projects/${ingested.project.id}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
      }
    );
    expect(analyzeRes.status).toBe(201);
    const analyzed = (await analyzeRes.json()) as {
      moments: Array<{ id: string }>;
    };
    expect(analyzed.moments.length).toBeGreaterThanOrEqual(1);
    expect(analyzed.moments.length).toBeLessThanOrEqual(3);

    // Rendering 4 clips is rejected with 403 TRIAL_CLIP_LIMIT_EXCEEDED
    const tooManyRender = await harness.instance.app.request(
      `/api/projects/${ingested.project.id}/render`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ topN: 4 })
      }
    );
    expect(tooManyRender.status).toBe(403);
    expect(((await tooManyRender.json()) as { error: { code: string } }).error.code).toBe(
      "TRIAL_CLIP_LIMIT_EXCEEDED"
    );

    // Render topN=1 succeeds at 720p watermarked
    const renderRes = await harness.instance.app.request(
      `/api/projects/${ingested.project.id}/render`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ topN: 1 })
      }
    );
    expect(renderRes.status).toBe(202);

    let clipId = "";
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
      const clipsRes = await harness.instance.app.request(
        `/api/projects/${ingested.project.id}/clips`,
        { headers: owner.headers }
      );
      const clipsJson = (await clipsRes.json()) as {
        clips: Array<{
          id: string;
          renderStatus: string;
          resolution: string;
          watermarked: boolean;
        }>;
      };
      if (clipsJson.clips[0]?.renderStatus === "ready") {
        clipId = clipsJson.clips[0].id;
        expect(clipsJson.clips[0].resolution).toBe("720p");
        expect(clipsJson.clips[0].watermarked).toBe(true);
        break;
      }
    }
    expect(clipId).not.toBe("");

    // Clean download rejected on trial, standard 720p watermarked download succeeds
    const cleanDl = await harness.instance.app.request(
      `/api/clips/${clipId}/download?clean=1`,
      { headers: owner.headers }
    );
    expect(cleanDl.status).toBe(403);

    const stdDl = await harness.instance.app.request(`/api/clips/${clipId}/download`, {
      headers: owner.headers
    });
    expect(stdDl.status).toBe(200);
    expect(stdDl.headers.get("x-virality-resolution")).toBe("720p");
    expect(stdDl.headers.get("x-virality-watermarked")).toBe("true");
  });
});
