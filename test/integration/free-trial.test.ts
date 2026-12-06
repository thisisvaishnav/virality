import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import {
  MutableClock,
  StubEmailAdapter,
  StubTranscriptionScoringAdapter
} from "../../src/server/adapters/stubs.js";
import type { TranscriptionScoringPort } from "../../src/server/adapters/ports.js";

async function signupAndVerify(
  instance: AppInstance,
  emailAdapter: StubEmailAdapter,
  email: string,
  headers?: Record<string, string>
): Promise<{
  cookie: string;
  userId: string;
  workspaceId: string;
}> {
  const signupRes = await instance.app.request("/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({
      email,
      password: "secure-password-123"
    })
  });
  expect(signupRes.status).toBe(201);

  const sent = [...emailAdapter.outbox]
    .reverse()
    .find((item) => item.kind === "verification" && item.to === email.toLowerCase());
  if (!sent || sent.kind !== "verification") {
    throw new Error(`Expected verification email for ${email}`);
  }

  const verifyRes = await instance.app.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ token: sent.token })
  });
  expect(verifyRes.status).toBe(200);
  const cookieHeader = verifyRes.headers.get("set-cookie");
  if (!cookieHeader) {
    throw new Error("Missing session cookie");
  }
  const cookie = cookieHeader.split(";")[0]!;
  const body = (await verifyRes.json()) as {
    user: { id: string };
    activeWorkspace: { id: string };
  };
  return {
    cookie,
    userId: body.user.id,
    workspaceId: body.activeWorkspace.id
  };
}

describe("Free trial guardrails, 24-hour expiry, and locked capabilities", () => {
  let instance: AppInstance | null = null;
  let clock: MutableClock;
  let email: StubEmailAdapter;

  beforeEach(() => {
    clock = new MutableClock("2026-07-01T10:00:00.000Z");
    email = new StubEmailAdapter(clock);
  });

  afterEach(() => {
    instance?.close();
    instance = null;
  });

  it("enforces one trial attempt per verified account and blocks repeat attempts across matching device or IP headers", async () => {
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      enableDevOutbox: true
    });

    const userA = await signupAndVerify(instance, email, "trial.a@example.com", {
      "x-device-id": "device-alpha-01",
      "x-forwarded-for": "198.51.100.25"
    });

    const ingest1 = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: userA.cookie },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    expect(ingest1.status).toBe(201);
    const project1 = ((await ingest1.json()) as { project: { id: string } }).project;

    const analyze1 = await instance.app.request(`/api/projects/${project1.id}/analyze`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: userA.cookie,
        "x-device-id": "device-alpha-01",
        "x-forwarded-for": "198.51.100.25"
      },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    expect(analyze1.status).toBe(201);

    // Same verified account cannot run a second trial analysis
    const ingest2 = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: userA.cookie },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    expect(ingest2.status).toBe(201);
    const project2 = ((await ingest2.json()) as { project: { id: string } }).project;

    const analyze2 = await instance.app.request(`/api/projects/${project2.id}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: userA.cookie },
      body: JSON.stringify({ clipType: "topic_clips" })
    });
    expect(analyze2.status).toBe(403);
    const analyze2Err = (await analyze2.json()) as { error: { code: string; message: string } };
    expect(analyze2Err.error.code).toBe("TRIAL_ATTEMPT_USED");
    expect(analyze2Err.error.message).toMatch(/one.*attempt|upgrade/i);

    // Different email from same x-device-id is blocked by abuse guard
    const sameDeviceSignup = await instance.app.request("/api/auth/signup", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-device-id": "device-alpha-01",
        "x-forwarded-for": "203.0.113.99"
      },
      body: JSON.stringify({
        email: "trial.b@example.com",
        password: "secure-password-123"
      })
    });
    expect(sameDeviceSignup.status).toBe(403);
    const sameDeviceErr = (await sameDeviceSignup.json()) as { error: { code: string } };
    expect(sameDeviceErr.error.code).toBe("TRIAL_ABUSE_GUARD");

    // Different email & device from same x-forwarded-for IP is blocked by abuse guard
    const sameIpSignup = await instance.app.request("/api/auth/signup", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-device-id": "device-beta-99",
        "x-forwarded-for": "198.51.100.25"
      },
      body: JSON.stringify({
        email: "trial.c@example.com",
        password: "secure-password-123"
      })
    });
    expect(sameIpSignup.status).toBe(403);
    const sameIpErr = (await sameIpSignup.json()) as { error: { code: string } };
    expect(sameIpErr.error.code).toBe("TRIAL_ABUSE_GUARD");

    // Different device AND different IP succeeds for a genuinely new user
    const userD = await signupAndVerify(instance, email, "trial.d@example.com", {
      "x-device-id": "device-delta-02",
      "x-forwarded-for": "203.0.113.50"
    });
    expect(userD.userId).toBeTruthy();
  });

  it("rejects trial sources exceeding 10 minutes unless timeframe is trimmed to <= 600s", async () => {
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      enableDevOutbox: true
    });

    const user = await signupAndVerify(instance, email, "cap10m@example.com");

    // long_vid_001 is 2700s (45 min)
    const ingestRes = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=long_vid_001" })
    });
    expect(ingestRes.status).toBe(201);
    const ingested = (await ingestRes.json()) as {
      project: { id: string };
      costPreview: { exceedsTrialCap: boolean };
    };
    expect(ingested.costPreview.exceedsTrialCap).toBe(true);

    // Full 45-min analysis must be rejected for free trial with clear trim/upgrade guidance
    const fullAnalyzeRes = await instance.app.request(
      `/api/projects/${ingested.project.id}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({ clipType: "viral_clips" })
      }
    );
    expect(fullAnalyzeRes.status).toBe(403);
    const capErr = (await fullAnalyzeRes.json()) as {
      error: { code: string; message: string };
    };
    expect(capErr.error.code).toBe("TRIAL_SOURCE_CAP_EXCEEDED");
    expect(capErr.error.message).toMatch(/10.*minute|600/i);
    expect(capErr.error.message).toMatch(/trim/i);

    // Trimming timeframe to 600s (10 min) succeeds and consumes the trial attempt
    const trimmedAnalyzeRes = await instance.app.request(
      `/api/projects/${ingested.project.id}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({
          clipType: "viral_clips",
          timeframeStartSec: 120,
          timeframeEndSec: 720
        })
      }
    );
    expect(trimmedAnalyzeRes.status).toBe(201);
    const trimmedBody = (await trimmedAnalyzeRes.json()) as {
      moments: Array<{ overallScore: number }>;
    };
    expect(trimmedBody.moments.length).toBeLessThanOrEqual(3);
  });

  it("caps trial runs at 3 strong, intentionally diverse clips without near-duplicates or padding", async () => {
    const diverseAndDuplicatePort: TranscriptionScoringPort = {
      async analyze(input) {
        if (input.youtubeVideoId === "two_qualifying") {
          return {
            cues: [{ startSec: 0, endSec: 60, text: "Only two strong clips exist here." }],
            candidates: [
              {
                startSec: 10,
                endSec: 40,
                suggestedStartSec: null,
                suggestedEndSec: null,
                autoFixed: false,
                fixConfidence: "none",
                fixNote: null,
                summary: "Qualifying insight #1",
                oneLineReason: "Strong hook and clarity.",
                weakTraitWarning: null,
                overallScore: 89,
                strengthLabel: "strong",
                hookScore: 90,
                retentionScore: 88,
                emotionScore: 82,
                clarityScore: 91,
                trendScore: 85,
                isWeakerCandidate: false,
                transcriptExcerpt: "First distinct takeaway."
              },
              {
                startSec: 160,
                endSec: 192,
                suggestedStartSec: null,
                suggestedEndSec: null,
                autoFixed: false,
                fixConfidence: "none",
                fixNote: null,
                summary: "Qualifying insight #2",
                oneLineReason: "Clear self-contained explanation.",
                weakTraitWarning: null,
                overallScore: 83,
                strengthLabel: "strong",
                hookScore: 84,
                retentionScore: 82,
                emotionScore: 76,
                clarityScore: 88,
                trendScore: 80,
                isWeakerCandidate: false,
                transcriptExcerpt: "Second distinct takeaway."
              },
              {
                startSec: 260,
                endSec: 285,
                suggestedStartSec: null,
                suggestedEndSec: null,
                autoFixed: false,
                fixConfidence: "none",
                fixNote: null,
                summary: "Below threshold filler",
                oneLineReason: "Weak retention and context.",
                weakTraitWarning: "Strong hook, weak context",
                overallScore: 52,
                strengthLabel: "weak",
                hookScore: 76,
                retentionScore: 44,
                emotionScore: 50,
                clarityScore: 40,
                trendScore: 45,
                isWeakerCandidate: true,
                transcriptExcerpt: "Filler segment."
              }
            ]
          };
        }

        return {
          cues: [{ startSec: 0, endSec: 400, text: "Multi-candidate transcript." }],
          candidates: [
            {
              startSec: 10,
              endSec: 42,
              suggestedStartSec: null,
              suggestedEndSec: null,
              autoFixed: false,
              fixConfidence: "none",
              fixNote: null,
              summary: "Why the opening 3 seconds matter",
              oneLineReason: "Strong contrarian hook.",
              weakTraitWarning: null,
              overallScore: 95,
              strengthLabel: "strong",
              hookScore: 96,
              retentionScore: 94,
              emotionScore: 85,
              clarityScore: 92,
              trendScore: 90,
              isWeakerCandidate: false,
              transcriptExcerpt: "Most creators lose viewers in the first three seconds."
            },
            {
              // Near-duplicate of #1 (heavy overlap + same topic)
              startSec: 13,
              endSec: 45,
              suggestedStartSec: null,
              suggestedEndSec: null,
              autoFixed: false,
              fixConfidence: "none",
              fixNote: null,
              summary: "Why the opening 3 seconds matter (alt cut)",
              oneLineReason: "Overlapping cut of the opening hook.",
              weakTraitWarning: null,
              overallScore: 93,
              strengthLabel: "strong",
              hookScore: 95,
              retentionScore: 92,
              emotionScore: 84,
              clarityScore: 90,
              trendScore: 88,
              isWeakerCandidate: false,
              transcriptExcerpt: "Most creators lose viewers in the first three seconds."
            },
            {
              startSec: 120,
              endSec: 155,
              suggestedStartSec: null,
              suggestedEndSec: null,
              autoFixed: false,
              fixConfidence: "none",
              fixNote: null,
              summary: "Client workspace handoff checklist",
              oneLineReason: "Actionable multi-client ops breakdown.",
              weakTraitWarning: null,
              overallScore: 89,
              strengthLabel: "strong",
              hookScore: 88,
              retentionScore: 90,
              emotionScore: 78,
              clarityScore: 95,
              trendScore: 84,
              isWeakerCandidate: false,
              transcriptExcerpt: "Audit retention, lock presets, then batch weekly review."
            },
            {
              startSec: 250,
              endSec: 282,
              suggestedStartSec: null,
              suggestedEndSec: null,
              autoFixed: false,
              fixConfidence: "none",
              fixNote: null,
              summary: "Studio mic echo laugh reaction",
              oneLineReason: "High emotion comedic payoff.",
              weakTraitWarning: null,
              overallScore: 86,
              strengthLabel: "strong",
              hookScore: 85,
              retentionScore: 84,
              emotionScore: 96,
              clarityScore: 76,
              trendScore: 82,
              isWeakerCandidate: false,
              transcriptExcerpt: "Wait did you charge the client for that echo?"
            },
            {
              startSec: 340,
              endSec: 372,
              suggestedStartSec: null,
              suggestedEndSec: null,
              autoFixed: false,
              fixConfidence: "none",
              fixNote: null,
              summary: "Extra 4th strong candidate",
              oneLineReason: "Solid fourth option.",
              weakTraitWarning: null,
              overallScore: 81,
              strengthLabel: "strong",
              hookScore: 82,
              retentionScore: 80,
              emotionScore: 79,
              clarityScore: 84,
              trendScore: 78,
              isWeakerCandidate: false,
              transcriptExcerpt: "Fourth distinct point."
            }
          ]
        };
      }
    };

    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      transcriptionScoring: diverseAndDuplicatePort,
      enableDevOutbox: true
    });

    // User 1: 5 candidates including near-duplicate -> returns 3 diverse clips (skips #1 alt cut!)
    const user1 = await signupAndVerify(instance, email, "diverse3@example.com");
    const ing1 = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user1.cookie },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    const proj1 = ((await ing1.json()) as { project: { id: string } }).project.id;

    const an1 = await instance.app.request(`/api/projects/${proj1}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user1.cookie },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    expect(an1.status).toBe(201);
    const body1 = (await an1.json()) as {
      moments: Array<{ id: string; summary: string; startSec: number; endSec: number }>;
      qualityFraming: { maxClipsCeiling: number };
    };
    expect(body1.qualityFraming.maxClipsCeiling).toBe(3);
    expect(body1.moments).toHaveLength(3);
    expect(body1.moments.map((m) => m.summary)).toEqual([
      "Why the opening 3 seconds matter",
      "Client workspace handoff checklist",
      "Studio mic echo laugh reaction"
    ]);

    // Render rejects > 3 clips
    const badRender = await instance.app.request(`/api/projects/${proj1}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user1.cookie },
      body: JSON.stringify({ topN: 4 })
    });
    expect(badRender.status).toBe(403);

    // User 2: only 2 qualifying candidates + 1 weak -> returns 2 without padding
    const user2 = await signupAndVerify(instance, email, "sparse2@example.com");
    const ing2 = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user2.cookie },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=two_qualifying" })
    });
    const proj2 = ((await ing2.json()) as { project: { id: string } }).project.id;
    const an2 = await instance.app.request(`/api/projects/${proj2}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user2.cookie },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    expect(an2.status).toBe(201);
    const body2 = (await an2.json()) as {
      moments: Array<{ summary: string }>;
    };
    expect(body2.moments).toHaveLength(2);
    expect(body2.moments.map((m) => m.summary)).toEqual([
      "Qualifying insight #1",
      "Qualifying insight #2"
    ]);
  });

  it("enforces locked capabilities (advanced edit, 1080p, clean export), tracks trial_clip_downloaded & upgrade_clicked, and expires after 24h while keeping projects visible and workspace creation open", async () => {
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      enableDevOutbox: true
    });

    const user = await signupAndVerify(instance, email, "lifecycle@example.com");

    const meInitial = await instance.app.request("/api/auth/me", {
      headers: { cookie: user.cookie }
    });
    const meJson = (await meInitial.json()) as {
      trial: {
        isTrialUser: boolean;
        isExpired: boolean;
        capabilities: {
          canEditBasic: boolean;
          canEditAdvanced: boolean;
          canExport1080p: boolean;
          canCleanExport: boolean;
          canDirectPublish: boolean;
          canCreateWorkspace: boolean;
        };
      };
    };
    expect(meJson.trial.isTrialUser).toBe(true);
    expect(meJson.trial.isExpired).toBe(false);
    expect(meJson.trial.capabilities).toMatchObject({
      canEditBasic: true,
      canEditAdvanced: false,
      canExport1080p: false,
      canCleanExport: false,
      canDirectPublish: false,
      canCreateWorkspace: true
    });

    const ingestRes = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    const projectId = ((await ingestRes.json()) as { project: { id: string } }).project.id;

    const analyzeRes = await instance.app.request(`/api/projects/${projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    expect(analyzeRes.status).toBe(201);

    await instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ topN: 1 })
    });

    let clipId = "";
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const res = await instance.app.request(`/api/projects/${projectId}/clips`, {
        headers: { cookie: user.cookie }
      });
      const body = (await res.json()) as {
        clips: Array<{ id: string; renderStatus: string; resolution: string; watermarked: boolean }>;
      };
      if (body.clips[0]?.renderStatus === "ready") {
        clipId = body.clips[0].id;
        expect(body.clips[0].resolution).toBe("720p");
        expect(body.clips[0].watermarked).toBe(true);
        break;
      }
    }
    expect(clipId).not.toBe("");

    // Trial user CAN edit basic trim & caption text
    const basicEditRes = await instance.app.request(`/api/clips/${clipId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        startSec: 8,
        endSec: 32,
        captionCues: [{ startSec: 8, endSec: 32, text: "Basic trial caption edit." }]
      })
    });
    expect(basicEditRes.status).toBe(200);

    // Trial user CANNOT apply advanced crop or appearance styling
    const advCropRes = await instance.app.request(`/api/clips/${clipId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ cropOffsetX: 25 })
    });
    expect(advCropRes.status).toBe(403);
    expect(((await advCropRes.json()) as { error: { code: string } }).error.code).toBe(
      "TRIAL_UPGRADE_REQUIRED"
    );

    const advStyleRes = await instance.app.request(`/api/clips/${clipId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ appearance: { captionStyle: "high_contrast" } })
    });
    expect(advStyleRes.status).toBe(403);

    // Explicit 1080p / clean export download rejected for trial
    const dl1080 = await instance.app.request(`/api/clips/${clipId}/download?resolution=1080p`, {
      headers: { cookie: user.cookie }
    });
    expect(dl1080.status).toBe(403);

    const dlClean = await instance.app.request(`/api/clips/${clipId}/download?clean=1`, {
      headers: { cookie: user.cookie }
    });
    expect(dlClean.status).toBe(403);

    // Valid 720p watermarked download succeeds and emits trial_clip_downloaded
    const dlOk = await instance.app.request(`/api/clips/${clipId}/download`, {
      headers: { cookie: user.cookie }
    });
    expect(dlOk.status).toBe(200);
    expect(dlOk.headers.get("x-virality-resolution")).toBe("720p");
    expect(dlOk.headers.get("x-virality-watermarked")).toBe("true");

    // Track upgrade_clicked via analytics endpoint
    const trackUpgradeRes = await instance.app.request("/api/analytics/events", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        eventName: "upgrade_clicked",
        projectId,
        properties: { source: "contextual_paywall", feature: "clean_export" }
      })
    });
    expect(trackUpgradeRes.status).toBe(201);

    const events = instance.services.db
      .prepare(`SELECT event_name FROM analytics_events WHERE user_id = ?`)
      .all(user.userId) as Array<{ event_name: string }>;
    expect(events.map((e) => e.event_name)).toContain("trial_clip_downloaded");
    expect(events.map((e) => e.event_name)).toContain("upgrade_clicked");

    // Advance clock by 24 hours -> trial & project expire
    clock.advanceHours(24);

    // Project remains visible in Dashboard and ProjectReview clearly marked as expired
    const listProjectsRes = await instance.app.request("/api/projects", {
      headers: { cookie: user.cookie }
    });
    expect(listProjectsRes.status).toBe(200);
    const listed = (await listProjectsRes.json()) as {
      projects: Array<{ id: string; status: string; isExpired: boolean }>;
    };
    expect(listed.projects).toHaveLength(1);
    expect(listed.projects[0]?.status).toBe("expired");
    expect(listed.projects[0]?.isExpired).toBe(true);

    const momentsAfterExpiry = await instance.app.request(
      `/api/projects/${projectId}/moments`,
      { headers: { cookie: user.cookie } }
    );
    expect(momentsAfterExpiry.status).toBe(200);
    const momentsJson = (await momentsAfterExpiry.json()) as {
      project: { status: string; isExpired: boolean };
      moments: unknown[];
    };
    expect(momentsJson.project.status).toBe("expired");
    expect(momentsJson.project.isExpired).toBe(true);
    expect(momentsJson.moments).toHaveLength(3);

    // Actions on expired project/clips are locked (403 TRIAL_EXPIRED)
    const dlExpired = await instance.app.request(`/api/clips/${clipId}/download`, {
      headers: { cookie: user.cookie }
    });
    expect(dlExpired.status).toBe(403);
    expect(((await dlExpired.json()) as { error: { code: string } }).error.code).toBe(
      "TRIAL_EXPIRED"
    );

    const editExpired = await instance.app.request(`/api/clips/${clipId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ startSec: 9 })
    });
    expect(editExpired.status).toBe(403);

    const renderExpired = await instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ topN: 1 })
    });
    expect(renderExpired.status).toBe(403);

    // Creating/preparing workspaces remains allowed even after trial expiry!
    const createWsRes = await instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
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

  it("restores the free trial attempt when Virality analysis fails and gates AI Music behind paid plans", async () => {
    let shouldFailAnalysis = true;
    const baseScoring = new StubTranscriptionScoringAdapter();
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      transcriptionScoring: {
        analyze: async (input) => {
          if (shouldFailAnalysis) {
            throw new Error("Simulated upstream transcription failure");
          }
          return baseScoring.analyze(input);
        }
      }
    });

    const user = await signupAndVerify(
      instance,
      email,
      "trial.recover@example.com"
    );

    const ingestRes = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=short_vid_1" })
    });
    expect(ingestRes.status).toBe(201);
    const projectId = ((await ingestRes.json()) as { project: { id: string } }).project.id;

    // 1. AI Music is gated on Free Trial when starting a run
    const aiMusicCfgRes = await instance.app.request(
      `/api/projects/${projectId}/config`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({
          clipType: "viral_clips",
          durationMode: "auto",
          aspectRatio: "9:16",
          language: "en",
          timeframeStartSec: 0,
          timeframeEndSec: 480,
          autoHook: true,
          smartReframing: true,
          aiMusic: true,
          captionStyle: "bold_lime",
          splitScreenEnabled: false,
          splitScreenPreset: null,
          splitRatio: "50:50"
        })
      }
    );
    expect(aiMusicCfgRes.status).toBe(200);

    const aiMusicBlocked = await instance.app.request(
      `/api/projects/${projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({})
      }
    );
    expect(aiMusicBlocked.status).toBe(403);
    const aiMusicErr = (await aiMusicBlocked.json()) as {
      error: { code: string; details?: { feature?: string } };
    };
    expect(aiMusicErr.error.code).toBe("TRIAL_UPGRADE_REQUIRED");
    expect(aiMusicErr.error.details?.feature).toBe("ai_music");

    // Turn AI Music back off for Free Trial run
    await instance.app.request(`/api/projects/${projectId}/config`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        clipType: "viral_clips",
        durationMode: "auto",
        aspectRatio: "9:16",
        language: "en",
        timeframeStartSec: 0,
        timeframeEndSec: 480,
        autoHook: true,
        smartReframing: true,
        aiMusic: false,
        captionStyle: "bold_lime",
        splitScreenEnabled: false,
        splitScreenPreset: null,
        splitRatio: "50:50"
      })
    });

    // 2. Virality-caused analysis failure must refund minutes AND restore trial attempt
    const failedAnalyze = await instance.app.request(
      `/api/projects/${projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({})
      }
    );
    expect(failedAnalyze.status).toBe(500);

    const meAfterFail = await instance.app.request("/api/auth/me", {
      headers: { cookie: user.cookie }
    });
    const meJson = (await meAfterFail.json()) as {
      trial: { hasUsedAttempt: boolean; capabilities: { canAnalyze: boolean } };
    };
    expect(meJson.trial.hasUsedAttempt).toBe(false);
    expect(meJson.trial.capabilities.canAnalyze).toBe(true);

    // 3. User can retry their one free attempt successfully
    shouldFailAnalysis = false;
    const retryAnalyze = await instance.app.request(
      `/api/projects/${projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({})
      }
    );
    expect(retryAnalyze.status).toBe(201);
  });
});
