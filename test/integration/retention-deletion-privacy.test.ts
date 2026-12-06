import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import {
  MutableClock,
  StubEmailAdapter,
  StubSocialPublishAdapter
} from "../../src/server/adapters/stubs.js";

async function signupAndVerify(
  instance: AppInstance,
  emailAdapter: StubEmailAdapter,
  email: string
): Promise<{
  cookie: string;
  userId: string;
  workspaceId: string;
}> {
  const signupRes = await instance.app.request("/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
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
    headers: { "content-type": "application/json" },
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

async function loginUser(instance: AppInstance, email: string): Promise<string> {
  const res = await instance.app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password: "secure-password-123"
    })
  });
  expect(res.status).toBe(200);
  const cookieHeader = res.headers.get("set-cookie");
  if (!cookieHeader) {
    throw new Error("Missing session cookie on login");
  }
  return cookieHeader.split(";")[0]!;
}

async function waitForReadyClips(
  instance: AppInstance,
  cookie: string,
  projectId: string
): Promise<
  Array<{
    id: string;
    renderStatus: string;
    retentionExpiresAt: string | null;
    isExpired: boolean;
    remainingDays: number | null;
  }>
> {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 15));
    const res = await instance.app.request(`/api/projects/${projectId}/clips`, {
      headers: { cookie }
    });
    const body = (await res.json()) as {
      clips: Array<{
        id: string;
        renderStatus: string;
        retentionExpiresAt: string | null;
        isExpired: boolean;
        remainingDays: number | null;
      }>;
    };
    if (body.clips.length > 0 && body.clips.every((c) => c.renderStatus === "ready")) {
      return body.clips;
    }
  }
  throw new Error("Timed out waiting for clips to render");
}

describe("Paid retention countdowns, deletion controls, and privacy enforcement", () => {
  let instance: AppInstance | null = null;
  let clock: MutableClock;
  let email: StubEmailAdapter;
  let socialPublish: StubSocialPublishAdapter;

  beforeEach(() => {
    clock = new MutableClock("2026-08-01T12:00:00.000Z");
    email = new StubEmailAdapter(clock);
    socialPublish = new StubSocialPublishAdapter(clock);
  });

  afterEach(() => {
    instance?.close();
    instance = null;
  });

  it("enforces 30-day source retention and 90-day clip retention for paid users using clock.now()", async () => {
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      socialPublish,
      enableDevOutbox: true
    });

    const user = await signupAndVerify(instance, email, "paid.retention@example.com");

    const checkoutRes = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    expect(checkoutRes.status).toBe(200);

    // Connect YouTube destination so we can test publish up to day 89 and block after day 90
    const connectRes = await instance.app.request(
      `/api/workspaces/${user.workspaceId}/connections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({
          platform: "youtube",
          accountLabel: "Creator Main",
          handle: "@creatormain"
        })
      }
    );
    expect(connectRes.status).toBe(201);

    // Ingest source on Day 0 (2026-08-01T12:00:00.000Z)
    const ingestRes = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    expect(ingestRes.status).toBe(201);
    const ingestBody = (await ingestRes.json()) as {
      source: {
        id: string;
        status: string;
        retentionExpiresAt: string | null;
        isExpired: boolean;
        remainingDays: number | null;
      };
      project: {
        id: string;
        sourceRetentionExpiresAt: string | null;
        clipRetentionExpiresAt: string | null;
        sourceRemainingDays: number | null;
        isSourceExpired: boolean;
        isClipExpired: boolean;
      };
    };

    const expectedSourceExpiry = "2026-08-31T12:00:00.000Z";
    expect(ingestBody.source.retentionExpiresAt).toBe(expectedSourceExpiry);
    expect(ingestBody.source.isExpired).toBe(false);
    expect(ingestBody.source.remainingDays).toBe(30);
    expect(ingestBody.project.sourceRetentionExpiresAt).toBe(expectedSourceExpiry);
    expect(ingestBody.project.sourceRemainingDays).toBe(30);
    expect(ingestBody.project.isSourceExpired).toBe(false);

    // Analyze & render clips on Day 0
    const analyzeRes = await instance.app.request(
      `/api/projects/${ingestBody.project.id}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
      }
    );
    expect(analyzeRes.status).toBe(201);

    const renderRes = await instance.app.request(
      `/api/projects/${ingestBody.project.id}/render`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({ topN: 2 })
      }
    );
    expect(renderRes.status).toBe(202);

    const renderedClips = await waitForReadyClips(
      instance,
      user.cookie,
      ingestBody.project.id
    );
    const expectedClipExpiry = "2026-10-30T12:00:00.000Z";
    expect(renderedClips[0]?.retentionExpiresAt).toBe(expectedClipExpiry);
    expect(renderedClips[0]?.remainingDays).toBe(90);
    expect(renderedClips[0]?.isExpired).toBe(false);

    const detailsDay0 = await instance.app.request(
      `/api/projects/${ingestBody.project.id}`,
      { headers: { cookie: user.cookie } }
    );
    expect(detailsDay0.status).toBe(200);
    const detailsDay0Json = (await detailsDay0.json()) as {
      project: {
        sourceRetentionExpiresAt: string | null;
        clipRetentionExpiresAt: string | null;
        sourceRemainingDays: number | null;
        clipRemainingDays: number | null;
      };
    };
    expect(detailsDay0Json.project.sourceRetentionExpiresAt).toBe(expectedSourceExpiry);
    expect(detailsDay0Json.project.clipRetentionExpiresAt).toBe(expectedClipExpiry);
    expect(detailsDay0Json.project.sourceRemainingDays).toBe(30);
    expect(detailsDay0Json.project.clipRemainingDays).toBe(90);

    // Advance 31 days -> source expired, clips still active (59 days left)
    clock.advanceDays(31);
    let cookie = await loginUser(instance, "paid.retention@example.com");

    const sourceAfter31 = await instance.app.request(
      `/api/sources/${ingestBody.source.id}`,
      { headers: { cookie } }
    );
    expect(sourceAfter31.status).toBe(200);
    const sourceAfter31Json = (await sourceAfter31.json()) as {
      source: { status: string; isExpired: boolean; remainingDays: number | null };
    };
    expect(sourceAfter31Json.source.status).toBe("expired");
    expect(sourceAfter31Json.source.isExpired).toBe(true);
    expect(sourceAfter31Json.source.remainingDays).toBe(0);

    // Re-analysis on expired source is blocked
    const rerunBlocked = await instance.app.request(
      `/api/projects/${ingestBody.project.id}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ clipType: "topic_clips" })
      }
    );
    expect(rerunBlocked.status).toBe(403);
    const rerunErr = (await rerunBlocked.json()) as { error: { code: string } };
    expect(rerunErr.error.code).toBe("SOURCE_RETENTION_EXPIRED");

    // Unexpired clips remain downloadable & publishable at Day 31
    const clipId = renderedClips[0]!.id;
    const dlDay31 = await instance.app.request(`/api/clips/${clipId}/download`, {
      headers: { cookie }
    });
    expect(dlDay31.status).toBe(200);

    const boardDay31 = await instance.app.request(
      `/api/board?workspaceId=${user.workspaceId}`,
      { headers: { cookie } }
    );
    expect(boardDay31.status).toBe(200);
    const boardDay31Json = (await boardDay31.json()) as {
      clips: Array<{ id: string; isExpired: boolean; remainingDays: number | null }>;
    };
    const boardClip = boardDay31Json.clips.find((c) => c.id === clipId);
    expect(boardClip?.isExpired).toBe(false);
    expect(boardClip?.remainingDays).toBe(59);

    const publishDay31 = await instance.app.request(`/api/clips/${clipId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        workspaceId: user.workspaceId,
        targets: [
          {
            platform: "youtube",
            title: "Clip at Day 31",
            description: "Still within 90-day clip retention",
            hashtags: ["#shorts"]
          }
        ]
      })
    });
    expect(publishDay31.status).toBe(201);

    // Advance another 60 days (Day 91 total) -> clips expired and blocked from download & publish
    clock.advanceDays(60);
    cookie = await loginUser(instance, "paid.retention@example.com");

    const dlDay91 = await instance.app.request(`/api/clips/${clipId}/download`, {
      headers: { cookie }
    });
    expect(dlDay91.status).toBe(403);
    expect(((await dlDay91.json()) as { error: { code: string } }).error.code).toBe(
      "CLIP_RETENTION_EXPIRED"
    );

    const pubDay91 = await instance.app.request(`/api/clips/${clipId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        workspaceId: user.workspaceId,
        targets: [
          {
            platform: "youtube",
            title: "Should fail",
            description: "Past 90 days",
            hashtags: []
          }
        ]
      })
    });
    expect(pubDay91.status).toBe(403);
    expect(((await pubDay91.json()) as { error: { code: string } }).error.code).toBe(
      "CLIP_RETENTION_EXPIRED"
    );
  });

  it("applies 30-day source and 90-day clip retention when a trial user upgrades to Pro", async () => {
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      enableDevOutbox: true
    });

    const user = await signupAndVerify(instance, email, "trial.to.paid@example.com");
    const ing = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    const projectId = ((await ing.json()) as { project: { id: string } }).project.id;

    await instance.app.request(`/api/projects/${projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    await instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ topN: 1 })
    });
    await waitForReadyClips(instance, user.cookie, projectId);

    // Expire trial after 24h
    clock.advanceHours(24);
    const expiredCheck = await instance.app.request(`/api/projects/${projectId}`, {
      headers: { cookie: user.cookie }
    });
    expect(((await expiredCheck.json()) as { project: { status: string } }).project.status).toBe(
      "expired"
    );

    // Upgrade at +24h (2026-08-02T12:00:00.000Z)
    const upgradeRes = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    expect(upgradeRes.status).toBe(200);

    const restored = await instance.app.request(`/api/projects/${projectId}`, {
      headers: { cookie: user.cookie }
    });
    expect(restored.status).toBe(200);
    const restoredJson = (await restored.json()) as {
      project: {
        status: string;
        isExpired: boolean;
        sourceRetentionExpiresAt: string | null;
        clipRetentionExpiresAt: string | null;
        sourceRemainingDays: number | null;
        clipRemainingDays: number | null;
      };
      source: {
        status: string;
        retentionExpiresAt: string | null;
        remainingDays: number | null;
      };
    };

    expect(restoredJson.project.status).toBe("needs_review");
    expect(restoredJson.project.isExpired).toBe(false);
    expect(restoredJson.source.status).toBe("ready");
    expect(restoredJson.source.retentionExpiresAt).toBe("2026-09-01T12:00:00.000Z");
    expect(restoredJson.source.remainingDays).toBe(30);
    expect(restoredJson.project.sourceRetentionExpiresAt).toBe("2026-09-01T12:00:00.000Z");
    expect(restoredJson.project.clipRetentionExpiresAt).toBe("2026-10-31T12:00:00.000Z");
    expect(restoredJson.project.sourceRemainingDays).toBe(30);
    expect(restoredJson.project.clipRemainingDays).toBe(90);

    const clipsRes = await instance.app.request(`/api/projects/${projectId}/clips`, {
      headers: { cookie: user.cookie }
    });
    const clipsJson = (await clipsRes.json()) as {
      clips: Array<{ retentionExpiresAt: string | null; remainingDays: number | null }>;
    };
    expect(clipsJson.clips[0]?.retentionExpiresAt).toBe("2026-10-31T12:00:00.000Z");
    expect(clipsJson.clips[0]?.remainingDays).toBe(90);
  });

  it("supports deleting individual clips and sources while preserving published social posts and excluding deleted assets from listings", async () => {
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      socialPublish,
      enableDevOutbox: true
    });

    const user = await signupAndVerify(instance, email, "delete.clip.source@example.com");
    await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });

    await instance.app.request(`/api/workspaces/${user.workspaceId}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        platform: "youtube",
        accountLabel: "Creator YT",
        handle: "@creatoryt"
      })
    });
    await instance.app.request(`/api/workspaces/${user.workspaceId}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        platform: "instagram",
        accountLabel: "Creator IG",
        handle: "@creatorig"
      })
    });

    // Ingest manual upload so file_path is populated
    const uploadRes = await instance.app.request("/api/sources/upload", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        fileName: "client-interview.mp4",
        mimeType: "video/mp4",
        sizeBytes: 25_000_000,
        durationHintSec: 480
      })
    });
    expect(uploadRes.status).toBe(201);
    const uploadJson = (await uploadRes.json()) as {
      source: { id: string; filePath: string | null; remainingDays: number | null };
      project: { id: string };
    };
    expect(uploadJson.source.filePath).toBeTruthy();
    expect(uploadJson.source.remainingDays).toBe(30);

    await instance.app.request(`/api/projects/${uploadJson.project.id}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    await instance.app.request(`/api/projects/${uploadJson.project.id}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ topN: 2 })
    });
    const clips = await waitForReadyClips(instance, user.cookie, uploadJson.project.id);
    const [clipA, clipB] = [clips[0]!, clips[1]!];

    // Publish clipA to YouTube Shorts
    const pubA = await instance.app.request(`/api/clips/${clipA.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        workspaceId: user.workspaceId,
        targets: [
          {
            platform: "youtube",
            title: "Published Short A",
            description: "Keep published post",
            hashtags: ["#shorts"]
          }
        ]
      })
    });
    expect(pubA.status).toBe(201);

    // Also add an unpublished draft publish_job on clipA and a scheduled publish_job on clipB
    instance.services.db
      .prepare(
        `INSERT INTO publish_jobs (
          id, clip_id, workspace_id, platform, destination_label,
          title, description, hashtags_json, status
        ) VALUES ('draft-job-a', ?, ?, 'instagram', 'Creator IG (@creatorig)', 'Draft IG', 'Draft', '[]', 'draft')`
      )
      .run(clipA.id, user.workspaceId);

    const schedB = await instance.app.request(`/api/clips/${clipB.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        workspaceId: user.workspaceId,
        scheduledFor: "2026-08-10T15:00:00.000Z",
        targets: [
          {
            platform: "instagram",
            title: "Scheduled Reel B",
            description: "Scheduled",
            hashtags: ["#reels"]
          }
        ]
      })
    });
    expect(schedB.status).toBe(201);
    const publishedCountBefore = socialPublish.publishedPosts.length;

    // Delete clipA -> wipes clip media/captions & draft job, preserves published post!
    const delClipA = await instance.app.request(`/api/clips/${clipA.id}`, {
      method: "DELETE",
      headers: { cookie: user.cookie }
    });
    expect(delClipA.status).toBe(200);
    const delClipAJson = (await delClipA.json()) as {
      ok: boolean;
      deleted: boolean;
      clipId: string;
      preservedPublishedPostsCount: number;
    };
    expect(delClipAJson).toMatchObject({
      ok: true,
      deleted: true,
      clipId: clipA.id,
      preservedPublishedPostsCount: 1
    });

    const clipARow = instance.services.db
      .prepare(
        `SELECT deleted_at, media_bytes, vtt_content, caption_cues_json FROM clips WHERE id = ?`
      )
      .get(clipA.id) as {
      deleted_at: string | null;
      media_bytes: Uint8Array | null;
      vtt_content: string | null;
      caption_cues_json: string;
    };
    expect(clipARow.deleted_at).not.toBeNull();
    expect(clipARow.media_bytes).toBeNull();
    expect(clipARow.vtt_content).toBeNull();
    expect(clipARow.caption_cues_json).toBe("[]");

    const draftJobA = instance.services.db
      .prepare(`SELECT id FROM publish_jobs WHERE id = 'draft-job-a'`)
      .get();
    expect(draftJobA).toBeUndefined();

    const publishedJobsA = instance.services.db
      .prepare(`SELECT * FROM publish_jobs WHERE clip_id = ? AND status = 'published'`)
      .all(clipA.id);
    expect(publishedJobsA).toHaveLength(1);
    expect(socialPublish.publishedPosts.length).toBe(publishedCountBefore);

    // Deleted clip is excluded from listings and operations reject cleanly
    expect(
      (await instance.app.request(`/api/clips/${clipA.id}`, { headers: { cookie: user.cookie } }))
        .status
    ).toBe(404);
    expect(
      (
        await instance.app.request(`/api/clips/${clipA.id}/download`, {
          headers: { cookie: user.cookie }
        })
      ).status
    ).toBe(404);
    expect(
      (
        await instance.app.request(`/api/clips/${clipA.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", cookie: user.cookie },
          body: JSON.stringify({ title: "Nope" })
        })
      ).status
    ).toBe(404);

    const projectClipsAfterDel = (await (
      await instance.app.request(`/api/projects/${uploadJson.project.id}/clips`, {
        headers: { cookie: user.cookie }
      })
    ).json()) as { clips: Array<{ id: string }> };
    expect(projectClipsAfterDel.clips.map((c) => c.id)).toEqual([clipB.id]);

    const boardAfterDel = (await (
      await instance.app.request(`/api/board?workspaceId=${user.workspaceId}`, {
        headers: { cookie: user.cookie }
      })
    ).json()) as { clips: Array<{ id: string }> };
    expect(boardAfterDel.clips.map((c) => c.id)).toEqual([clipB.id]);

    // Delete clipB -> removes scheduled publish_job
    const delClipB = await instance.app.request(`/api/clips/${clipB.id}`, {
      method: "DELETE",
      headers: { cookie: user.cookie }
    });
    expect(delClipB.status).toBe(200);
    const schedJobsB = instance.services.db
      .prepare(`SELECT id FROM publish_jobs WHERE clip_id = ? AND status = 'scheduled'`)
      .all(clipB.id);
    expect(schedJobsB).toHaveLength(0);

    // Delete source -> marks deleted, clears file_path, wipes cached_transcripts, blocks rerun
    const delSourceRes = await instance.app.request(
      `/api/sources/${uploadJson.source.id}`,
      {
        method: "DELETE",
        headers: { cookie: user.cookie }
      }
    );
    expect(delSourceRes.status).toBe(200);

    const sourceRow = instance.services.db
      .prepare(`SELECT status, deleted_at, file_path FROM sources WHERE id = ?`)
      .get(uploadJson.source.id) as {
      status: string;
      deleted_at: string | null;
      file_path: string | null;
    };
    expect(sourceRow.status).toBe("deleted");
    expect(sourceRow.deleted_at).not.toBeNull();
    expect(sourceRow.file_path).toBeNull();

    const cachedTranscripts = instance.services.db
      .prepare(`SELECT COUNT(*) AS cnt FROM cached_transcripts WHERE source_id = ?`)
      .get(uploadJson.source.id) as { cnt: number };
    expect(cachedTranscripts.cnt).toBe(0);

    expect(
      (
        await instance.app.request(`/api/sources/${uploadJson.source.id}`, {
          headers: { cookie: user.cookie }
        })
      ).status
    ).toBe(404);

    const analyzeDeletedSource = await instance.app.request(
      `/api/projects/${uploadJson.project.id}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({ clipType: "viral_clips" })
      }
    );
    expect(analyzeDeletedSource.status).toBe(410);
    expect(((await analyzeDeletedSource.json()) as { error: { code: string } }).error.code).toBe(
      "SOURCE_DELETED"
    );

    const wsOverview = (await (
      await instance.app.request("/api/workspaces", {
        headers: { cookie: user.cookie }
      })
    ).json()) as {
      overviews: Array<{
        workspace: { id: string };
        counts: { sources: number; projects: number; clips: number; publishJobs: number };
      }>;
    };
    const activeOverview = wsOverview.overviews.find(
      (o) => o.workspace.id === user.workspaceId
    );
    expect(activeOverview?.counts.sources).toBe(0);
    expect(activeOverview?.counts.clips).toBe(0);
    expect(activeOverview?.counts.projects).toBe(1);
    expect(activeOverview?.counts.publishJobs).toBe(1);
    expect(socialPublish.publishedPosts.length).toBe(publishedCountBefore);
  });

  it("deletes an entire project atomically while leaving already-published YouTube Shorts and Instagram Reels intact", async () => {
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      socialPublish,
      enableDevOutbox: true
    });

    const user = await signupAndVerify(instance, email, "delete.project@example.com");
    await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ plan: "agency", interval: "monthly" })
    });
    await instance.app.request(`/api/workspaces/${user.workspaceId}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        platform: "youtube",
        accountLabel: "Agency YT",
        handle: "@agencyyt"
      })
    });
    await instance.app.request(`/api/workspaces/${user.workspaceId}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        platform: "instagram",
        accountLabel: "Agency IG",
        handle: "@agencyig"
      })
    });

    const ingRes = await instance.app.request("/api/sources/upload", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        fileName: "agency-podcast.mov",
        mimeType: "video/quicktime",
        sizeBytes: 40_000_000,
        durationHintSec: 600
      })
    });
    const ingJson = (await ingRes.json()) as {
      source: { id: string };
      project: { id: string };
    };

    await instance.app.request(`/api/projects/${ingJson.project.id}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    await instance.app.request(`/api/projects/${ingJson.project.id}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ topN: 2 })
    });
    const clips = await waitForReadyClips(instance, user.cookie, ingJson.project.id);

    // Publish clip 1 to BOTH YouTube Shorts and Instagram Reels
    const pubRes = await instance.app.request(`/api/clips/${clips[0]!.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        workspaceId: user.workspaceId,
        targets: [
          {
            platform: "youtube",
            title: "Agency Short",
            description: "Published YT",
            hashtags: ["#shorts"]
          },
          {
            platform: "instagram",
            title: "Agency Reel",
            description: "Published IG",
            hashtags: ["#reels"]
          }
        ]
      })
    });
    expect(pubRes.status).toBe(201);

    // Schedule clip 2 (unpublished)
    await instance.app.request(`/api/clips/${clips[1]!.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({
        workspaceId: user.workspaceId,
        scheduledFor: "2026-08-15T14:00:00.000Z",
        targets: [
          {
            platform: "youtube",
            title: "Unpublished Scheduled",
            description: "Should be removed",
            hashtags: []
          }
        ]
      })
    });

    const publishedSnapshot = structuredClone([...socialPublish.publishedPosts]);
    expect(publishedSnapshot.filter((p) => p.scheduledFor === null)).toHaveLength(2);
    expect(publishedSnapshot).toHaveLength(3);

    // Delete entire project
    const delProjRes = await instance.app.request(`/api/projects/${ingJson.project.id}`, {
      method: "DELETE",
      headers: { cookie: user.cookie }
    });
    expect(delProjRes.status).toBe(200);
    const delProjJson = (await delProjRes.json()) as {
      ok: boolean;
      deleted: boolean;
      projectId: string;
      preservedPublishedPostsCount: number;
    };
    expect(delProjJson).toMatchObject({
      ok: true,
      deleted: true,
      projectId: ingJson.project.id,
      preservedPublishedPostsCount: 2
    });

    // Verify full Virality cleanup in DB
    const projRow = instance.services.db
      .prepare(`SELECT status, deleted_at, config_json FROM projects WHERE id = ?`)
      .get(ingJson.project.id) as {
      status: string;
      deleted_at: string | null;
      config_json: string | null;
    };
    expect(projRow.status).toBe("deleted");
    expect(projRow.deleted_at).not.toBeNull();
    expect(projRow.config_json).toBeNull();

    const srcRow = instance.services.db
      .prepare(`SELECT status, deleted_at, file_path FROM sources WHERE id = ?`)
      .get(ingJson.source.id) as {
      status: string;
      deleted_at: string | null;
      file_path: string | null;
    };
    expect(srcRow.status).toBe("deleted");
    expect(srcRow.deleted_at).not.toBeNull();
    expect(srcRow.file_path).toBeNull();

    expect(
      (
        instance.services.db
          .prepare(`SELECT COUNT(*) AS cnt FROM cached_transcripts WHERE source_id = ?`)
          .get(ingJson.source.id) as { cnt: number }
      ).cnt
    ).toBe(0);

    expect(
      (
        instance.services.db
          .prepare(`SELECT COUNT(*) AS cnt FROM candidate_moments WHERE project_id = ?`)
          .get(ingJson.project.id) as { cnt: number }
      ).cnt
    ).toBe(0);

    const wipedClips = instance.services.db
      .prepare(
        `SELECT deleted_at, media_bytes, vtt_content, caption_cues_json FROM clips WHERE project_id = ?`
      )
      .all(ingJson.project.id) as Array<{
      deleted_at: string | null;
      media_bytes: Uint8Array | null;
      vtt_content: string | null;
      caption_cues_json: string;
    }>;
    expect(wipedClips).toHaveLength(2);
    for (const c of wipedClips) {
      expect(c.deleted_at).not.toBeNull();
      expect(c.media_bytes).toBeNull();
      expect(c.vtt_content).toBeNull();
      expect(c.caption_cues_json).toBe("[]");
    }

    // Unpublished scheduled job removed, already-published jobs & external posts completely intact!
    const remainingPubJobs = instance.services.db
      .prepare(`SELECT status, external_post_id FROM publish_jobs WHERE workspace_id = ?`)
      .all(user.workspaceId) as Array<{ status: string; external_post_id: string | null }>;
    expect(remainingPubJobs).toHaveLength(2);
    expect(remainingPubJobs.every((j) => j.status === "published")).toBe(true);
    expect(socialPublish.publishedPosts).toEqual(publishedSnapshot);

    // All listing & detail endpoints exclude deleted assets and reject operations
    const listProj = (await (
      await instance.app.request("/api/projects", { headers: { cookie: user.cookie } })
    ).json()) as { projects: unknown[] };
    expect(listProj.projects).toHaveLength(0);

    expect(
      (
        await instance.app.request(`/api/projects/${ingJson.project.id}`, {
          headers: { cookie: user.cookie }
        })
      ).status
    ).toBe(404);
    expect(
      (
        await instance.app.request(`/api/projects/${ingJson.project.id}/clips`, {
          headers: { cookie: user.cookie }
        })
      ).status
    ).toBe(404);
    expect(
      (
        await instance.app.request(`/api/sources/${ingJson.source.id}`, {
          headers: { cookie: user.cookie }
        })
      ).status
    ).toBe(404);
    expect(
      (
        await instance.app.request(`/api/clips/${clips[0]!.id}`, {
          headers: { cookie: user.cookie }
        })
      ).status
    ).toBe(404);

    const boardRes = (await (
      await instance.app.request(`/api/board?workspaceId=${user.workspaceId}`, {
        headers: { cookie: user.cookie }
      })
    ).json()) as {
      clips: unknown[];
      recentProjects: unknown[];
      projectsNeedingApproval: unknown[];
      activeJobs: unknown[];
    };
    expect(boardRes.clips).toHaveLength(0);
    expect(boardRes.recentProjects).toHaveLength(0);
    expect(boardRes.projectsNeedingApproval).toHaveLength(0);
    expect(boardRes.activeJobs).toHaveLength(0);

    const overviewRes = (await (
      await instance.app.request("/api/workspaces", { headers: { cookie: user.cookie } })
    ).json()) as {
      overviews: Array<{
        workspace: { id: string };
        counts: { sources: number; projects: number; clips: number; publishJobs: number };
      }>;
    };
    const wsOv = overviewRes.overviews.find((o) => o.workspace.id === user.workspaceId);
    expect(wsOv?.counts).toEqual({
      sources: 0,
      projects: 0,
      clips: 0,
      publishJobs: 2
    });
  });

  it("gates trustClaims.noModelTraining on VIRALITY_NO_TRAINING_VERIFIED and preserves free-trial 24h expiry", async () => {
    const prevEnv = process.env.VIRALITY_NO_TRAINING_VERIFIED;
    try {
      process.env.VIRALITY_NO_TRAINING_VERIFIED = "false";
      const unverifiedApp = createApp({ dbPath: ":memory:", clock, email });
      try {
        const cfgRes = await unverifiedApp.app.request("/api/public/config");
        expect(cfgRes.status).toBe(200);
        const cfg = (await cfgRes.json()) as {
          trustClaims: {
            noModelTraining: boolean;
            deleteAnytime: boolean;
            noCardRequired: boolean;
          };
        };
        expect(cfg.trustClaims).toEqual({
          noModelTraining: false,
          deleteAnytime: true,
          noCardRequired: true
        });
      } finally {
        unverifiedApp.close();
      }

      process.env.VIRALITY_NO_TRAINING_VERIFIED = "true";
      const verifiedApp = createApp({ dbPath: ":memory:", clock, email });
      try {
        const cfgRes = await verifiedApp.app.request("/api/public/config");
        expect(cfgRes.status).toBe(200);
        const cfg = (await cfgRes.json()) as {
          trustClaims: { noModelTraining: boolean };
        };
        expect(cfg.trustClaims.noModelTraining).toBe(true);

        // Verify trial 24h expiry remains intact alongside paid retention
        const trialUser = await signupAndVerify(verifiedApp, email, "trial.intact@example.com");
        const ing = await verifiedApp.app.request("/api/sources/youtube", {
          method: "POST",
          headers: { "content-type": "application/json", cookie: trialUser.cookie },
          body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
        });
        const ingJson = (await ing.json()) as {
          project: { id: string; isTrial: boolean; expiresAt: string | null };
        };
        expect(ingJson.project.isTrial).toBe(true);
        expect(ingJson.project.expiresAt).toBe("2026-08-02T12:00:00.000Z");

        clock.advanceHours(24);
        const after24h = await verifiedApp.app.request(
          `/api/projects/${ingJson.project.id}`,
          { headers: { cookie: trialUser.cookie } }
        );
        const after24hJson = (await after24h.json()) as {
          project: { status: string; isExpired: boolean };
        };
        expect(after24hJson.project.status).toBe("expired");
        expect(after24hJson.project.isExpired).toBe(true);
      } finally {
        verifiedApp.close();
      }
    } finally {
      if (prevEnv === undefined) {
        delete process.env.VIRALITY_NO_TRAINING_VERIFIED;
      } else {
        process.env.VIRALITY_NO_TRAINING_VERIFIED = prevEnv;
      }
    }
  });
});
