import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NodeMediaAnalysisAdapter } from "../../src/server/adapters/node-media-analysis.js";
import { MutableClock, StubEmailAdapter } from "../../src/server/adapters/stubs.js";
import { NodeYouTubeAudioAdapter } from "../../src/server/adapters/node-source-media.js";
import type { TranscriptionScoringPort, YouTubeAudioTranscriptionPort } from "../../src/server/adapters/ports.js";
import {
  bootstrapPgOwner,
  createPgAppHarness,
  type BootstrappedOwner,
  type PgAppHarness
} from "../helpers/pg-app.js";

async function createProOwner(
  harness: PgAppHarness,
  email: string
): Promise<BootstrappedOwner> {
  const owner = await bootstrapPgOwner(harness, email);
  // Moment Review & 20-clip ceiling contract tests exercise paid Pro tier capacity
  await harness.ctx.sql`UPDATE accounts SET plan = 'pro' WHERE id = ${owner.userId}`;
  return owner;
}

async function ingestVideo(
  harness: PgAppHarness,
  headers: { authorization: string },
  url: string
): Promise<{ projectId: string; sourceId: string }> {
  const res = await harness.instance.app.request("/api/sources/youtube", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ url })
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as {
    project: { id: string };
    source: { id: string };
  };
  return { projectId: body.project.id, sourceId: body.source.id };
}

describe("Moment analysis, launch clip types, 20-clip ceiling, and Moment Review", () => {
  let harness: PgAppHarness;

  beforeEach(async () => {
    harness = await createPgAppHarness({
      initialIso: "2026-06-01T10:00:00.000Z",
      enableDevOutbox: true
    });
  });

  afterEach(async () => {
    harness.instance.close();
    await harness.ctx.cleanup();
  });

  it("supports the 4 launch clip types, rejects deferred modes, and visibly shifts scoring weights and ranking", async () => {
    const owner = await createProOwner(harness, "cliptypes@example.com");
    const { projectId } = await ingestVideo(
      harness,
      owner.headers,
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );

    // Deferred modes (trailer, product_ads, testimonial) must be rejected
    for (const deferred of ["trailer", "product_ads", "testimonial", "speakers_insights"]) {
      const badRes = await harness.instance.app.request(`/api/projects/${projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ clipType: deferred })
      });
      expect(badRes.status).toBe(400);
    }

    const analyzeForType = async (clipType: string) => {
      const res = await harness.instance.app.request(`/api/projects/${projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ clipType, qualityMode: "balanced" })
      });
      expect(res.status).toBe(201);
      return (await res.json()) as {
        project: { id: string; status: string };
        job: { id: string; status: string; progressPct: number };
        qualityFraming: {
          headline: string;
          maxClipsCeiling: number;
          scoringNote: string;
          clipType: string;
          qualityMode: string;
          zeroResultExplanation: string | null;
        };
        moments: Array<{
          id: string;
          rankOrder: number;
          startSec: number;
          endSec: number;
          predictedLengthSec: number;
          summary: string;
          oneLineReason: string;
          weakTraitWarning: string | null;
          overallScore: number;
          strengthLabel: "strong" | "medium" | "weak";
          subScores: {
            hook: number;
            retention: number;
            emotion: number;
            clarity: number;
            trendRelevance: number;
          };
          autoFixed: boolean;
          fixConfidence: "high" | "low" | "none";
          suggestedStartSec: number | null;
          suggestedEndSec: number | null;
          fixNote: string | null;
          isWeakerCandidate: boolean;
          selected: boolean;
          transcriptExcerpt: string;
        }>;
      };
    };

    const viral = await analyzeForType("viral_clips");
    const jokes = await analyzeForType("jokes_funny_moments");
    const topics = await analyzeForType("topic_clips");
    const phrases = await analyzeForType("memorable_phrases");

    expect(viral.project.status).toBe("needs_review");
    expect(viral.job.status).toBe("completed");
    expect(viral.job.progressPct).toBe(100);
    expect(viral.qualityFraming.headline).toBe("Up to 20 quality clips");
    expect(viral.qualityFraming.maxClipsCeiling).toBe(20);
    expect(viral.qualityFraming.scoringNote).toBe(
      "Prioritized using hook, retention, emotion, clarity, and trend signals"
    );
    expect(JSON.stringify(viral)).not.toMatch(/predicts virality|why this goes viral/i);

    // Every candidate exposes overall score + 5 sub-scores + strength label + one-line reason
    for (const m of viral.moments) {
      expect(m.overallScore).toBeGreaterThan(0);
      expect(m.subScores.hook).toBeGreaterThanOrEqual(0);
      expect(m.subScores.retention).toBeGreaterThanOrEqual(0);
      expect(m.subScores.emotion).toBeGreaterThanOrEqual(0);
      expect(m.subScores.clarity).toBeGreaterThanOrEqual(0);
      expect(m.subScores.trendRelevance).toBeGreaterThanOrEqual(0);
      expect(["strong", "medium", "weak"]).toContain(m.strengthLabel);
      expect(m.oneLineReason.length).toBeGreaterThan(5);
      expect(m.summary.length).toBeGreaterThan(3);
      expect(m.transcriptExcerpt.length).toBeGreaterThan(5);
      expect(m.predictedLengthSec).toBe(Math.round(m.endSec - m.startSec));
    }

    // Selecting different clip types visibly changes #1 ranked moment and overall scores
    const topSummaries = new Set([
      viral.moments[0]!.summary,
      jokes.moments[0]!.summary,
      topics.moments[0]!.summary,
      phrases.moments[0]!.summary
    ]);
    expect(topSummaries.size).toBe(4);

    // Jokes weights emotion/punchline heavily; Topic clips weights clarity heavily
    const jokeTop = jokes.moments[0]!;
    expect(jokeTop.subScores.emotion).toBeGreaterThan(jokeTop.subScores.clarity);
    const topicTop = topics.moments[0]!;
    expect(topicTop.subScores.clarity).toBeGreaterThan(topicTop.subScores.emotion);

    // Same moment receives a higher overallScore under its matching clipType
    const jokeMomentUnderTopics = topics.moments.find((m) => m.summary === jokeTop.summary);
    expect(jokeMomentUnderTopics).toBeDefined();
    expect(jokeTop.overallScore).toBeGreaterThan(jokeMomentUnderTopics!.overallScore);
  });

  it("enforces the 20-clip quality ceiling, never pads below threshold, and hides numeric cutoffs behind stricter/balanced/more_volume", async () => {
    const owner = await createProOwner(harness, "ceiling.quality@example.com");

    // Pro account has 300 processing minutes/month to analyze a 45-minute source + additional runs
    await harness.instance.services.ledger.applyPlanChange({
      userId: owner.userId,
      plan: "pro",
      interval: "monthly"
    });

    // 1. Long / many-candidates video (>20 strong candidates) is hard-capped at 20
    const many = await ingestVideo(
      harness,
      owner.headers,
      "https://www.youtube.com/watch?v=long_vid_001"
    );
    const manyRes = await harness.instance.app.request(`/api/projects/${many.projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    expect(manyRes.status).toBe(201);
    const manyBody = (await manyRes.json()) as {
      moments: Array<{ rankOrder: number; overallScore: number }>;
      qualityFraming: { headline: string; maxClipsCeiling: number };
    };
    expect(manyBody.moments).toHaveLength(20);
    expect(manyBody.qualityFraming.headline).toBe("Up to 20 quality clips");
    expect(manyBody.qualityFraming.maxClipsCeiling).toBe(20);
    // Ranked descending by score
    for (let i = 1; i < manyBody.moments.length; i++) {
      expect(manyBody.moments[i - 1]!.overallScore).toBeGreaterThanOrEqual(
        manyBody.moments[i]!.overallScore
      );
      expect(manyBody.moments[i]!.rankOrder).toBe(i + 1);
    }

    // 2. Sparse video returns only qualifying moments without padding
    const sparse = await ingestVideo(
      harness,
      owner.headers,
      "https://www.youtube.com/watch?v=sparse_quality"
    );
    const sparseRes = await harness.instance.app.request(
      `/api/projects/${sparse.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
      }
    );
    expect(sparseRes.status).toBe(201);
    const sparseBody = (await sparseRes.json()) as { moments: unknown[] };
    expect(sparseBody.moments).toHaveLength(2);

    // 3. Stricter vs Balanced vs More volume shifts count without exposing numeric cutoff
    const standard = await ingestVideo(
      harness,
      owner.headers,
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );
    const runMode = async (qualityMode: "stricter" | "balanced" | "more_volume") => {
      const r = await harness.instance.app.request(`/api/projects/${standard.projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ clipType: "viral_clips", qualityMode })
      });
      expect(r.status).toBe(201);
      const json = (await r.json()) as {
        moments: Array<{ overallScore: number; weakTraitWarning: string | null }>;
        qualityFraming: Record<string, unknown>;
      };
      expect(JSON.stringify(json.qualityFraming)).not.toMatch(/cutoff|threshold|78|68|58/i);
      return json;
    };

    const stricter = await runMode("stricter");
    const balanced = await runMode("balanced");
    const moreVolume = await runMode("more_volume");

    expect(stricter.moments.length).toBeLessThan(balanced.moments.length);
    expect(balanced.moments.length).toBeLessThan(moreVolume.moments.length);
    expect(
      moreVolume.moments.some((m) => m.weakTraitWarning === "Strong hook, weak context")
    ).toBe(true);
  });

  it("handles zero-result runs with an explanation and unselected weaker candidates", async () => {
    const owner = await createProOwner(harness, "zero.result@example.com");
    const { projectId } = await ingestVideo(
      harness,
      owner.headers,
      "https://www.youtube.com/watch?v=zero_quality"
    );

    const analyzeRes = await harness.instance.app.request(`/api/projects/${projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    expect(analyzeRes.status).toBe(201);

    const getRes = await harness.instance.app.request(`/api/projects/${projectId}/moments`, {
      headers: owner.headers
    });
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as {
      moments: unknown[];
      weakerMoments: Array<{
        id: string;
        isWeakerCandidate: boolean;
        selected: boolean;
        strengthLabel: string;
        weakTraitWarning: string | null;
      }>;
      qualityFraming: { zeroResultExplanation: string | null };
    };

    expect(body.moments).toHaveLength(0);
    expect(body.qualityFraming.zeroResultExplanation).toMatch(/Balanced quality bar/i);
    expect(body.qualityFraming.zeroResultExplanation).not.toMatch(/68|78|58/);
    expect(body.weakerMoments.length).toBeGreaterThan(0);
    for (const weaker of body.weakerMoments) {
      expect(weaker.isWeakerCandidate).toBe(true);
      expect(weaker.selected).toBe(false);
      expect(weaker.strengthLabel).toBe("weak");
    }
    expect(
      body.weakerMoments.some((m) => m.weakTraitWarning === "Strong hook, weak context")
    ).toBe(true);
  });

  it("distinguishes high-confidence auto-fixes from low-confidence suggested trims, supports boundary edits, and bulk select/reject/generate-top-N", async () => {
    const owner = await createProOwner(harness, "review.actions@example.com");
    const { projectId } = await ingestVideo(
      harness,
      owner.headers,
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );

    const analyzeRes = await harness.instance.app.request(`/api/projects/${projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    expect(analyzeRes.status).toBe(201);
    const analyzed = (await analyzeRes.json()) as {
      moments: Array<{
        id: string;
        rankOrder: number;
        startSec: number;
        endSec: number;
        autoFixed: boolean;
        fixConfidence: "high" | "low" | "none";
        suggestedStartSec: number | null;
        suggestedEndSec: number | null;
        fixNote: string | null;
        selected: boolean;
      }>;
    };

    const autoFixedMoment = analyzed.moments.find((m) => m.fixConfidence === "high");
    const suggestedMoment = analyzed.moments.find((m) => m.fixConfidence === "low");
    expect(autoFixedMoment).toBeDefined();
    expect(autoFixedMoment!.autoFixed).toBe(true);
    expect(autoFixedMoment!.suggestedStartSec).toBeNull();
    expect(autoFixedMoment!.fixNote).toMatch(/Auto-trimmed/i);

    expect(suggestedMoment).toBeDefined();
    expect(suggestedMoment!.autoFixed).toBe(false);
    expect(suggestedMoment!.suggestedStartSec).not.toBeNull();
    expect(suggestedMoment!.suggestedEndSec).not.toBeNull();
    expect(suggestedMoment!.suggestedEndSec!).toBeGreaterThan(suggestedMoment!.endSec);

    // Accept low-confidence suggested trim
    const acceptRes = await harness.instance.app.request(
      `/api/projects/${projectId}/moments/${suggestedMoment!.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ applySuggestedFix: true })
      }
    );
    expect(acceptRes.status).toBe(200);
    const accepted = (await acceptRes.json()) as {
      moment: {
        startSec: number;
        endSec: number;
        autoFixed: boolean;
        suggestedStartSec: number | null;
        suggestedEndSec: number | null;
      };
    };
    expect(accepted.moment.startSec).toBe(suggestedMoment!.suggestedStartSec);
    expect(accepted.moment.endSec).toBe(suggestedMoment!.suggestedEndSec);
    expect(accepted.moment.autoFixed).toBe(true);
    expect(accepted.moment.suggestedStartSec).toBeNull();

    // Edit in/out boundaries directly + reject invalid out-of-range edits
    const badBoundaryRes = await harness.instance.app.request(
      `/api/projects/${projectId}/moments/${autoFixedMoment!.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ startSec: 100, endSec: 90 })
      }
    );
    expect(badBoundaryRes.status).toBe(400);

    const exceedBoundaryRes = await harness.instance.app.request(
      `/api/projects/${projectId}/moments/${autoFixedMoment!.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ startSec: 10, endSec: 999 })
      }
    );
    expect(exceedBoundaryRes.status).toBe(400);

    const editRes = await harness.instance.app.request(
      `/api/projects/${projectId}/moments/${autoFixedMoment!.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ startSec: 4, endSec: 42 })
      }
    );
    expect(editRes.status).toBe(200);
    const edited = (await editRes.json()) as {
      moment: { startSec: number; endSec: number; predictedLengthSec: number };
    };
    expect(edited.moment.startSec).toBe(4);
    expect(edited.moment.endSec).toBe(42);
    expect(edited.moment.predictedLengthSec).toBe(38);

    // Bulk reject first two moments, then bulk select #1, then generate_top_n = 2
    const firstTwoIds = analyzed.moments.slice(0, 2).map((m) => m.id);
    const rejectRes = await harness.instance.app.request(`/api/projects/${projectId}/moments/bulk`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ action: "reject", momentIds: firstTwoIds })
    });
    expect(rejectRes.status).toBe(200);
    const afterReject = (await rejectRes.json()) as {
      moments: Array<{ id: string; selected: boolean }>;
    };
    expect(afterReject.moments[0]!.selected).toBe(false);
    expect(afterReject.moments[1]!.selected).toBe(false);

    const topNRes = await harness.instance.app.request(`/api/projects/${projectId}/moments/bulk`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ action: "generate_top_n", topN: 2 })
    });
    expect(topNRes.status).toBe(200);
    const afterTopN = (await topNRes.json()) as {
      selectedCount: number;
      moments: Array<{ rankOrder: number; selected: boolean }>;
    };
    expect(afterTopN.selectedCount).toBe(2);
    expect(afterTopN.moments.filter((m) => m.selected).map((m) => m.rankOrder)).toEqual([
      1, 2
    ]);
  });

  it("enforces the 20-clip ceiling and quality filter via AnalysisService even with a custom TranscriptionScoringPort returning >20 candidates", async () => {
    const customPort: TranscriptionScoringPort = {
      async analyze(input) {
        return {
          cues: [
            {
              startSec: input.timeframeStartSec,
              endSec: input.timeframeEndSec,
              text: "Custom stub transcript cue."
            }
          ],
          candidates: Array.from({ length: 25 }, (_, i) => ({
            startSec: i * 10,
            endSec: i * 10 + 25,
            suggestedStartSec: null,
            suggestedEndSec: null,
            autoFixed: false,
            fixConfidence: "none" as const,
            fixNote: null,
            summary: `Custom candidate ${i + 1}`,
            oneLineReason: "Strong standalone moment.",
            weakTraitWarning: null,
            overallScore: 70 + (i % 25),
            strengthLabel: "strong" as const,
            hookScore: 85,
            retentionScore: 82,
            emotionScore: 78,
            clarityScore: 80,
            trendScore: 75,
            isWeakerCandidate: false,
            transcriptExcerpt: "Custom stub transcript cue."
          }))
        };
      }
    };

    const customClock = new MutableClock("2026-06-02T10:00:00.000Z");
    const customEmail = new StubEmailAdapter(customClock);
    const customHarness = await createPgAppHarness({
      clock: customClock,
      email: customEmail,
      transcriptionScoring: customPort
    });

    try {
      const owner = await createProOwner(customHarness, "custom.port@example.com");
      const { projectId } = await ingestVideo(
        customHarness,
        owner.headers,
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
      );

      const res = await customHarness.instance.app.request(`/api/projects/${projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ qualityMode: "balanced" })
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        moments: Array<{ overallScore: number }>;
      };
      expect(body.moments).toHaveLength(20);
      expect(body.moments[0]!.overallScore).toBe(94);
    } finally {
      customHarness.instance.close();
      await customHarness.ctx.cleanup();
    }
  });
});

describe("staged YouTube transcript coverage", () => {
  const videoId = "dQw4w9WgXcQ";
  const cues = [
    { startSec: 5, endSec: 13, text: "The problem was we couldn't fit a full video on disk." },
    { startSec: 13, endSec: 26, text: "Instead, we fetched only the selected segment, which cut transfer by 90%." }
  ];

  async function setup(audio?: YouTubeAudioTranscriptionPort, plan: "trial" | "pro" = "pro") {
    const resolveSource = vi.fn(async () => { throw new Error("Unexpected local media lookup"); });
    const transcribe = vi.fn(async () => { throw new Error("Unexpected transcription"); });
    const permission = vi.fn(async () => true);
    const captions = vi.fn(async (_input: { videoId: string; language: string; signal?: AbortSignal }): Promise<{
      language: string; intervals: Array<{ startSec: number; endSec: number; cues: typeof cues }>
    } | null> => null);
    const h = await createPgAppHarness({
      youtubeGenerationAvailable: false,
      transcriptionScoring: new NodeMediaAnalysisAdapter({ resolveSource, speechToText: { transcribe } }),
      stagedYouTube: {
        metadata: { inspectUrl: async () => ({ ok: true, videoId, title: "Caption fixture",
          thumbnailUrl: "https://example.com/example.jpg", durationSec: 60 }) },
        permission: { isVideoPermitted: permission },
        captions: { getCaptions: captions }, audio
      }
    });
    const owner = await (plan === "pro" ? createProOwner : bootstrapPgOwner)(h, "staged-captions@example.com");
    const { projectId, sourceId } = await ingestVideo(h, owner.headers, `https://www.youtube.com/watch?v=${videoId}`);
    const analyze = (headers = owner.headers, async = false) => h.instance.app.request(`/api/projects/${projectId}/analyze`, {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ async })
    });
    const seed = (language: string, start: number, end: number, content = cues) => h.ctx.sql`
      INSERT INTO cached_transcripts (source_id, language, covered_start_sec, covered_end_sec, cues)
      VALUES (${sourceId}, ${language}, ${start}, ${end}, ${h.ctx.sql.json(content)})`;
    const cleanup = async () => { h.instance.close(); await h.ctx.cleanup(); };
    return { h, owner, projectId, sourceId, analyze, seed, captions, permission, resolveSource, transcribe, cleanup };
  }

  it("persists explicit caption coverage, reuses it with identical results and no additional charge", async () => {
    const f = await setup();
    try {
      await f.h.ctx.sql`UPDATE workspaces SET auto_generate_enabled = true WHERE id = ${f.owner.workspaceId}`;
      f.captions.mockResolvedValueOnce({ language: "en", intervals: [{ startSec: 0, endSec: 60, cues }] });
      expect((await f.analyze()).status).toBe(201);
      const moments = () => f.h.ctx.sql`
        SELECT start_sec, end_sec FROM candidate_moments WHERE project_id = ${f.projectId} ORDER BY start_sec, end_sec`;
      const first = await moments();
      expect(first).toContainEqual({ start_sec: 5, end_sec: 26 });
      expect((await f.analyze(f.owner.headers, true)).status).toBe(202);
      await f.h.instance.waitForBackgroundTasks();
      expect([...new Set((await moments()).map(row => JSON.stringify(row)))])
        .toEqual([...new Set(first.map(row => JSON.stringify(row)))]);
      expect(f.captions).toHaveBeenCalledTimes(1);
      expect(f.resolveSource).not.toHaveBeenCalled();
      expect(f.transcribe).not.toHaveBeenCalled();
      expect(await f.h.ctx.sql`SELECT DISTINCT covered_start_sec, covered_end_sec FROM cached_transcripts`)
        .toEqual([{ covered_start_sec: 0, covered_end_sec: 60 }]);
      expect(await f.h.ctx.sql`SELECT billed_minutes, settled_minutes, status FROM analysis_jobs ORDER BY billed_minutes DESC`)
        .toEqual([{ billed_minutes: 1, settled_minutes: 1, status: "completed" },
          { billed_minutes: 0, settled_minutes: 0, status: "completed" }]);
      expect(await f.h.ctx.sql`SELECT id FROM clips`).toHaveLength(0);
      f.permission.mockResolvedValueOnce(false);
      const revoked = await f.h.instance.app.request(`/api/projects/${f.projectId}/moments`, { headers: f.owner.headers });
      expect(revoked.status).toBe(403);
    } finally { await f.cleanup(); }
  });

  it("preserves covered silence and rejects unauthorized access before using that cache", async () => {
    const f = await setup();
    try {
      const stranger = await bootstrapPgOwner(f.h, "staged-stranger@example.com");
      await f.seed("en", 0, 60, []);
      expect((await f.analyze(stranger.headers)).status).toBe(404);
      const [otherWorkspace] = await f.h.ctx.sql`INSERT INTO workspaces (account_id, name)
        VALUES (${f.owner.userId}, 'Other workspace') RETURNING id`;
      await f.h.ctx.sql`UPDATE projects SET workspace_id = ${otherWorkspace!.id} WHERE id = ${f.projectId}`;
      expect((await f.analyze()).status).toBe(403);
      await f.h.ctx.sql`UPDATE projects SET workspace_id = ${f.owner.workspaceId} WHERE id = ${f.projectId}`;
      f.permission.mockResolvedValueOnce(false);
      expect((await f.analyze()).status).toBe(403);
      expect((await f.analyze()).status).toBe(201);
      expect(f.captions).not.toHaveBeenCalled();
      expect(f.resolveSource).not.toHaveBeenCalled();
      expect(f.transcribe).not.toHaveBeenCalled();
      expect(await f.h.ctx.sql`SELECT billed_minutes FROM analysis_jobs`).toEqual([{ billed_minutes: 0 }]);
    } finally { await f.cleanup(); }
  });

  it("never treats missing middle coverage or another language as complete; refunds repeated failures", async () => {
    const f = await setup();
    try {
      await f.seed("en", 0, 27);
      await f.seed("en", 45, 60, []);
      await f.seed("es", 0, 60, []);
      for (let i = 0; i < 2; i++) {
        f.captions.mockResolvedValueOnce({ language: "es", intervals: [{ startSec: 0, endSec: 60, cues: [] }] });
        const response = await f.analyze();
        expect(response.status).toBe(500);
        expect(await response.json()).toMatchObject({ error: { details: {
          missingIntervals: [{ startSec: 27, endSec: 45 }], fallbackAction: "manual_upload"
        } } });
      }
      expect(f.captions.mock.calls.map(([request]) => request.language)).toEqual(["en", "en"]);
      expect(f.resolveSource).not.toHaveBeenCalled();
      expect(f.transcribe).not.toHaveBeenCalled();
      expect(await f.h.ctx.sql`SELECT id FROM cached_transcripts`).toHaveLength(3);
      expect(await f.h.ctx.sql`SELECT entry_type, count(*)::int AS count FROM minute_ledger
        WHERE entry_type IN ('reserve', 'settle', 'refund') GROUP BY entry_type ORDER BY entry_type`)
        .toEqual([{ entry_type: "refund", count: 2 }, { entry_type: "reserve", count: 2 }]);
    } finally { await f.cleanup(); }
  });
  it("fetches captions for a changed language despite full coverage in the previous language", async () => {
    const f = await setup();
    try {
      await f.seed("en", 0, 60, []);
      const endpoint = `/api/projects/${f.projectId}`;
      const details = await (await f.h.instance.app.request(endpoint, { headers: f.owner.headers })).json() as {
        config: Record<string, unknown>
      };
      const patch = await f.h.instance.app.request(endpoint + "/config", {
        method: "PUT", headers: { ...f.owner.headers, "content-type": "application/json" },
        body: JSON.stringify({ ...details.config, language: "es" })
      });
      expect(patch.status).toBe(200);
      f.captions.mockResolvedValueOnce({ language: "es", intervals: [{ startSec: 0, endSec: 60, cues: [] }] });
      expect((await f.analyze(f.owner.headers, true)).status).toBe(202);
      await f.h.instance.waitForBackgroundTasks();
      expect(f.captions).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ videoId, language: "es" }));
      expect(await f.h.ctx.sql`SELECT language, cues FROM cached_transcripts ORDER BY language`)
        .toEqual([{ language: "en", cues: [] }, { language: "es", cues: [] }]);
      expect(await f.h.ctx.sql`SELECT billed_minutes, settled_minutes, status FROM analysis_jobs`)
        .toEqual([{ billed_minutes: 1, settled_minutes: 1, status: "completed" }]);
      expect(f.resolveSource).not.toHaveBeenCalled();
      expect(f.transcribe).not.toHaveBeenCalled();
    } finally { await f.cleanup(); }
  });

  it.runIf(process.env.VIRALITY_REAL_MEDIA_TESTS === "1")("coalesces simultaneous requests, transcribes only the middle audio gap, then bills a cached repeat zero", async () => {
    const root = await mkdtemp(join(tmpdir(), "virality-audio-queue-"));
    const fixturePath = join(root, "part.m4a");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=d=10", "-c:a", "aac", "-b:a", "64k", fixturePath]);
    const bytes = await readFile(fixturePath);
    const listAudio = vi.fn(async () => [
      { id: "combined", kind: "video", container: "m4a", bitrateKbps: 64, seekable: true },
      { id: "speech", kind: "audio", container: "m4a", bitrateKbps: 64, seekable: true }
    ]);
    const openAudio = vi.fn(async () => ({
      body: new Blob([new Uint8Array(bytes)]).stream(), startSec: 20, endSec: 30
    }));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const transcribeExcerpt = vi.fn(async ({ sourceStartSec }: { sourceStartSec: number }) => {
      await gate;
      return [{ startSec: sourceStartSec + 5, endSec: sourceStartSec + 7, text: "From the missing audio only." }];
    });
    const f = await setup(new NodeYouTubeAudioAdapter({ listAudio, openAudio }, { transcribeExcerpt }, { tempRoot: root }));
    try {
      await f.seed("en", 0, 20, []);
      f.captions.mockResolvedValue({ language: "en", intervals: [{ startSec: 30, endSec: 60, cues: [] }] });
      const submitted = await Promise.all([f.analyze(f.owner.headers, true), f.analyze(f.owner.headers, true)]);
      expect(submitted.map(response => response.status)).toEqual([202, 202]);
      const [first, duplicate] = await Promise.all(submitted.map(async (response) =>
        (await response.json() as { job: { id: string } }).job.id));
      expect(first).toBe(duplicate);
      await vi.waitFor(() => expect(transcribeExcerpt).toHaveBeenCalledTimes(1));
      expect(await f.h.ctx.sql`SELECT id FROM analysis_jobs`).toEqual([{ id: first }]);
      release();
      await f.h.instance.waitForBackgroundTasks();

      expect((await f.analyze()).status).toBe(201);
      expect(listAudio).toHaveBeenCalledTimes(1);
      expect(openAudio).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ representationId: "speech", startSec: 20, endSec: 30 }));
      expect(transcribeExcerpt).toHaveBeenCalledTimes(1);
      expect(f.captions).toHaveBeenCalledTimes(1);
      expect(f.resolveSource).not.toHaveBeenCalled();
      expect(f.transcribe).not.toHaveBeenCalled();
      expect(await readdir(root)).toEqual(["part.m4a"]);
      expect(await f.h.ctx.sql`SELECT covered_start_sec, covered_end_sec, cues FROM cached_transcripts ORDER BY covered_start_sec`)
        .toEqual([
          { covered_start_sec: 0, covered_end_sec: 20, cues: [] },
          { covered_start_sec: 20, covered_end_sec: 30, cues: [{ startSec: 25, endSec: 27, text: "From the missing audio only." }] },
          { covered_start_sec: 30, covered_end_sec: 60, cues: [] }
        ]);
      expect(await f.h.ctx.sql`SELECT billed_minutes, settled_minutes, status FROM analysis_jobs ORDER BY seq`)
        .toEqual([{ billed_minutes: 1, settled_minutes: 1, status: "completed" },
          { billed_minutes: 0, settled_minutes: 0, status: "completed" }]);
    } finally {
      release();
      await f.h.instance.waitForBackgroundTasks();
      await f.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("offers manual upload and refunds if only a combined representation exists", async () => {
    const openAudio = vi.fn(async () => { throw new Error("Must not download the combined representation"); });
    const audio = new NodeYouTubeAudioAdapter({
      listAudio: async () => [{ id: "combined", kind: "video", container: "m4a", bitrateKbps: 64, seekable: true }],
      openAudio
    }, { transcribeExcerpt: async () => [] });
    const f = await setup(audio);
    try {
      const response = await f.analyze();
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ error: { details: { fallbackAction: "manual_upload", refundedMinutes: 1 } } });
      expect(openAudio).not.toHaveBeenCalled();
      expect(await f.h.ctx.sql`SELECT id FROM cached_transcripts`).toHaveLength(0);
      expect(await f.h.ctx.sql`SELECT entry_type FROM minute_ledger WHERE entry_type IN ('reserve', 'settle', 'refund') ORDER BY seq`)
        .toEqual([{ entry_type: "reserve" }, { entry_type: "refund" }]);
    } finally { await f.cleanup(); }
  });

  it("lets a trial caller rejoin its active request without allowing a second trial run", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const transcribe = vi.fn<YouTubeAudioTranscriptionPort["transcribe"]>(async ({ windows }) => {
      await gate;
      return windows.map(window => ({ ...window, cues: [] }));
    });
    const f = await setup({ transcribe }, "trial");
    try {
      const first = await f.analyze(f.owner.headers, true);
      expect(first.status).toBe(202);
      await vi.waitFor(() => expect(transcribe).toHaveBeenCalledOnce());
      const duplicate = await f.analyze(f.owner.headers, true);
      expect(duplicate.status).toBe(202);
      const firstResult = await first.json() as { job: { id: string } };
      expect(await duplicate.json()).toMatchObject({ job: { id: firstResult.job.id } });
      release();
      await f.h.instance.waitForBackgroundTasks();
      const repeat = await f.analyze(f.owner.headers, true);
      expect(repeat.status).toBe(403);
      expect(await repeat.json()).toMatchObject({ error: { code: "TRIAL_ATTEMPT_USED" } });
      expect(await f.h.ctx.sql`SELECT status, billed_minutes FROM analysis_jobs`)
        .toEqual([{ status: "completed", billed_minutes: 1 }]);
      expect(transcribe).toHaveBeenCalledOnce();
    } finally {
      release();
      await f.h.instance.waitForBackgroundTasks();
      await f.cleanup();
    }
  });

  it("invokes onAnalysisCompleted for async staged YouTube jobs and skips it for sync discovery jobs", async () => {
    const f = await setup();
    try {
      const completed = vi.fn();
      f.h.instance.services.queue.setOnAnalysisCompleted(completed);
      f.captions.mockResolvedValue({ language: "en", intervals: [{ startSec: 0, endSec: 60, cues }] });

      expect((await f.analyze()).status).toBe(201);
      expect(completed).not.toHaveBeenCalled();

      expect((await f.analyze(f.owner.headers, true)).status).toBe(202);
      await f.h.instance.waitForBackgroundTasks();
      expect(completed).toHaveBeenCalledOnce();
      expect(completed).toHaveBeenCalledWith(expect.objectContaining({
        projectId: f.projectId,
        userId: f.owner.userId
      }));
    } finally { await f.cleanup(); }
  });

  it("preserves onAnalysisCompleted when a sync call coalesces onto an active async staged YouTube job", async () => {
    let release!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const f = await setup({
      transcribe: async ({ windows }) => {
        markStarted();
        await gate;
        return windows.map(window => ({ ...window, cues }));
      }
    });
    try {
      const completed = vi.fn();
      f.h.instance.services.queue.setOnAnalysisCompleted(completed);
      const enqueueSpy = vi.spyOn(f.h.instance.services.queue, "enqueueJob");
      const asyncRes = await f.analyze(f.owner.headers, true);
      expect(asyncRes.status).toBe(202);
      const { job: asyncJob } = await asyncRes.json() as { job: { id: string } };
      await started;

      const syncPromise = f.analyze();
      await vi.waitFor(() => expect(enqueueSpy).toHaveBeenCalledTimes(2));
      const coalesced = await enqueueSpy.mock.results[1]!.value as { job: { id: string } };
      expect(coalesced.job.id).toBe(asyncJob.id);

      release();
      const syncRes = await syncPromise;
      expect(syncRes.status).toBe(201);
      await f.h.instance.waitForBackgroundTasks();
      expect(completed).toHaveBeenCalledOnce();
      expect(completed).toHaveBeenCalledWith(expect.objectContaining({
        jobId: asyncJob.id,
        projectId: f.projectId,
        userId: f.owner.userId
      }));
    } finally {
      release();
      await f.h.instance.waitForBackgroundTasks();
      await f.cleanup();
    }
  });

});
