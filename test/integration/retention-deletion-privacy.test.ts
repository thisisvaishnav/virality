import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { StubSocialPublishAdapter } from "../../src/server/adapters/stubs.js";
import {
  bootstrapPgOwner,
  createPgAppHarness,
  type PgAppHarness
} from "../helpers/pg-app.js";

async function waitForReadyClips(
  harness: PgAppHarness,
  headers: { authorization: string },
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
    const res = await harness.instance.app.request(`/api/projects/${projectId}/clips`, {
      headers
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
  let harness: PgAppHarness | null = null;

  beforeEach(() => {
    // Per-test harness initialization allows optional adapter wiring
  });

  afterEach(async () => {
    if (harness) {
      harness.instance.close();
      await harness.ctx.cleanup();
      harness = null;
    }
  });

  it("enforces 30-day source retention and 90-day clip retention for paid users using clock.now()", async () => {
    harness = await createPgAppHarness({
      initialIso: "2026-08-01T12:00:00.000Z",
      enableDevOutbox: true
    });

    const user = await bootstrapPgOwner(harness, "paid.retention@example.com");

    const checkoutRes = await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    expect(checkoutRes.status).toBe(200);

    // Connect YouTube destination so we can test publish up to day 89 and block after day 90
    const connectRes = await harness.instance.app.request(
      `/api/workspaces/${user.workspaceId}/connections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...user.headers },
        body: JSON.stringify({
          platform: "youtube",
          accountLabel: "Creator Main",
          handle: "@creatormain"
        })
      }
    );
    expect(connectRes.status).toBe(201);

    // Ingest source on Day 0 (2026-08-01T12:00:00.000Z)
    const ingestRes = await harness.instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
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
    const analyzeRes = await harness.instance.app.request(
      `/api/projects/${ingestBody.project.id}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...user.headers },
        body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
      }
    );
    expect(analyzeRes.status).toBe(201);

    const renderRes = await harness.instance.app.request(
      `/api/projects/${ingestBody.project.id}/render`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...user.headers },
        body: JSON.stringify({ topN: 2 })
      }
    );
    expect(renderRes.status).toBe(202);

    const renderedClips = await waitForReadyClips(harness, user.headers, ingestBody.project.id);
    const expectedClipExpiry = "2026-10-30T12:00:00.000Z";
    expect(renderedClips[0]?.retentionExpiresAt).toBe(expectedClipExpiry);
    expect(renderedClips[0]?.remainingDays).toBe(90);
    expect(renderedClips[0]?.isExpired).toBe(false);

    const detailsDay0 = await harness.instance.app.request(
      `/api/projects/${ingestBody.project.id}`,
      { headers: user.headers }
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
    harness.clock.advanceDays(31);

    const sourceAfter31 = await harness.instance.app.request(
      `/api/sources/${ingestBody.source.id}`,
      { headers: user.headers }
    );
    expect(sourceAfter31.status).toBe(200);
    const sourceAfter31Json = (await sourceAfter31.json()) as {
      source: { status: string; isExpired: boolean; remainingDays: number | null };
    };
    expect(sourceAfter31Json.source.status).toBe("expired");
    expect(sourceAfter31Json.source.isExpired).toBe(true);
    expect(sourceAfter31Json.source.remainingDays).toBe(0);

    // Re-analysis on expired source is blocked
    const rerunBlocked = await harness.instance.app.request(
      `/api/projects/${ingestBody.project.id}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...user.headers },
        body: JSON.stringify({ clipType: "topic_clips" })
      }
    );
    expect(rerunBlocked.status).toBe(403);
    const rerunErr = (await rerunBlocked.json()) as { error: { code: string } };
    expect(rerunErr.error.code).toBe("SOURCE_RETENTION_EXPIRED");

    // Unexpired clips remain downloadable & publishable at Day 31
    const clipId = renderedClips[0]!.id;
    const dlDay31 = await harness.instance.app.request(`/api/clips/${clipId}/download`, {
      headers: user.headers
    });
    expect(dlDay31.status).toBe(200);

    const boardDay31 = await harness.instance.app.request(
      `/api/board?workspaceId=${user.workspaceId}`,
      { headers: user.headers }
    );
    expect(boardDay31.status).toBe(200);
    const boardDay31Json = (await boardDay31.json()) as {
      clips: Array<{ id: string; isExpired: boolean; remainingDays: number | null }>;
    };
    const boardClip = boardDay31Json.clips.find((c) => c.id === clipId);
    expect(boardClip?.isExpired).toBe(false);
    expect(boardClip?.remainingDays).toBe(59);

    const publishDay31 = await harness.instance.app.request(`/api/clips/${clipId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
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
    harness.clock.advanceDays(60);

    const dlDay91 = await harness.instance.app.request(`/api/clips/${clipId}/download`, {
      headers: user.headers
    });
    expect(dlDay91.status).toBe(403);
    expect(((await dlDay91.json()) as { error: { code: string } }).error.code).toBe(
      "CLIP_RETENTION_EXPIRED"
    );

    const pubDay91 = await harness.instance.app.request(`/api/clips/${clipId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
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
    harness = await createPgAppHarness({
      initialIso: "2026-08-01T12:00:00.000Z",
      enableDevOutbox: true
    });

    const user = await bootstrapPgOwner(harness, "trial.to.paid@example.com");
    const ing = await harness.instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
    });
    const projectId = ((await ing.json()) as { project: { id: string } }).project.id;

    await harness.instance.app.request(`/api/projects/${projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    await harness.instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({ topN: 1 })
    });
    await waitForReadyClips(harness, user.headers, projectId);

    // Expire trial after 24h
    harness.clock.advanceHours(24);
    const expiredCheck = await harness.instance.app.request(`/api/projects/${projectId}`, {
      headers: user.headers
    });
    expect(((await expiredCheck.json()) as { project: { status: string } }).project.status).toBe(
      "expired"
    );

    // Upgrade at +24h (2026-08-02T12:00:00.000Z)
    const upgradeRes = await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    expect(upgradeRes.status).toBe(200);

    const restored = await harness.instance.app.request(`/api/projects/${projectId}`, {
      headers: user.headers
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

    const clipsRes = await harness.instance.app.request(`/api/projects/${projectId}/clips`, {
      headers: user.headers
    });
    const clipsJson = (await clipsRes.json()) as {
      clips: Array<{ retentionExpiresAt: string | null; remainingDays: number | null }>;
    };
    expect(clipsJson.clips[0]?.retentionExpiresAt).toBe("2026-10-31T12:00:00.000Z");
    expect(clipsJson.clips[0]?.remainingDays).toBe(90);
  });

  it("supports deleting individual clips and sources while preserving published social posts and excluding deleted assets from listings", async () => {
    harness = await createPgAppHarness({
      initialIso: "2026-08-01T12:00:00.000Z",
      enableDevOutbox: true
    });
    const socialPublish = new StubSocialPublishAdapter(harness.clock);
    harness.instance.close();
    await harness.ctx.cleanup();
    harness = await createPgAppHarness({
      clock: harness.clock,
      socialPublish,
      enableDevOutbox: true
    });

    const user = await bootstrapPgOwner(harness, "delete.clip.source@example.com");
    await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });

    await harness.instance.app.request(`/api/workspaces/${user.workspaceId}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({
        platform: "youtube",
        accountLabel: "Creator YT",
        handle: "@creatoryt"
      })
    });
    await harness.instance.app.request(`/api/workspaces/${user.workspaceId}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({
        platform: "instagram",
        accountLabel: "Creator IG",
        handle: "@creatorig"
      })
    });

    // Ingest manual upload so file_path is populated
    const uploadRes = await harness.instance.app.request("/api/sources/upload", {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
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

    await harness.instance.app.request(`/api/projects/${uploadJson.project.id}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    await harness.instance.app.request(`/api/projects/${uploadJson.project.id}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({ topN: 2 })
    });
    const clips = await waitForReadyClips(harness, user.headers, uploadJson.project.id);
    const [clipA, clipB] = [clips[0]!, clips[1]!];

    // Publish clipA to YouTube Shorts
    const pubA = await harness.instance.app.request(`/api/clips/${clipA.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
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
    const draftJobId = randomUUID();
    await harness.ctx.sql`
      INSERT INTO publish_jobs (
        id, clip_id, workspace_id, platform, destination_label,
        title, description, hashtags, status
      ) VALUES (
        ${draftJobId}, ${clipA.id}, ${user.workspaceId}, 'instagram', 'Creator IG (@creatorig)',
        'Draft IG', 'Draft', '[]'::jsonb, 'draft'
      )
    `;

    const schedB = await harness.instance.app.request(`/api/clips/${clipB.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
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
    const delClipA = await harness.instance.app.request(`/api/clips/${clipA.id}`, {
      method: "DELETE",
      headers: user.headers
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

    const [clipARow] = await harness.ctx.sql<
      Array<{
        deleted_at: string | null;
        media_bytes: Uint8Array | null;
        vtt_content: string | null;
        caption_cues: unknown[];
      }>
    >`
      SELECT deleted_at, media_bytes, vtt_content, caption_cues FROM clips WHERE id = ${clipA.id}
    `;
    expect(clipARow?.deleted_at).not.toBeNull();
    expect(clipARow?.media_bytes).toBeNull();
    expect(clipARow?.vtt_content).toBeNull();
    expect(clipARow?.caption_cues).toEqual([]);

    const draftJobRows = await harness.ctx.sql`
      SELECT id FROM publish_jobs WHERE id = ${draftJobId}
    `;
    expect(draftJobRows).toHaveLength(0);

    const publishedJobsA = await harness.ctx.sql`
      SELECT * FROM publish_jobs WHERE clip_id = ${clipA.id} AND status = 'published'
    `;
    expect(publishedJobsA).toHaveLength(1);
    expect(socialPublish.publishedPosts.length).toBe(publishedCountBefore);

    // Deleted clip is excluded from listings and operations reject cleanly
    expect(
      (await harness.instance.app.request(`/api/clips/${clipA.id}`, { headers: user.headers }))
        .status
    ).toBe(404);
    expect(
      (
        await harness.instance.app.request(`/api/clips/${clipA.id}/download`, {
          headers: user.headers
        })
      ).status
    ).toBe(404);
    expect(
      (
        await harness.instance.app.request(`/api/clips/${clipA.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", ...user.headers },
          body: JSON.stringify({ title: "Nope" })
        })
      ).status
    ).toBe(404);

    const projectClipsAfterDel = (await (
      await harness.instance.app.request(`/api/projects/${uploadJson.project.id}/clips`, {
        headers: user.headers
      })
    ).json()) as { clips: Array<{ id: string }> };
    expect(projectClipsAfterDel.clips.map((c) => c.id)).toEqual([clipB.id]);

    const boardAfterDel = (await (
      await harness.instance.app.request(`/api/board?workspaceId=${user.workspaceId}`, {
        headers: user.headers
      })
    ).json()) as { clips: Array<{ id: string }> };
    expect(boardAfterDel.clips.map((c) => c.id)).toEqual([clipB.id]);

    // Delete clipB -> removes scheduled publish_job
    const delClipB = await harness.instance.app.request(`/api/clips/${clipB.id}`, {
      method: "DELETE",
      headers: user.headers
    });
    expect(delClipB.status).toBe(200);
    const schedJobsB = await harness.ctx.sql`
      SELECT id FROM publish_jobs WHERE clip_id = ${clipB.id} AND status = 'scheduled'
    `;
    expect(schedJobsB).toHaveLength(0);

    // Delete source -> marks deleted, clears file_path, wipes cached_transcripts, blocks rerun
    const delSourceRes = await harness.instance.app.request(
      `/api/sources/${uploadJson.source.id}`,
      {
        method: "DELETE",
        headers: user.headers
      }
    );
    expect(delSourceRes.status).toBe(200);

    const [sourceRow] = await harness.ctx.sql<
      Array<{
        status: string;
        deleted_at: string | null;
        file_path: string | null;
      }>
    >`
      SELECT status, deleted_at, file_path FROM sources WHERE id = ${uploadJson.source.id}
    `;
    expect(sourceRow?.status).toBe("deleted");
    expect(sourceRow?.deleted_at).not.toBeNull();
    expect(sourceRow?.file_path).toBeNull();

    const [cachedTranscripts] = await harness.ctx.sql<Array<{ cnt: number }>>`
      SELECT COUNT(*)::int AS cnt FROM cached_transcripts WHERE source_id = ${uploadJson.source.id}
    `;
    expect(cachedTranscripts?.cnt).toBe(0);

    expect(
      (
        await harness.instance.app.request(`/api/sources/${uploadJson.source.id}`, {
          headers: user.headers
        })
      ).status
    ).toBe(404);

    const analyzeDeletedSource = await harness.instance.app.request(
      `/api/projects/${uploadJson.project.id}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...user.headers },
        body: JSON.stringify({ clipType: "viral_clips" })
      }
    );
    expect(analyzeDeletedSource.status).toBe(410);
    expect(((await analyzeDeletedSource.json()) as { error: { code: string } }).error.code).toBe(
      "SOURCE_DELETED"
    );

    const wsOverview = (await (
      await harness.instance.app.request("/api/workspaces", {
        headers: user.headers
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
    harness = await createPgAppHarness({
      initialIso: "2026-08-01T12:00:00.000Z",
      enableDevOutbox: true
    });
    const socialPublish = new StubSocialPublishAdapter(harness.clock);
    harness.instance.close();
    await harness.ctx.cleanup();
    harness = await createPgAppHarness({
      clock: harness.clock,
      socialPublish,
      enableDevOutbox: true
    });

    const user = await bootstrapPgOwner(harness, "delete.project@example.com");
    await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({ plan: "agency", interval: "monthly" })
    });
    await harness.instance.app.request(`/api/workspaces/${user.workspaceId}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({
        platform: "youtube",
        accountLabel: "Agency YT",
        handle: "@agencyyt"
      })
    });
    await harness.instance.app.request(`/api/workspaces/${user.workspaceId}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({
        platform: "instagram",
        accountLabel: "Agency IG",
        handle: "@agencyig"
      })
    });

    const ingRes = await harness.instance.app.request("/api/sources/upload", {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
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

    await harness.instance.app.request(`/api/projects/${ingJson.project.id}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    await harness.instance.app.request(`/api/projects/${ingJson.project.id}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
      body: JSON.stringify({ topN: 2 })
    });
    const clips = await waitForReadyClips(harness, user.headers, ingJson.project.id);

    // Publish clip 1 to BOTH YouTube Shorts and Instagram Reels
    const pubRes = await harness.instance.app.request(`/api/clips/${clips[0]!.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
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
    await harness.instance.app.request(`/api/clips/${clips[1]!.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...user.headers },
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
    const delProjRes = await harness.instance.app.request(`/api/projects/${ingJson.project.id}`, {
      method: "DELETE",
      headers: user.headers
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

    // Verify full Virality cleanup in Postgres
    const [projRow] = await harness.ctx.sql<
      Array<{
        status: string;
        deleted_at: string | null;
        config: unknown;
      }>
    >`
      SELECT status, deleted_at, config FROM projects WHERE id = ${ingJson.project.id}
    `;
    expect(projRow?.status).toBe("deleted");
    expect(projRow?.deleted_at).not.toBeNull();
    expect(projRow?.config).toBeNull();

    const [srcRow] = await harness.ctx.sql<
      Array<{
        status: string;
        deleted_at: string | null;
        file_path: string | null;
      }>
    >`
      SELECT status, deleted_at, file_path FROM sources WHERE id = ${ingJson.source.id}
    `;
    expect(srcRow?.status).toBe("deleted");
    expect(srcRow?.deleted_at).not.toBeNull();
    expect(srcRow?.file_path).toBeNull();

    const [cachedCnt] = await harness.ctx.sql<Array<{ cnt: number }>>`
      SELECT COUNT(*)::int AS cnt FROM cached_transcripts WHERE source_id = ${ingJson.source.id}
    `;
    expect(cachedCnt?.cnt).toBe(0);

    const [momentsCnt] = await harness.ctx.sql<Array<{ cnt: number }>>`
      SELECT COUNT(*)::int AS cnt FROM candidate_moments WHERE project_id = ${ingJson.project.id}
    `;
    expect(momentsCnt?.cnt).toBe(0);

    const wipedClips = await harness.ctx.sql<
      Array<{
        deleted_at: string | null;
        media_bytes: Uint8Array | null;
        vtt_content: string | null;
        caption_cues: unknown[];
      }>
    >`
      SELECT deleted_at, media_bytes, vtt_content, caption_cues FROM clips WHERE project_id = ${ingJson.project.id}
    `;
    expect(wipedClips).toHaveLength(2);
    for (const c of wipedClips) {
      expect(c.deleted_at).not.toBeNull();
      expect(c.media_bytes).toBeNull();
      expect(c.vtt_content).toBeNull();
      expect(c.caption_cues).toEqual([]);
    }

    // Unpublished scheduled job removed, already-published jobs & external posts completely intact!
    const remainingPubJobs = await harness.ctx.sql<
      Array<{ status: string; external_post_id: string | null }>
    >`
      SELECT status, external_post_id FROM publish_jobs WHERE workspace_id = ${user.workspaceId}
    `;
    expect(remainingPubJobs).toHaveLength(2);
    expect(remainingPubJobs.every((j) => j.status === "published")).toBe(true);
    expect(socialPublish.publishedPosts).toEqual(publishedSnapshot);

    // All listing & detail endpoints exclude deleted assets and reject operations
    const listProj = (await (
      await harness.instance.app.request("/api/projects", { headers: user.headers })
    ).json()) as { projects: unknown[] };
    expect(listProj.projects).toHaveLength(0);

    expect(
      (
        await harness.instance.app.request(`/api/projects/${ingJson.project.id}`, {
          headers: user.headers
        })
      ).status
    ).toBe(404);
    expect(
      (
        await harness.instance.app.request(`/api/projects/${ingJson.project.id}/clips`, {
          headers: user.headers
        })
      ).status
    ).toBe(404);
    expect(
      (
        await harness.instance.app.request(`/api/sources/${ingJson.source.id}`, {
          headers: user.headers
        })
      ).status
    ).toBe(404);
    expect(
      (
        await harness.instance.app.request(`/api/clips/${clips[0]!.id}`, {
          headers: user.headers
        })
      ).status
    ).toBe(404);

    const boardRes = (await (
      await harness.instance.app.request(`/api/board?workspaceId=${user.workspaceId}`, {
        headers: user.headers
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
      await harness.instance.app.request("/api/workspaces", { headers: user.headers })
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
      const unverifiedHarness = await createPgAppHarness({
        initialIso: "2026-08-01T12:00:00.000Z"
      });
      try {
        const cfgRes = await unverifiedHarness.instance.app.request("/api/public/config");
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
        unverifiedHarness.instance.close();
        await unverifiedHarness.ctx.cleanup();
      }

      process.env.VIRALITY_NO_TRAINING_VERIFIED = "true";
      const verifiedHarness = await createPgAppHarness({
        initialIso: "2026-08-01T12:00:00.000Z"
      });
      try {
        const cfgRes = await verifiedHarness.instance.app.request("/api/public/config");
        expect(cfgRes.status).toBe(200);
        const cfg = (await cfgRes.json()) as {
          trustClaims: { noModelTraining: boolean };
        };
        expect(cfg.trustClaims.noModelTraining).toBe(true);

        // Verify trial 24h expiry remains intact alongside paid retention
        const trialUser = await bootstrapPgOwner(verifiedHarness, "trial.intact@example.com");
        const ing = await verifiedHarness.instance.app.request("/api/sources/youtube", {
          method: "POST",
          headers: { "content-type": "application/json", ...trialUser.headers },
          body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })
        });
        const ingJson = (await ing.json()) as {
          project: { id: string; isTrial: boolean; expiresAt: string | null };
        };
        expect(ingJson.project.isTrial).toBe(true);
        expect(ingJson.project.expiresAt).toBe("2026-08-02T12:00:00.000Z");

        verifiedHarness.clock.advanceHours(24);
        const after24h = await verifiedHarness.instance.app.request(
          `/api/projects/${ingJson.project.id}`,
          { headers: trialUser.headers }
        );
        const after24hJson = (await after24h.json()) as {
          project: { status: string; isExpired: boolean };
        };
        expect(after24hJson.project.status).toBe("expired");
        expect(after24hJson.project.isExpired).toBe(true);
      } finally {
        verifiedHarness.instance.close();
        await verifiedHarness.ctx.cleanup();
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
