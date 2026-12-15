import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StubSocialPublishAdapter } from "../../src/server/adapters/stubs.js";
import type {
  BoardResponseDto,
  PublishPrepareResponseDto
} from "../../src/shared/types.js";
import {
  bootstrapPgOwner,
  createPgAppHarness,
  type BootstrappedOwner,
  type PgAppHarness
} from "../helpers/pg-app.js";

async function createPaidOwner(
  harness: PgAppHarness,
  emailAddress: string
): Promise<BootstrappedOwner> {
  const owner = await bootstrapPgOwner(harness, emailAddress);

  const upgradeRes = await harness.instance.app.request("/api/billing/checkout", {
    method: "POST",
    headers: { "content-type": "application/json", ...owner.headers },
    body: JSON.stringify({ plan: "pro", interval: "monthly" })
  });
  expect(upgradeRes.status).toBe(200);

  return owner;
}

async function createAnalyzedAndRenderedProject(
  harness: PgAppHarness,
  headers: { authorization: string },
  options?: {
    workspaceId?: string;
    youtubeUrl?: string;
    topN?: number;
    overrideClipType?: "viral_clips" | "memorable_phrases" | "topic_clips";
    editMoment?: boolean;
  }
): Promise<{ projectId: string; clipIds: string[] }> {
  const ingestRes = await harness.instance.app.request("/api/sources/youtube", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({
      url: options?.youtubeUrl ?? "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      ...(options?.workspaceId ? { workspaceId: options.workspaceId } : {})
    })
  });
  expect(ingestRes.status).toBe(201);
  const ingested = (await ingestRes.json()) as {
    project: { id: string };
    config: Record<string, unknown>;
  };

  if (options?.overrideClipType) {
    const cfgRes = await harness.instance.app.request(`/api/projects/${ingested.project.id}/config`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({
        clipType: options.overrideClipType,
        durationMode: ingested.config.durationMode,
        durationMinSec: ingested.config.durationMinSec,
        durationMaxSec: ingested.config.durationMaxSec,
        aspectRatio: ingested.config.aspectRatio,
        language: ingested.config.language,
        qualityMode: ingested.config.qualityMode,
        timeframeStartSec: ingested.config.timeframeStartSec,
        timeframeEndSec: ingested.config.timeframeEndSec,
        autoHook: ingested.config.autoHook,
        smartReframing: ingested.config.smartReframing,
        aiMusic: ingested.config.aiMusic,
        captionStyle: ingested.config.captionStyle,
        splitScreenEnabled: ingested.config.splitScreenEnabled,
        splitScreenPreset: ingested.config.splitScreenPreset,
        splitRatio: ingested.config.splitRatio
      })
    });
    expect(cfgRes.status).toBe(200);
  }

  const analyzeRes = await harness.instance.app.request(
    `/api/projects/${ingested.project.id}/analyze`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({})
    }
  );
  expect(analyzeRes.status).toBe(201);
  const analyzed = (await analyzeRes.json()) as {
    moments: Array<{ id: string; startSec: number; endSec: number }>;
  };

  if (options?.editMoment && analyzed.moments[0]) {
    const patchMoment = await harness.instance.app.request(
      `/api/projects/${ingested.project.id}/moments/${analyzed.moments[0].id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({
          startSec: analyzed.moments[0].startSec + 1,
          endSec: analyzed.moments[0].endSec - 1
        })
      }
    );
    expect(patchMoment.status).toBe(200);
  }

  const renderRes = await harness.instance.app.request(
    `/api/projects/${ingested.project.id}/render`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ topN: options?.topN ?? 2 })
    }
  );
  expect(renderRes.status).toBe(202);

  for (let attempt = 0; attempt < 40; attempt++) {
    await new Promise((r) => setTimeout(r, 15));
    const clipsRes = await harness.instance.app.request(
      `/api/projects/${ingested.project.id}/clips`,
      { headers }
    );
    const clipsBody = (await clipsRes.json()) as {
      clips: Array<{ id: string; renderStatus: string }>;
    };
    if (clipsBody.clips.length > 0 && clipsBody.clips.every((c) => c.renderStatus === "ready")) {
      return {
        projectId: ingested.project.id,
        clipIds: clipsBody.clips.map((c) => c.id)
      };
    }
  }

  throw new Error("Timed out waiting for clip renders");
}

describe("Operations Approval Board, Unified Publishing, Advisory Recommendations & Auto-Generate", () => {
  let harness: PgAppHarness;
  let socialPublish: StubSocialPublishAdapter;

  beforeEach(async () => {
    harness = await createPgAppHarness({
      initialIso: "2026-07-10T10:00:00.000Z"
    });
    socialPublish = new StubSocialPublishAdapter(harness.clock);
    // Attach socialPublish by re-creating with custom socialPublish (keeps same clock)
    harness.instance.close();
    await harness.ctx.cleanup();
    harness = await createPgAppHarness({
      clock: harness.clock,
      socialPublish
    });
  });

  afterEach(async () => {
    harness.instance.close();
    // A test can finish just after enqueueing a render. Drain it before the
    // fixture drops its schema under an in-flight Postgres transaction.
    await harness.instance.waitForBackgroundTasks();
    await harness.ctx.cleanup();
  });

  it("manages clips across Ready, Needs Review, Approved, Scheduled, and Published on the active workspace board", async () => {
    const owner = await createPaidOwner(harness, "board.ops@example.com");

    const { projectId, clipIds } = await createAnalyzedAndRenderedProject(
      harness,
      owner.headers,
      {
        workspaceId: owner.defaultWorkspaceId,
        topN: 2
      }
    );
    expect(clipIds).toHaveLength(2);

    const boardRes = await harness.instance.app.request("/api/board", {
      headers: owner.headers
    });
    expect(boardRes.status).toBe(200);
    const board = (await boardRes.json()) as BoardResponseDto;

    expect(board.workspace.id).toBe(owner.defaultWorkspaceId);
    expect(board.counts.totalClips).toBe(2);
    expect(board.counts.ready).toBe(2);
    expect(board.projectsNeedingApproval.some((p) => p.id === projectId)).toBe(true);

    // Move clip 1 -> needs_review, clip 2 -> approved
    const toReviewRes = await harness.instance.app.request(
      `/api/clips/${clipIds[0]}/approval`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ approvalStatus: "needs_review" })
      }
    );
    expect(toReviewRes.status).toBe(200);
    const toReviewBody = (await toReviewRes.json()) as { clip: { approvalStatus: string } };
    expect(toReviewBody.clip.approvalStatus).toBe("needs_review");

    const toApprovedRes = await harness.instance.app.request(
      `/api/clips/${clipIds[1]}/approval`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ approvalStatus: "approved" })
      }
    );
    expect(toApprovedRes.status).toBe(200);

    // Filter by status=approved returns only clip 2 while counts reflect full workspace
    const filteredRes = await harness.instance.app.request("/api/board?status=approved", {
      headers: owner.headers
    });
    expect(filteredRes.status).toBe(200);
    const filteredBoard = (await filteredRes.json()) as BoardResponseDto;
    expect(filteredBoard.clips).toHaveLength(1);
    expect(filteredBoard.clips[0]?.id).toBe(clipIds[1]);
    expect(filteredBoard.counts.needsReview).toBe(1);
    expect(filteredBoard.counts.approved).toBe(1);
  });

  it("cannot mark a ready clip scheduled or published without a publish job", async () => {
    const owner = await createPaidOwner(harness, "publish.status@example.com");
    const { clipIds } = await createAnalyzedAndRenderedProject(harness, owner.headers, {
      workspaceId: owner.defaultWorkspaceId,
      topN: 1
    });
    const [clipId] = clipIds;
    expect(clipId).toBeDefined();

    for (const approvalStatus of ["scheduled", "published"]) {
      const response = await harness.instance.app.request(`/api/clips/${clipId}/approval`, {
        method: "PATCH",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ approvalStatus })
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: { code: "PUBLISH_STATUS_IMMUTABLE" }
      });
    }

    const response = await harness.instance.app.request("/api/board", { headers: owner.headers });
    expect(response.status).toBe(200);
    const board = (await response.json()) as BoardResponseDto;
    expect(board.clips.find((clip) => clip.id === clipId)).toMatchObject({
      approvalStatus: "ready",
      publishJobs: []
    });
    expect(socialPublish.publishedPosts).toHaveLength(0);
  });

  it("generates side-by-side YT/IG copy + advisory posting times, enforces lazy OAuth per workspace, publishes/schedules both or individually, and tracks analytics", async () => {
    const owner = await createPaidOwner(harness, "publish.flow@example.com");

    // Set workspace postingSchedule on a new client workspace
    const wsRes = await harness.instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        name: "Creator Beta",
        creatorName: "Maya Lin",
        postingSchedule: {
          timezone: "America/Los_Angeles",
          preferredDays: ["Tue", "Thu"],
          preferredTimes: ["09:00"],
          cadenceNote: "Twice weekly morning drops"
        },
        activate: true
      })
    });
    expect(wsRes.status).toBe(201);
    const { workspace: betaWs } = (await wsRes.json()) as { workspace: { id: string } };

    // Connect default workspace to a DIFFERENT handle to verify active workspace isolation
    await harness.instance.app.request(
      `/api/workspaces/${owner.defaultWorkspaceId}/connections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({
          platform: "youtube",
          accountLabel: "Default YT",
          handle: "@default_wrong_account"
        })
      }
    );

    const { clipIds } = await createAnalyzedAndRenderedProject(harness, owner.headers, {
      workspaceId: betaWs.id,
      topN: 2
    });
    const clipA = clipIds[0]!;
    const clipB = clipIds[1]!;

    // 1. Prepare publish returns side-by-side YT & IG suggestions + advisory times, TikTok excluded
    const prepRes = await harness.instance.app.request(`/api/clips/${clipA}/publish-prepare`, {
      headers: owner.headers
    });
    expect(prepRes.status).toBe(200);
    const prep = (await prepRes.json()) as PublishPrepareResponseDto;
    expect(prep.suggestions.youtube.title).toContain("#Shorts");
    expect(prep.suggestions.instagram.hashtags).toContain("#Reels");
    expect(prep.advisoryPostingTimes.youtube).toEqual(["11:30 UTC", "16:00 UTC", "19:30 UTC"]);
    expect(prep.advisoryPostingTimes.overridesWorkspaceSchedule).toBe(false);
    expect(prep.excludedPlatforms).toContain("tiktok");
    expect(prep.socialConnections).toHaveLength(0);

    // 2. Pressing Publish before Beta workspace is connected triggers lazy OAuth requirement (never posts to Default YT)
    const missingConnRes = await harness.instance.app.request(`/api/clips/${clipA}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        workspaceId: betaWs.id,
        targets: [
          {
            platform: "youtube",
            title: "Edited YT Shorts Title",
            description: "Edited YT description",
            hashtags: ["#Shorts", "#Edited"]
          },
          {
            platform: "instagram",
            title: "Edited IG Title",
            description: "Edited IG caption",
            hashtags: ["#Reels", "#Creator"]
          }
        ]
      })
    });
    expect(missingConnRes.status).toBe(409);
    const missingBody = (await missingConnRes.json()) as {
      error: { code: string; details: { missingPlatforms: string[]; workspaceId: string } };
    };
    expect(missingBody.error.code).toBe("SOCIAL_CONNECTION_REQUIRED");
    expect(missingBody.error.details.workspaceId).toBe(betaWs.id);
    expect(missingBody.error.details.missingPlatforms).toEqual(["youtube", "instagram"]);
    expect(socialPublish.publishedPosts).toHaveLength(0);

    // 3. Connect Beta workspace lazily and publish both YT + IG together
    await harness.instance.app.request(`/api/workspaces/${betaWs.id}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        platform: "youtube",
        accountLabel: "Maya Shorts",
        handle: "@maya_shorts"
      })
    });
    await harness.instance.app.request(`/api/workspaces/${betaWs.id}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        platform: "instagram",
        accountLabel: "Maya Reels",
        handle: "@maya.reels"
      })
    });

    const pubBothRes = await harness.instance.app.request(`/api/clips/${clipA}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        workspaceId: betaWs.id,
        targets: [
          {
            platform: "youtube",
            title: "Edited YT Shorts Title",
            description: "Edited YT description",
            hashtags: ["#Shorts", "#Edited"]
          },
          {
            platform: "instagram",
            title: "Edited IG Title",
            description: "Edited IG caption",
            hashtags: ["#Reels", "#Creator"]
          }
        ]
      })
    });
    expect(pubBothRes.status).toBe(201);
    const pubBothBody = (await pubBothRes.json()) as {
      clip: {
        approvalStatus: string;
        publishJobs: Array<{ platform: string; destinationLabel: string }>;
      };
      publishJobs: Array<{ platform: string; status: string; externalPostId: string }>;
    };
    expect(pubBothBody.clip.approvalStatus).toBe("published");

    const manualRevert = await harness.instance.app.request(`/api/clips/${clipA}/approval`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ approvalStatus: "ready" })
    });
    expect(manualRevert.status).toBe(409);
    expect(pubBothBody.publishJobs).toHaveLength(2);
    expect(socialPublish.publishedPosts).toHaveLength(2);
    expect(socialPublish.publishedPosts.every((p) => p.workspaceId === betaWs.id)).toBe(true);
    expect(socialPublish.publishedPosts[0]?.destinationLabel).toContain("@maya_shorts");
    expect(socialPublish.publishedPosts[1]?.destinationLabel).toContain("@maya.reels");

    // 4. Schedule single platform (instagram only) on clipB using advisory suggestion without overriding workspace schedule
    const schedRes = await harness.instance.app.request(`/api/clips/${clipB}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        workspaceId: betaWs.id,
        scheduledFor: "2026-07-12T16:00:00.000Z",
        recommendedTime: "16:00 UTC",
        targets: [
          {
            platform: "instagram",
            title: "Scheduled IG Reel",
            description: "Scheduled caption",
            hashtags: ["#Reels"]
          }
        ]
      })
    });
    expect(schedRes.status).toBe(201);
    const schedBody = (await schedRes.json()) as {
      clip: { approvalStatus: string };
      publishJobs: Array<{ platform: string; status: string; scheduledFor: string | null }>;
      mode: string;
    };
    expect(schedBody.mode).toBe("schedule");
    expect(schedBody.clip.approvalStatus).toBe("scheduled");
    expect(schedBody.publishJobs[0]?.status).toBe("scheduled");

    // Workspace posting schedule remains untouched by advisory posting times
    const wsCheckRes = await harness.instance.app.request(`/api/workspaces/${betaWs.id}`, {
      headers: owner.headers
    });
    const wsCheck = (await wsCheckRes.json()) as {
      workspace: { postingSchedule: { preferredTimes: string[]; cadenceNote: string } };
    };
    expect(wsCheck.workspace.postingSchedule.preferredTimes).toEqual(["09:00"]);
    expect(wsCheck.workspace.postingSchedule.cadenceNote).toBe("Twice weekly morning drops");

    // TikTok publishing is rejected
    const tiktokRes = await harness.instance.app.request(`/api/clips/${clipB}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        targets: [{ platform: "tiktok", title: "Nope", description: "Nope", hashtags: [] }]
      })
    });
    expect(tiktokRes.status).toBe(400);

    // Analytics tracked publish_clicked & publish_completed
    const events = await harness.ctx.sql<Array<{ event_name: string }>>`
      SELECT event_name FROM analytics_events WHERE account_id = ${owner.userId}
    `;
    const eventNames = events.map((e) => e.event_name);
    expect(eventNames).toContain("publish_clicked");
    expect(eventNames).toContain("publish_completed");
  });

  it("enforces free trial post paywall (TRIAL_UPGRADE_REQUIRED, feature: post) and never posts", async () => {
    const trialOwner = await bootstrapPgOwner(harness, "trial.nopublish@example.com");

    const { clipIds } = await createAnalyzedAndRenderedProject(harness, trialOwner.headers, {
      topN: 1
    });
    const trialClipId = clipIds[0]!;

    const prepRes = await harness.instance.app.request(`/api/clips/${trialClipId}/publish-prepare`, {
      headers: trialOwner.headers
    });
    expect(prepRes.status).toBe(403);
    const prepErr = (await prepRes.json()) as {
      error: { code: string; details?: { feature?: string } };
    };
    expect(prepErr.error.code).toBe("TRIAL_UPGRADE_REQUIRED");
    expect(prepErr.error.details?.feature).toBe("post");

    const pubRes = await harness.instance.app.request(`/api/clips/${trialClipId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...trialOwner.headers },
      body: JSON.stringify({
        targets: [
          {
            platform: "youtube",
            title: "Trial blocked",
            description: "Should fail",
            hashtags: ["#Shorts"]
          }
        ]
      })
    });
    expect(pubRes.status).toBe(403);
    const pubErr = (await pubRes.json()) as {
      error: { code: string; details?: { feature?: string } };
    };
    expect(pubErr.error.code).toBe("TRIAL_UPGRADE_REQUIRED");
    expect(pubErr.error.details?.feature).toBe("post");
    expect(socialPublish.publishedPosts).toHaveLength(0);
  });

  it("tracks unchanged runs, resets on moment/config alterations, proposes auto-generate after >= 3 unchanged runs without silently enabling, and honors approve/decline", async () => {
    const owner = await createPaidOwner(harness, "autogen.pro@example.com");

    // Run 1 & 2: unchanged -> count = 2
    await createAnalyzedAndRenderedProject(harness, owner.headers, {
      workspaceId: owner.defaultWorkspaceId,
      topN: 2
    });
    await createAnalyzedAndRenderedProject(harness, owner.headers, {
      workspaceId: owner.defaultWorkspaceId,
      topN: 2
    });

    let wsRes = await harness.instance.app.request(`/api/workspaces/${owner.defaultWorkspaceId}`, {
      headers: owner.headers
    });
    let wsBody = (await wsRes.json()) as {
      workspace: {
        unchangedRunsCount: number;
        autoGenerateSuggestedAt: string | null;
        autoGenerateEnabled: boolean;
      };
    };
    expect(wsBody.workspace.unchangedRunsCount).toBe(2);
    expect(wsBody.workspace.autoGenerateSuggestedAt).toBeNull();
    expect(wsBody.workspace.autoGenerateEnabled).toBe(false);

    // Run 3: user overrides config -> resets unchangedRunsCount to 0 (proves not fixed run count)
    await createAnalyzedAndRenderedProject(harness, owner.headers, {
      workspaceId: owner.defaultWorkspaceId,
      overrideClipType: "memorable_phrases",
      topN: 2
    });

    wsRes = await harness.instance.app.request(`/api/workspaces/${owner.defaultWorkspaceId}`, {
      headers: owner.headers
    });
    wsBody = (await wsRes.json()) as typeof wsBody;
    expect(wsBody.workspace.unchangedRunsCount).toBe(0);
    expect(wsBody.workspace.autoGenerateSuggestedAt).toBeNull();

    // Run 4: user alters a generated moment -> remains 0
    await createAnalyzedAndRenderedProject(harness, owner.headers, {
      workspaceId: owner.defaultWorkspaceId,
      editMoment: true,
      topN: 2
    });

    wsRes = await harness.instance.app.request(`/api/workspaces/${owner.defaultWorkspaceId}`, {
      headers: owner.headers
    });
    wsBody = (await wsRes.json()) as typeof wsBody;
    expect(wsBody.workspace.unchangedRunsCount).toBe(0);
    expect(wsBody.workspace.autoGenerateSuggestedAt).toBeNull();

    // Runs 5, 6, 7: 3 consecutive unchanged runs -> proposes auto-generate, NEVER silently enables
    for (let i = 0; i < 3; i++) {
      await createAnalyzedAndRenderedProject(harness, owner.headers, {
        workspaceId: owner.defaultWorkspaceId,
        topN: 2
      });
    }

    wsRes = await harness.instance.app.request(`/api/workspaces/${owner.defaultWorkspaceId}`, {
      headers: owner.headers
    });
    wsBody = (await wsRes.json()) as typeof wsBody;
    expect(wsBody.workspace.unchangedRunsCount).toBe(3);
    expect(wsBody.workspace.autoGenerateSuggestedAt).not.toBeNull();
    expect(wsBody.workspace.autoGenerateEnabled).toBe(false);

    // User declines first -> clears proposal & resets counter
    const declineRes = await harness.instance.app.request(
      `/api/workspaces/${owner.defaultWorkspaceId}/auto-generate`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ decision: "decline" })
      }
    );
    expect(declineRes.status).toBe(200);
    const declineBody = (await declineRes.json()) as {
      workspace: {
        unchangedRunsCount: number;
        autoGenerateSuggestedAt: string | null;
        autoGenerateEnabled: boolean;
      };
    };
    expect(declineBody.workspace.autoGenerateEnabled).toBe(false);
    expect(declineBody.workspace.autoGenerateSuggestedAt).toBeNull();
    expect(declineBody.workspace.unchangedRunsCount).toBe(0);

    // 3 more unchanged runs -> proposes again -> explicit approve enables autoGenerateEnabled
    for (let i = 0; i < 3; i++) {
      await createAnalyzedAndRenderedProject(harness, owner.headers, {
        workspaceId: owner.defaultWorkspaceId,
        topN: 2
      });
    }

    const approveRes = await harness.instance.app.request(
      `/api/workspaces/${owner.defaultWorkspaceId}/auto-generate`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ decision: "approve" })
      }
    );
    expect(approveRes.status).toBe(200);
    const approveBody = (await approveRes.json()) as {
      workspace: { autoGenerateEnabled: boolean };
    };
    expect(approveBody.workspace.autoGenerateEnabled).toBe(true);

    // When autoGenerateEnabled is true, analyzing a new project automatically starts rendering clips
    const ingestRes = await harness.instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        workspaceId: owner.defaultWorkspaceId
      })
    });
    const { project } = (await ingestRes.json()) as { project: { id: string } };
    const analyzeRes = await harness.instance.app.request(`/api/projects/${project.id}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({})
    });
    expect(analyzeRes.status).toBe(201);

    const autoClipsRes = await harness.instance.app.request(`/api/projects/${project.id}/clips`, {
      headers: owner.headers
    });
    const autoClipsBody = (await autoClipsRes.json()) as {
      clips: Array<{ id: string }>;
    };
    expect(autoClipsBody.clips.length).toBeGreaterThan(0);
  });

  it("never inherits social credentials on duplicated workspaces, prevents cross-workspace publish mismatch, and handles empty historical posting times", async () => {
    const owner = await createPaidOwner(harness, "isolation.pub@example.com");

    // Connect default workspace
    await harness.instance.app.request(
      `/api/workspaces/${owner.defaultWorkspaceId}/connections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({
          platform: "youtube",
          accountLabel: "Original Creator YT",
          handle: "@original_creator"
        })
      }
    );

    // Duplicate workspace -> must NOT inherit social credentials
    const dupRes = await harness.instance.app.request(
      `/api/workspaces/${owner.defaultWorkspaceId}/duplicate`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ name: "Duplicated Client", creatorName: "New Client" })
      }
    );
    expect(dupRes.status).toBe(201);
    const { workspace: dupWs } = (await dupRes.json()) as { workspace: { id: string } };

    const { clipIds } = await createAnalyzedAndRenderedProject(harness, owner.headers, {
      workspaceId: dupWs.id,
      topN: 1
    });
    const dupClipId = clipIds[0]!;

    // Trying to publish from duplicated workspace requires lazy OAuth connection on dupWs
    const missingRes = await harness.instance.app.request(`/api/clips/${dupClipId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        workspaceId: dupWs.id,
        targets: [
          {
            platform: "youtube",
            title: "Dup test",
            description: "Desc",
            hashtags: ["#Shorts"]
          }
        ]
      })
    });
    expect(missingRes.status).toBe(409);
    expect(socialPublish.publishedPosts).toHaveLength(0);

    // Passing mismatched active workspaceId is rejected with 409 WORKSPACE_MISMATCH
    const mismatchRes = await harness.instance.app.request(`/api/clips/${dupClipId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        workspaceId: owner.defaultWorkspaceId,
        targets: [
          {
            platform: "youtube",
            title: "Mismatch test",
            description: "Desc",
            hashtags: ["#Shorts"]
          }
        ]
      })
    });
    expect(mismatchRes.status).toBe(409);
    const mismatchBody = (await mismatchRes.json()) as { error: { code: string } };
    expect(mismatchBody.error.code).toBe("WORKSPACE_MISMATCH");

    // When SocialPublishPort has no historical posting times, advisoryPostingTimes returns empty arrays gracefully
    const originalGetOptimal = socialPublish.getOptimalPostingTimes.bind(socialPublish);
    socialPublish.getOptimalPostingTimes = async () => [];
    const prepNoHistoryRes = await harness.instance.app.request(
      `/api/clips/${dupClipId}/publish-prepare`,
      { headers: owner.headers }
    );
    expect(prepNoHistoryRes.status).toBe(200);
    const prepNoHistory = (await prepNoHistoryRes.json()) as PublishPrepareResponseDto;
    expect(prepNoHistory.advisoryPostingTimes.youtube).toEqual([]);
    expect(prepNoHistory.advisoryPostingTimes.instagram).toEqual([]);
    socialPublish.getOptimalPostingTimes = originalGetOptimal;
  });
});
