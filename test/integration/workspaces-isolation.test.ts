import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bootstrapPgOwner,
  createPgAppHarness,
  type PgAppHarness
} from "../helpers/pg-app.js";

describe("Multi-client workspaces, presets, credential-safe duplication, and plan limits", () => {
  let harness: PgAppHarness;

  beforeEach(async () => {
    harness = await createPgAppHarness({
      initialIso: "2026-07-01T12:00:00.000Z"
    });
  });

  afterEach(async () => {
    harness.instance.close();
    await harness.ctx.cleanup();
  });

  it("supports workspace CRUD with full brand kit/defaults/postingSchedule, tracks workspace_created, and enforces Free/Pro/Agency limits", async () => {
    const owner = await bootstrapPgOwner(harness, "agency.owner@example.com");

    // Free trial users can prepare additional workspaces without blocking creation
    const trialPrepRes = await harness.instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        name: "Creator Prep A",
        creatorName: "Alex Rivera",
        captionStyle: "high_contrast",
        fontFamily: "Space Grotesk",
        primaryColor: "#ffffff",
        accentColor: "#c5fa52",
        logoUrl: "https://cdn.example.com/alex-logo.png",
        watermarkEnabled: false,
        defaultClipType: "memorable_phrases",
        aspectRatio: "16:9",
        durationMode: "custom",
        durationMinSec: 15,
        durationMaxSec: 45,
        language: "es",
        qualityMode: "stricter",
        autoHook: false,
        smartReframing: true,
        aiMusic: true,
        splitScreenEnabled: true,
        splitScreenPreset: "kinetic_abstract",
        splitRatio: "60:40",
        postingSchedule: {
          timezone: "America/New_York",
          preferredDays: ["Mon", "Wed", "Fri"],
          preferredTimes: ["11:30", "17:00"],
          cadenceNote: "3 Shorts per week"
        }
      })
    });
    expect(trialPrepRes.status).toBe(201);
    const prepBody = (await trialPrepRes.json()) as {
      workspace: {
        id: string;
        name: string;
        creatorName: string;
        captionStyle: string;
        fontFamily: string;
        primaryColor: string;
        accentColor: string;
        logoUrl: string | null;
        watermarkEnabled: boolean;
        defaultClipType: string;
        aspectRatio: string;
        durationMode: string;
        durationMinSec: number;
        durationMaxSec: number;
        language: string;
        qualityMode: string;
        autoHook: boolean;
        smartReframing: boolean;
        aiMusic: boolean;
        splitScreenEnabled: boolean;
        splitScreenPreset: string | null;
        splitRatio: string;
        postingSchedule: {
          timezone: string;
          preferredDays: string[];
          preferredTimes: string[];
          cadenceNote: string;
        } | null;
      };
    };

    expect(prepBody.workspace.name).toBe("Creator Prep A");
    expect(prepBody.workspace.creatorName).toBe("Alex Rivera");
    expect(prepBody.workspace.captionStyle).toBe("high_contrast");
    expect(prepBody.workspace.fontFamily).toBe("Space Grotesk");
    expect(prepBody.workspace.logoUrl).toBe("https://cdn.example.com/alex-logo.png");
    expect(prepBody.workspace.watermarkEnabled).toBe(false);
    expect(prepBody.workspace.defaultClipType).toBe("memorable_phrases");
    expect(prepBody.workspace.aspectRatio).toBe("16:9");
    expect(prepBody.workspace.durationMode).toBe("custom");
    expect(prepBody.workspace.durationMinSec).toBe(15);
    expect(prepBody.workspace.durationMaxSec).toBe(45);
    expect(prepBody.workspace.language).toBe("es");
    expect(prepBody.workspace.qualityMode).toBe("stricter");
    expect(prepBody.workspace.autoHook).toBe(false);
    expect(prepBody.workspace.smartReframing).toBe(true);
    expect(prepBody.workspace.aiMusic).toBe(true);
    expect(prepBody.workspace.splitScreenEnabled).toBe(true);
    expect(prepBody.workspace.splitScreenPreset).toBe("kinetic_abstract");
    expect(prepBody.workspace.splitRatio).toBe("60:40");
    expect(prepBody.workspace.postingSchedule).toEqual({
      timezone: "America/New_York",
      preferredDays: ["Mon", "Wed", "Fri"],
      preferredTimes: ["11:30", "17:00"],
      cadenceNote: "3 Shorts per week"
    });

    // Update workspace brand kit & schedule
    const patchRes = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(prepBody.workspace.id)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({
          creatorName: "Alex Rivera Updated",
          accentColor: "#7dd3fc",
          qualityMode: "more_volume"
        })
      }
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      workspace: { creatorName: string; accentColor: string; qualityMode: string };
    };
    expect(patched.workspace.creatorName).toBe("Alex Rivera Updated");
    expect(patched.workspace.accentColor).toBe("#7dd3fc");
    expect(patched.workspace.qualityMode).toBe("more_volume");

    // Promote to Pro via billing checkout -> max 3 workspaces total (currently 2: default + Creator Prep A)
    const proCheckout = await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    expect(proCheckout.status).toBe(200);

    const thirdWsRes = await harness.instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ name: "Creator Three", creatorName: "Samira" })
    });
    expect(thirdWsRes.status).toBe(201);

    // 4th workspace on Pro is blocked
    const fourthProRes = await harness.instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ name: "Creator Four", creatorName: "Jordan" })
    });
    expect(fourthProRes.status).toBe(403);
    const fourthErr = (await fourthProRes.json()) as { error: { code: string } };
    expect(fourthErr.error.code).toBe("WORKSPACE_LIMIT_REACHED");

    // Deleting a non-default workspace frees capacity; deleting default is rejected
    const deleteDefaultRes = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(owner.defaultWorkspaceId)}`,
      { method: "DELETE", headers: owner.headers }
    );
    expect(deleteDefaultRes.status).toBe(400);

    const thirdBody = (await thirdWsRes.json()) as { workspace: { id: string } };
    const deleteThirdRes = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(thirdBody.workspace.id)}`,
      { method: "DELETE", headers: owner.headers }
    );
    expect(deleteThirdRes.status).toBe(200);

    // Promote to Agency via billing checkout -> max 10 workspaces total (currently 2)
    const agencyCheckout = await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ plan: "agency", interval: "monthly" })
    });
    expect(agencyCheckout.status).toBe(200);

    for (let i = 3; i <= 10; i += 1) {
      const res = await harness.instance.app.request("/api/workspaces", {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ name: `Agency Client ${i}`, creatorName: `Client ${i}` })
      });
      expect(res.status).toBe(201);
    }

    // 11th workspace on Agency is blocked
    const eleventhAgencyRes = await harness.instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ name: "Agency Client 11" })
    });
    expect(eleventhAgencyRes.status).toBe(403);
    const eleventhErr = (await eleventhAgencyRes.json()) as { error: { code: string } };
    expect(eleventhErr.error.code).toBe("WORKSPACE_LIMIT_REACHED");

    // Verify workspace_created analytics events were emitted for created and duplicated workspaces
    const events = await harness.ctx.sql<Array<{ event_name: string }>>`
      SELECT event_name FROM analytics_events
      WHERE account_id = ${owner.userId} AND event_name = 'workspace_created'
    `;
    expect(events.length).toBe(10);
  });

  it("manages multiple named Configure presets per workspace and prefills /api/projects/configure-context on preset apply or workspace switch", async () => {
    const owner = await bootstrapPgOwner(harness, "presets.clipper@example.com");

    const wsBRes = await harness.instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        name: "Podcast Client B",
        creatorName: "Maya Lin",
        defaultClipType: "topic_clips",
        aspectRatio: "1:1",
        captionStyle: "clean_minimal",
        fontFamily: "Inter",
        autoHook: false,
        aiMusic: true
      })
    });
    expect(wsBRes.status).toBe(201);
    const wsB = (await wsBRes.json()) as { workspace: { id: string } };

    // Create two named presets inside Workspace B
    const p1Res = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsB.workspace.id)}/presets`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({
          name: "Deep-Dive Topics",
          config: {
            clipType: "topic_clips",
            qualityMode: "stricter",
            aspectRatio: "1:1",
            durationMode: "custom",
            durationMinSec: 30,
            durationMaxSec: 90,
            splitScreenEnabled: false
          }
        })
      }
    );
    expect(p1Res.status).toBe(201);

    const p2Res = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsB.workspace.id)}/presets`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({
          name: "Punchy Shorts",
          config: {
            clipType: "jokes_funny_moments",
            qualityMode: "more_volume",
            aspectRatio: "9:16",
            autoHook: true,
            smartReframing: true,
            aiMusic: false,
            captionStyle: "boxed_word",
            splitScreenEnabled: true,
            splitScreenPreset: "studio_gradient",
            splitRatio: "70:30"
          }
        })
      }
    );
    expect(p2Res.status).toBe(201);
    const p2Body = (await p2Res.json()) as { preset: { id: string; name: string } };

    // Update preset 2 name
    const patchPresetRes = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsB.workspace.id)}/presets/${encodeURIComponent(
        p2Body.preset.id
      )}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ name: "Punchy Reels & Shorts" })
      }
    );
    expect(patchPresetRes.status).toBe(200);

    // Apply preset 2 onto Workspace B
    const applyRes = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsB.workspace.id)}/presets/${encodeURIComponent(
        p2Body.preset.id
      )}/apply`,
      { method: "POST", headers: owner.headers }
    );
    expect(applyRes.status).toBe(200);
    const applied = (await applyRes.json()) as {
      workspace: {
        defaultClipType: string;
        aspectRatio: string;
        captionStyle: string;
        splitScreenEnabled: boolean;
        splitScreenPreset: string | null;
        splitRatio: string;
      };
    };
    expect(applied.workspace.defaultClipType).toBe("jokes_funny_moments");
    expect(applied.workspace.aspectRatio).toBe("9:16");
    expect(applied.workspace.captionStyle).toBe("boxed_word");
    expect(applied.workspace.splitScreenEnabled).toBe(true);
    expect(applied.workspace.splitScreenPreset).toBe("studio_gradient");
    expect(applied.workspace.splitRatio).toBe("70:30");

    // Switch active workspace to B -> configure-context reflects B + its 2 presets
    const switchRes = await harness.instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ workspaceId: wsB.workspace.id })
    });
    expect(switchRes.status).toBe(200);

    const ctxBRes = await harness.instance.app.request("/api/projects/configure-context", {
      headers: owner.headers
    });
    expect(ctxBRes.status).toBe(200);
    const ctxB = (await ctxBRes.json()) as {
      workspace: { id: string };
      config: { clipType: string; captionStyle: string; splitRatio: string };
      presets: Array<{ id: string; name: string }>;
    };
    expect(ctxB.workspace.id).toBe(wsB.workspace.id);
    expect(ctxB.config.clipType).toBe("jokes_funny_moments");
    expect(ctxB.config.captionStyle).toBe("boxed_word");
    expect(ctxB.config.splitRatio).toBe("70:30");
    expect(ctxB.presets.map((p) => p.name)).toEqual([
      "Deep-Dive Topics",
      "Punchy Reels & Shorts"
    ]);

    // Switch back to default workspace -> isolated style and 0 presets
    await harness.instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ workspaceId: owner.defaultWorkspaceId })
    });

    const ctxDefaultRes = await harness.instance.app.request("/api/projects/configure-context", {
      headers: owner.headers
    });
    const ctxDefault = (await ctxDefaultRes.json()) as {
      config: { clipType: string; captionStyle: string };
      presets: unknown[];
    };
    expect(ctxDefault.config.clipType).toBe("viral_clips");
    expect(ctxDefault.config.captionStyle).toBe("clean_minimal");
    expect(ctxDefault.presets).toEqual([]);

    // Delete preset 1 in Workspace B
    const p1Body = (await p1Res.json()) as { preset: { id: string } };
    const delPresetRes = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsB.workspace.id)}/presets/${encodeURIComponent(
        p1Body.preset.id
      )}`,
      { method: "DELETE", headers: owner.headers }
    );
    expect(delPresetRes.status).toBe(200);

    const listPresetsRes = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsB.workspace.id)}/presets`,
      { headers: owner.headers }
    );
    const listPresets = (await listPresetsRes.json()) as { presets: Array<{ id: string }> };
    expect(listPresets.presets).toHaveLength(1);
  });

  it("duplicates a workspace safely: copies style/defaults/presets ONLY and strips all social connections, OAuth tokens, sources, projects, moments, clips, and publish jobs", async () => {
    const owner = await bootstrapPgOwner(harness, "isolation.owner@example.com");

    // Promote to Pro via billing checkout so workspace has multi-workspace capacity
    await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });

    // Create Client A workspace with custom brand kit, schedule, presets, social connections, and content
    const createARes = await harness.instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        name: "Client Alpha",
        creatorName: "Devon Brooks",
        captionStyle: "boxed_word",
        fontFamily: "Plus Jakarta Sans",
        primaryColor: "#fef08a",
        accentColor: "#38bdf8",
        logoUrl: "https://cdn.example.com/devon.svg",
        watermarkEnabled: false,
        defaultClipType: "topic_clips",
        aspectRatio: "1:1",
        durationMode: "custom",
        durationMinSec: 25,
        durationMaxSec: 55,
        language: "fr",
        qualityMode: "stricter",
        autoHook: true,
        smartReframing: false,
        aiMusic: true,
        splitScreenEnabled: true,
        splitScreenPreset: "craft_process",
        splitRatio: "60:40",
        postingSchedule: {
          timezone: "Europe/Paris",
          preferredDays: ["Tue", "Thu"],
          preferredTimes: ["18:00"],
          cadenceNote: "French market evening drop"
        }
      })
    });
    expect(createARes.status).toBe(201);
    const wsA = ((await createARes.json()) as { workspace: { id: string } }).workspace;

    // Add 2 named presets to Client Alpha
    await harness.instance.app.request(`/api/workspaces/${encodeURIComponent(wsA.id)}/presets`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        name: "French Topic Breakdown",
        config: { clipType: "topic_clips", language: "fr", qualityMode: "stricter" }
      })
    });
    await harness.instance.app.request(`/api/workspaces/${encodeURIComponent(wsA.id)}/presets`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        name: "French Punchlines",
        config: { clipType: "jokes_funny_moments", language: "fr" }
      })
    });

    // Connect YouTube + Instagram social destinations on Client Alpha
    const ytConnectRes = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsA.id)}/connections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({
          platform: "youtube",
          accountLabel: "Devon Shorts Official",
          handle: "@devon_shorts"
        })
      }
    );
    expect(ytConnectRes.status).toBe(201);
    const ytConnRaw = await ytConnectRes.text();
    expect(ytConnRaw).not.toContain("oauthTokenRef");
    expect(ytConnRaw).not.toContain("stub-oauth-");

    const igConnectRes = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsA.id)}/connections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({
          platform: "instagram",
          accountLabel: "Devon Reels",
          handle: "@devon.reels"
        })
      }
    );
    expect(igConnectRes.status).toBe(201);

    // Confirm oauth_token_ref exists in Postgres for Client Alpha and never leaks
    const alphaConnsDb = await harness.ctx.sql<Array<{ oauth_token_ref: string }>>`
      SELECT oauth_token_ref FROM social_connections WHERE workspace_id = ${wsA.id}
    `;
    expect(alphaConnsDb).toHaveLength(2);
    expect(alphaConnsDb.every((c) => c.oauth_token_ref.startsWith("stub-oauth-"))).toBe(true);

    // Ingest source via HTTP and seed downstream Postgres clip/publish rows in Client Alpha
    const ingestRes = await harness.instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({
        workspaceId: wsA.id,
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
      })
    });
    expect(ingestRes.status).toBe(201);
    const ingested = (await ingestRes.json()) as { project: { id: string } };

    const clipId = randomUUID();
    await harness.ctx.sql`
      INSERT INTO clips (
        id, project_id, workspace_id, title, start_sec, end_sec, render_status
      ) VALUES (
        ${clipId}, ${ingested.project.id}, ${wsA.id}, 'Alpha Clip', 10, 40, 'ready'
      )
    `;
    await harness.ctx.sql`
      INSERT INTO publish_jobs (
        id, clip_id, workspace_id, platform, destination_label, title, description, status
      ) VALUES (
        ${randomUUID()}, ${clipId}, ${wsA.id}, 'youtube', '@devon_shorts', 'Alpha Title', 'Alpha Desc', 'published'
      )
    `;

    // Duplicate Client Alpha -> Client Beta
    const dupRes = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsA.id)}/duplicate`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ name: "Client Beta", creatorName: "Noah Vance" })
      }
    );
    expect(dupRes.status).toBe(201);
    const dupText = await dupRes.text();
    for (const tokenRow of alphaConnsDb) {
      expect(dupText).not.toContain(tokenRow.oauth_token_ref);
    }
    expect(dupText).not.toContain("@devon_shorts");
    expect(dupText).not.toContain("@devon.reels");

    const dupBody = JSON.parse(dupText) as {
      workspace: {
        id: string;
        name: string;
        creatorName: string;
        isDefault: boolean;
        captionStyle: string;
        fontFamily: string;
        primaryColor: string;
        accentColor: string;
        logoUrl: string | null;
        watermarkEnabled: boolean;
        defaultClipType: string;
        aspectRatio: string;
        durationMode: string;
        durationMinSec: number;
        durationMaxSec: number;
        language: string;
        qualityMode: string;
        autoHook: boolean;
        smartReframing: boolean;
        aiMusic: boolean;
        splitScreenEnabled: boolean;
        splitScreenPreset: string | null;
        splitRatio: string;
        postingSchedule: { timezone: string; preferredDays: string[] } | null;
      };
      presets: Array<{ id: string; workspaceId: string; name: string }>;
      socialConnections: unknown[];
      counts: { sources: number; projects: number; clips: number; publishJobs: number };
    };

    const wsB = dupBody.workspace;
    expect(wsB.id).not.toBe(wsA.id);
    expect(wsB.name).toBe("Client Beta");
    expect(wsB.creatorName).toBe("Noah Vance");
    expect(wsB.isDefault).toBe(false);
    expect(wsB.captionStyle).toBe("boxed_word");
    expect(wsB.fontFamily).toBe("Plus Jakarta Sans");
    expect(wsB.primaryColor).toBe("#fef08a");
    expect(wsB.accentColor).toBe("#38bdf8");
    expect(wsB.logoUrl).toBe("https://cdn.example.com/devon.svg");
    expect(wsB.watermarkEnabled).toBe(false);
    expect(wsB.defaultClipType).toBe("topic_clips");
    expect(wsB.aspectRatio).toBe("1:1");
    expect(wsB.durationMode).toBe("custom");
    expect(wsB.durationMinSec).toBe(25);
    expect(wsB.durationMaxSec).toBe(55);
    expect(wsB.language).toBe("fr");
    expect(wsB.qualityMode).toBe("stricter");
    expect(wsB.autoHook).toBe(true);
    expect(wsB.smartReframing).toBe(false);
    expect(wsB.aiMusic).toBe(true);
    expect(wsB.splitScreenEnabled).toBe(true);
    expect(wsB.splitScreenPreset).toBe("craft_process");
    expect(wsB.splitRatio).toBe("60:40");
    expect(wsB.postingSchedule?.timezone).toBe("Europe/Paris");
    expect(wsB.postingSchedule?.preferredDays).toEqual(["Tue", "Thu"]);

    // Presets were copied with new IDs bound to Client Beta
    expect(dupBody.presets).toHaveLength(2);
    expect(dupBody.presets.map((p) => p.name)).toEqual([
      "French Topic Breakdown",
      "French Punchlines"
    ]);
    expect(dupBody.presets.every((p) => p.workspaceId === wsB.id)).toBe(true);

    // Zero social connections, sources, projects, clips, or publish jobs copied
    expect(dupBody.socialConnections).toEqual([]);
    expect(dupBody.counts).toEqual({
      sources: 0,
      projects: 0,
      clips: 0,
      publishJobs: 0
    });

    const [dbCountsB] = await harness.ctx.sql<
      Array<{
        conns: number;
        sources: number;
        projects: number;
        clips: number;
        jobs: number;
      }>
    >`
      SELECT
        (SELECT COUNT(*)::int FROM social_connections WHERE workspace_id = ${wsB.id}) AS conns,
        (SELECT COUNT(*)::int FROM sources WHERE workspace_id = ${wsB.id}) AS sources,
        (SELECT COUNT(*)::int FROM projects WHERE workspace_id = ${wsB.id}) AS projects,
        (SELECT COUNT(*)::int FROM clips WHERE workspace_id = ${wsB.id}) AS clips,
        (SELECT COUNT(*)::int FROM publish_jobs WHERE workspace_id = ${wsB.id}) AS jobs
    `;
    expect([
      dbCountsB?.conns,
      dbCountsB?.sources,
      dbCountsB?.projects,
      dbCountsB?.clips,
      dbCountsB?.jobs
    ]).toEqual([0, 0, 0, 0, 0]);

    // Mutating Client Beta does NOT mutate Client Alpha
    await harness.instance.app.request(`/api/workspaces/${encodeURIComponent(wsB.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ captionStyle: "clean_minimal", accentColor: "#ffffff" })
    });
    const alphaCheckRes = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsA.id)}`,
      { headers: owner.headers }
    );
    const alphaCheck = (await alphaCheckRes.json()) as {
      workspace: { captionStyle: string; accentColor: string };
      socialConnections: Array<{ handle: string }>;
      counts: { sources: number; projects: number; clips: number; publishJobs: number };
    };
    expect(alphaCheck.workspace.captionStyle).toBe("boxed_word");
    expect(alphaCheck.workspace.accentColor).toBe("#38bdf8");
    expect(alphaCheck.socialConnections).toHaveLength(2);
    expect(alphaCheck.counts.sources).toBe(1);
    expect(alphaCheck.counts.projects).toBe(1);
    expect(alphaCheck.counts.clips).toBe(1);
    expect(alphaCheck.counts.publishJobs).toBe(1);

    // Duplication emitted workspace_created with duplicatedFromWorkspaceId
    const dupEvent = await harness.ctx.sql<
      Array<{ properties: Record<string, unknown> }>
    >`
      SELECT properties FROM analytics_events
      WHERE account_id = ${owner.userId} AND workspace_id = ${wsB.id} AND event_name = 'workspace_created'
    `;
    expect(dupEvent).toHaveLength(1);
    expect(dupEvent[0]?.properties).toMatchObject({
      isDefault: false,
      duplicatedFromWorkspaceId: wsA.id
    });

    // Cross-user isolation: a second user cannot read, duplicate, or view non-UUID workspaces
    const other = await bootstrapPgOwner(harness, "other.user@example.com");
    const crossRead = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsA.id)}`,
      { headers: other.headers }
    );
    expect(crossRead.status).toBe(404);
    const nonUuidRead = await harness.instance.app.request(
      `/api/workspaces/not-a-valid-uuid`,
      { headers: other.headers }
    );
    expect(nonUuidRead.status).toBe(404);
    const crossDup = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsA.id)}/duplicate`,
      { method: "POST", headers: other.headers }
    );
    expect(crossDup.status).toBe(404);
  });

  it("enforces OWNER_REQUIRED (403) for Member actors on owner-only routes and notifies owner on Member social destination changes", async () => {
    const owner = await bootstrapPgOwner(harness, "agency.boss@example.com");
    await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ plan: "agency", interval: "monthly" })
    });
    await harness.instance.app.request("/api/billing/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ addSeats: 2 })
    });

    const wsRes = await harness.instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ name: "Shared Client Workspace" })
    });
    expect(wsRes.status).toBe(201);
    const sharedWs = ((await wsRes.json()) as { workspace: { id: string } }).workspace;

    // Seed an active Member seat in Postgres
    const memberAuth = await harness.ctx.insertAuthUser(undefined, "member.editor@example.com");
    await harness.ctx.sql`
      INSERT INTO account_seats (
        account_id, auth_user_id, email, name, status, active_workspace_id, accepted_at
      ) VALUES (
        ${owner.userId}, ${memberAuth.id}, ${memberAuth.email}, 'Taylor Editor', 'active', ${owner.defaultWorkspaceId}, now()
      )
    `;
    const memberToken = `tok-member-${randomUUID()}`;
    harness.jwtVerifier.registerToken(memberToken, {
      authUserId: memberAuth.id,
      email: memberAuth.email
    });
    const memberHeaders = { authorization: `Bearer ${memberToken}` };

    // Member cannot delete workspaces or view owner-only seats endpoint
    const memberDelWs = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(sharedWs.id)}`,
      { method: "DELETE", headers: memberHeaders }
    );
    expect(memberDelWs.status).toBe(403);
    expect(((await memberDelWs.json()) as { error: { code: string } }).error.code).toBe(
      "OWNER_REQUIRED"
    );

    const memberSeats = await harness.instance.app.request("/api/workspaces/seats", {
      headers: memberHeaders
    });
    expect(memberSeats.status).toBe(403);
    expect(((await memberSeats.json()) as { error: { code: string } }).error.code).toBe(
      "OWNER_REQUIRED"
    );

    // Owner GET /api/workspaces/seats reads Agency seat summary from Postgres
    const ownerSeatsRes = await harness.instance.app.request("/api/workspaces/seats", {
      headers: owner.headers
    });
    expect(ownerSeatsRes.status).toBe(200);
    const ownerSeats = (await ownerSeatsRes.json()) as {
      plan: string;
      includedSeats: number;
      extraSeats: number;
      totalSeats: number;
      usedSeats: number;
      seats: Array<{ email: string; isOwner: boolean }>;
    };
    expect(ownerSeats).toMatchObject({
      plan: "agency",
      includedSeats: 3,
      extraSeats: 2,
      totalSeats: 5,
      usedSeats: 2
    });
    expect(ownerSeats.seats.map((s) => s.email)).toEqual([
      "agency.boss@example.com",
      "member.editor@example.com"
    ]);

    // Member connecting a social destination emits analytics event and owner alert email
    const connectRes = await harness.instance.app.request(
      `/api/workspaces/${encodeURIComponent(sharedWs.id)}/connections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...memberHeaders },
        body: JSON.stringify({
          platform: "youtube",
          accountLabel: "Client Channel",
          handle: "@client_yt"
        })
      }
    );
    expect(connectRes.status).toBe(201);
    const alertEmail = harness.email.outbox.find(
      (msg) =>
        msg.kind === "social_connection_alert" && msg.to === "agency.boss@example.com"
    );
    expect(alertEmail).toBeDefined();

    const socialEvents = await harness.ctx.sql<Array<{ event_name: string }>>`
      SELECT event_name FROM analytics_events
      WHERE account_id = ${owner.userId} AND event_name = 'social_connection_updated'
    `;
    expect(socialEvents).toHaveLength(1);
  });

  it("enforces Pro (1 seat) and Agency (3 included seats + add-on seats) team seat limits", async () => {
    const owner = await bootstrapPgOwner(harness, "agency.seats@example.com");

    // Promote to Pro -> 1 seat (Owner only), inviting a teammate returns 403 SEAT_LIMIT_REACHED
    await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    const proAddRes = await harness.instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ email: "member1@agency.test" })
    });
    expect(proAddRes.status).toBe(403);
    expect(((await proAddRes.json()) as { error: { code: string } }).error.code).toBe(
      "SEAT_LIMIT_REACHED"
    );

    // Promote to Agency -> 3 included seats (1 Owner + 2 additional team members)
    await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ plan: "agency", interval: "monthly" })
    });

    const s1 = await harness.instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ email: "editor1@agency.test", name: "Editor One" })
    });
    expect(s1.status).toBe(201);

    const s2 = await harness.instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ email: "editor2@agency.test", name: "Editor Two" })
    });
    expect(s2.status).toBe(201);

    // 4th seat exceeds Agency included capacity (3)
    const fourthSeat = await harness.instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ email: "editor3@agency.test" })
    });
    expect(fourthSeat.status).toBe(403);

    // Adding an extra seat raises capacity to 4 and lets the 4th seat through
    const addSeatRes = await harness.instance.app.request("/api/billing/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ addSeats: 1 })
    });
    expect(addSeatRes.status).toBe(200);
    const s3 = await harness.instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ email: "editor3@agency.test", name: "Editor Three" })
    });
    expect(s3.status).toBe(201);
    const s3Body = (await s3.json()) as {
      summary: { totalSeats: number; usedSeats: number; extraSeats: number };
    };
    expect(s3Body.summary).toMatchObject({
      totalSeats: 4,
      usedSeats: 4,
      extraSeats: 1
    });

    // Removing one team seat reduces usedSeats to 3 and clears Supabase Identity
    const seat1Id = ((await s1.json()) as { seat: { id: string } }).seat.id;
    const rmRes = await harness.instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(seat1Id)}`,
      { method: "DELETE", headers: owner.headers }
    );
    expect(rmRes.status).toBe(200);
    const rmBody = (await rmRes.json()) as { summary: { usedSeats: number } };
    expect(rmBody.summary.usedSeats).toBe(3);
  });
});
