import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import { MutableClock, StubEmailAdapter } from "../../src/server/adapters/stubs.js";

async function registerAndVerify(
  instance: AppInstance,
  email: StubEmailAdapter,
  emailAddress: string
): Promise<{ cookie: string; userId: string; defaultWorkspaceId: string }> {
  const signupRes = await instance.app.request("/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: emailAddress,
      password: "secure-password-123"
    })
  });
  expect(signupRes.status).toBe(201);

  const sent = email.outbox.find(
    (msg) => msg.kind === "verification" && msg.to === emailAddress.toLowerCase()
  );
  if (!sent || sent.kind !== "verification") {
    throw new Error(`Expected verification email for ${emailAddress}`);
  }

  const verifyRes = await instance.app.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: sent.token })
  });
  expect(verifyRes.status).toBe(200);
  const cookie = verifyRes.headers.get("set-cookie")!.split(";")[0]!;
  const body = (await verifyRes.json()) as {
    user: { id: string };
    activeWorkspace: { id: string };
  };

  return {
    cookie,
    userId: body.user.id,
    defaultWorkspaceId: body.activeWorkspace.id
  };
}

describe("Multi-client workspaces, presets, credential-safe duplication, and plan limits", () => {
  let instance: AppInstance;
  let clock: MutableClock;
  let email: StubEmailAdapter;

  beforeEach(() => {
    clock = new MutableClock("2026-07-01T12:00:00.000Z");
    email = new StubEmailAdapter(clock);
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email
    });
  });

  afterEach(() => {
    instance.close();
  });

  it("supports workspace CRUD with full brand kit/defaults/postingSchedule, tracks workspace_created, and enforces Free/Pro/Agency limits", async () => {
    const { cookie, userId, defaultWorkspaceId } = await registerAndVerify(
      instance,
      email,
      "agency.owner@example.com"
    );

    // Free trial users can prepare additional workspaces without blocking creation
    const trialPrepRes = await instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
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
    const patchRes = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(prepBody.workspace.id)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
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

    // Upgrade to Pro -> max 3 workspaces total (currently 2: default + Creator Prep A)
    const proUpgrade = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    expect(proUpgrade.status).toBe(200);

    const thirdWsRes = await instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Creator Three", creatorName: "Samira" })
    });
    expect(thirdWsRes.status).toBe(201);

    // 4th workspace on Pro is blocked
    const fourthProRes = await instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Creator Four", creatorName: "Jordan" })
    });
    expect(fourthProRes.status).toBe(403);
    const fourthErr = (await fourthProRes.json()) as { error: { code: string } };
    expect(fourthErr.error.code).toBe("WORKSPACE_LIMIT_REACHED");

    // Deleting a non-default workspace frees capacity; deleting default is rejected
    const deleteDefaultRes = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(defaultWorkspaceId)}`,
      { method: "DELETE", headers: { cookie } }
    );
    expect(deleteDefaultRes.status).toBe(400);

    const thirdBody = (await thirdWsRes.json()) as { workspace: { id: string } };
    const deleteThirdRes = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(thirdBody.workspace.id)}`,
      { method: "DELETE", headers: { cookie } }
    );
    expect(deleteThirdRes.status).toBe(200);

    // Upgrade to Agency -> max 10 workspaces total (currently 2)
    const agencyUpgrade = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ plan: "agency", interval: "monthly" })
    });
    expect(agencyUpgrade.status).toBe(200);

    for (let i = 3; i <= 10; i += 1) {
      const res = await instance.app.request("/api/workspaces", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ name: `Agency Client ${i}`, creatorName: `Client ${i}` })
      });
      expect(res.status).toBe(201);
    }

    // 11th workspace on Agency is blocked
    const eleventhAgencyRes = await instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Agency Client 11" })
    });
    expect(eleventhAgencyRes.status).toBe(403);
    const eleventhErr = (await eleventhAgencyRes.json()) as { error: { code: string } };
    expect(eleventhErr.error.code).toBe("WORKSPACE_LIMIT_REACHED");

    // Verify workspace_created analytics events were emitted for default + created workspaces
    const events = instance.services.db
      .prepare(`SELECT event_name FROM analytics_events WHERE user_id = ? AND event_name = 'workspace_created'`)
      .all(userId) as Array<{ event_name: string }>;
    expect(events.length).toBe(11);
  });

  it("manages multiple named Configure presets per workspace and prefills /api/projects/configure-context on preset apply or workspace switch", async () => {
    const { cookie, defaultWorkspaceId } = await registerAndVerify(
      instance,
      email,
      "presets.clipper@example.com"
    );

    const wsBRes = await instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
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
    const p1Res = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsB.workspace.id)}/presets`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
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

    const p2Res = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsB.workspace.id)}/presets`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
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
    const patchPresetRes = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsB.workspace.id)}/presets/${encodeURIComponent(
        p2Body.preset.id
      )}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ name: "Punchy Reels & Shorts" })
      }
    );
    expect(patchPresetRes.status).toBe(200);

    // Apply preset 2 onto Workspace B
    const applyRes = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsB.workspace.id)}/presets/${encodeURIComponent(
        p2Body.preset.id
      )}/apply`,
      { method: "POST", headers: { cookie } }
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
    const switchRes = await instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ workspaceId: wsB.workspace.id })
    });
    expect(switchRes.status).toBe(200);

    const ctxBRes = await instance.app.request("/api/projects/configure-context", {
      headers: { cookie }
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
    await instance.app.request("/api/auth/active-workspace", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ workspaceId: defaultWorkspaceId })
    });

    const ctxDefaultRes = await instance.app.request("/api/projects/configure-context", {
      headers: { cookie }
    });
    const ctxDefault = (await ctxDefaultRes.json()) as {
      config: { clipType: string; captionStyle: string };
      presets: unknown[];
    };
    expect(ctxDefault.config.clipType).toBe("viral_clips");
    expect(ctxDefault.config.captionStyle).toBe("bold_lime");
    expect(ctxDefault.presets).toEqual([]);

    // Delete preset 1 in Workspace B
    const p1Body = (await p1Res.json()) as { preset: { id: string } };
    const delPresetRes = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsB.workspace.id)}/presets/${encodeURIComponent(
        p1Body.preset.id
      )}`,
      { method: "DELETE", headers: { cookie } }
    );
    expect(delPresetRes.status).toBe(200);

    const listPresetsRes = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsB.workspace.id)}/presets`,
      { headers: { cookie } }
    );
    const listPresets = (await listPresetsRes.json()) as { presets: Array<{ id: string }> };
    expect(listPresets.presets).toHaveLength(1);
  });

  it("duplicates a workspace safely: copies style/defaults/presets ONLY and strips all social connections, OAuth tokens, sources, projects, moments, clips, and publish jobs", async () => {
    const { cookie, userId } = await registerAndVerify(
      instance,
      email,
      "isolation.owner@example.com"
    );

    // Upgrade to Pro so workspace has clean paid flow + multi-workspace capacity
    await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });

    // Create Client A workspace with custom brand kit, schedule, presets, social connections, and full content
    const createARes = await instance.app.request("/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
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
    await instance.app.request(`/api/workspaces/${encodeURIComponent(wsA.id)}/presets`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "French Topic Breakdown",
        config: { clipType: "topic_clips", language: "fr", qualityMode: "stricter" }
      })
    });
    await instance.app.request(`/api/workspaces/${encodeURIComponent(wsA.id)}/presets`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "French Punchlines",
        config: { clipType: "jokes_funny_moments", language: "fr" }
      })
    });

    // Connect YouTube + Instagram social destinations on Client Alpha
    const ytConnectRes = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsA.id)}/connections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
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

    const igConnectRes = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsA.id)}/connections`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          platform: "instagram",
          accountLabel: "Devon Reels",
          handle: "@devon.reels"
        })
      }
    );
    expect(igConnectRes.status).toBe(201);

    // Confirm oauth_token_ref exists in DB for Client Alpha
    const alphaConnsDb = instance.services.db
      .prepare(`SELECT oauth_token_ref FROM social_connections WHERE workspace_id = ?`)
      .all(wsA.id) as Array<{ oauth_token_ref: string }>;
    expect(alphaConnsDb).toHaveLength(2);
    expect(alphaConnsDb.every((c) => c.oauth_token_ref.startsWith("stub-oauth-"))).toBe(true);

    // Ingest source, analyze moments, render clips, and seed a publish_jobs row in Client Alpha
    const ingestRes = await instance.app.request("/api/sources/youtube", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        workspaceId: wsA.id,
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
      })
    });
    expect(ingestRes.status).toBe(201);
    const ingested = (await ingestRes.json()) as { project: { id: string } };

    const analyzeRes = await instance.app.request(
      `/api/projects/${encodeURIComponent(ingested.project.id)}/analyze`,
      { method: "POST", headers: { cookie } }
    );
    expect(analyzeRes.status).toBe(201);

    const renderRes = await instance.app.request(
      `/api/projects/${encodeURIComponent(ingested.project.id)}/render`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ topN: 2 })
      }
    );
    expect(renderRes.status).toBe(202);
    const rendered = (await renderRes.json()) as { clips: Array<{ id: string }> };
    expect(rendered.clips.length).toBeGreaterThan(0);

    instance.services.db
      .prepare(
        `INSERT INTO publish_jobs (
          id, clip_id, workspace_id, platform, destination_label, title, description, status
        ) VALUES ('pj_alpha_1', ?, ?, 'youtube', '@devon_shorts', 'Alpha Title', 'Alpha Desc', 'published')`
      )
      .run(rendered.clips[0]!.id, wsA.id);

    // Duplicate Client Alpha -> Client Beta
    const dupRes = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsA.id)}/duplicate`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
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

    // Zero social connections, sources, projects, moments, clips, or publish jobs copied
    expect(dupBody.socialConnections).toEqual([]);
    expect(dupBody.counts).toEqual({
      sources: 0,
      projects: 0,
      clips: 0,
      publishJobs: 0
    });

    const dbConnB = instance.services.db
      .prepare(`SELECT COUNT(*) AS cnt FROM social_connections WHERE workspace_id = ?`)
      .get(wsB.id) as { cnt: number };
    const dbSrcB = instance.services.db
      .prepare(`SELECT COUNT(*) AS cnt FROM sources WHERE workspace_id = ?`)
      .get(wsB.id) as { cnt: number };
    const dbProjB = instance.services.db
      .prepare(`SELECT COUNT(*) AS cnt FROM projects WHERE workspace_id = ?`)
      .get(wsB.id) as { cnt: number };
    const dbClipsB = instance.services.db
      .prepare(`SELECT COUNT(*) AS cnt FROM clips WHERE workspace_id = ?`)
      .get(wsB.id) as { cnt: number };
    const dbPubB = instance.services.db
      .prepare(`SELECT COUNT(*) AS cnt FROM publish_jobs WHERE workspace_id = ?`)
      .get(wsB.id) as { cnt: number };
    expect([dbConnB.cnt, dbSrcB.cnt, dbProjB.cnt, dbClipsB.cnt, dbPubB.cnt]).toEqual([
      0, 0, 0, 0, 0
    ]);

    // Mutating Client Beta does NOT mutate Client Alpha
    await instance.app.request(`/api/workspaces/${encodeURIComponent(wsB.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ captionStyle: "clean_minimal", accentColor: "#ffffff" })
    });
    const alphaCheckRes = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsA.id)}`,
      { headers: { cookie } }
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
    expect(alphaCheck.counts.clips).toBeGreaterThan(0);
    expect(alphaCheck.counts.publishJobs).toBe(1);

    // Duplication emitted workspace_created with duplicatedFromWorkspaceId
    const dupEvent = instance.services.db
      .prepare(
        `SELECT properties_json FROM analytics_events
         WHERE user_id = ? AND workspace_id = ? AND event_name = 'workspace_created'`
      )
      .get(userId, wsB.id) as { properties_json: string } | undefined;
    expect(dupEvent).toBeDefined();
    expect(JSON.parse(dupEvent!.properties_json)).toMatchObject({
      isDefault: false,
      duplicatedFromWorkspaceId: wsA.id
    });

    // Cross-user isolation: a second user cannot read or duplicate User 1's workspace
    const { cookie: otherCookie } = await registerAndVerify(
      instance,
      email,
      "other.user@example.com"
    );
    const crossRead = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsA.id)}`,
      { headers: { cookie: otherCookie } }
    );
    expect(crossRead.status).toBe(404);
    const crossDup = await instance.app.request(
      `/api/workspaces/${encodeURIComponent(wsA.id)}/duplicate`,
      { method: "POST", headers: { cookie: otherCookie } }
    );
    expect(crossDup.status).toBe(404);
  });

  it("enforces Pro (1 seat) and Agency (3 included seats + paid add-on seats) team seat limits", async () => {
    const { cookie } = await registerAndVerify(
      instance,
      email,
      "seats.agency@example.com"
    );

    // Upgrade to Pro (1 seat included -> owner occupies 1/1)
    await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });

    const proSeatFail = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ email: "editor1@example.com", name: "Editor One" })
    });
    expect(proSeatFail.status).toBe(403);
    const proErr = (await proSeatFail.json()) as { error: { code: string } };
    expect(proErr.error.code).toBe("SEAT_LIMIT_REACHED");

    // Upgrade to Agency (3 included seats: owner + 2 team members)
    await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ plan: "agency", interval: "monthly" })
    });

    const seat2 = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ email: "editor1@example.com", name: "Editor One" })
    });
    expect(seat2.status).toBe(201);

    const seat3 = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ email: "editor2@example.com", name: "Editor Two" })
    });
    expect(seat3.status).toBe(201);
    const seat3Body = (await seat3.json()) as {
      summary: { usedSeats: number; totalSeats: number; includedSeats: number; extraSeats: number };
    };
    expect(seat3Body.summary).toMatchObject({
      includedSeats: 3,
      extraSeats: 0,
      totalSeats: 3,
      usedSeats: 3
    });

    // 4th seat blocked until extra seat add-on is purchased
    const seat4Fail = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ email: "editor3@example.com", name: "Editor Three" })
    });
    expect(seat4Fail.status).toBe(403);

    // Purchase 2 extra seats -> totalSeats becomes 5
    const addonRes = await instance.app.request("/api/billing/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ addSeats: 2 })
    });
    expect(addonRes.status).toBe(200);

    const seat4Ok = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ email: "editor3@example.com", name: "Editor Three" })
    });
    expect(seat4Ok.status).toBe(201);

    const seat5Ok = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ email: "editor4@example.com", name: "Editor Four" })
    });
    expect(seat5Ok.status).toBe(201);
    const seat5Body = (await seat5Ok.json()) as {
      seat: { id: string };
      summary: { usedSeats: number; totalSeats: number; extraSeats: number };
    };
    expect(seat5Body.summary).toMatchObject({
      extraSeats: 2,
      totalSeats: 5,
      usedSeats: 5
    });

    // 6th seat blocked
    const seat6Fail = await instance.app.request("/api/workspaces/seats", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ email: "editor5@example.com" })
    });
    expect(seat6Fail.status).toBe(403);

    // Removing a team member frees a seat
    const delSeatRes = await instance.app.request(
      `/api/workspaces/seats/${encodeURIComponent(seat5Body.seat.id)}`,
      { method: "DELETE", headers: { cookie } }
    );
    expect(delSeatRes.status).toBe(200);
    const afterDel = (await delSeatRes.json()) as {
      summary: { usedSeats: number; totalSeats: number };
    };
    expect(afterDel.summary.usedSeats).toBe(4);
    expect(afterDel.summary.totalSeats).toBe(5);
  });
});
