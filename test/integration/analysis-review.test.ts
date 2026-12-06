import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createApp, type AppInstance } from "../../src/server/app.js";
import { MutableClock, StubEmailAdapter } from "../../src/server/adapters/stubs.js";
import type { TranscriptionScoringPort } from "../../src/server/adapters/ports.js";

async function createVerifiedSession(
  instance: AppInstance,
  emailAdapter: StubEmailAdapter,
  email: string
): Promise<{
  cookie: string;
  userId: string;
  workspaceId: string;
}> {
  await instance.app.request("/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password: "secure-password-123"
    })
  });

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
  const cookieHeader = verifyRes.headers.get("set-cookie");
  if (!cookieHeader) {
    throw new Error("Missing session cookie after verification");
  }
  const cookie = cookieHeader.split(";")[0]!;
  const body = (await verifyRes.json()) as {
    user: { id: string };
    activeWorkspace: { id: string };
  };
  // Moment Review & 20-clip ceiling contract tests exercise paid Pro tier capacity
  instance.services.db
    .prepare(`UPDATE users SET plan = 'pro' WHERE id = ?`)
    .run(body.user.id);
  return {
    cookie,
    userId: body.user.id,
    workspaceId: body.activeWorkspace.id
  };
}

async function ingestVideo(
  instance: AppInstance,
  cookie: string,
  url: string
): Promise<{ projectId: string; sourceId: string }> {
  const res = await instance.app.request("/api/sources/youtube", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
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
  let instance: AppInstance;
  let clock: MutableClock;
  let email: StubEmailAdapter;

  beforeEach(() => {
    clock = new MutableClock("2026-06-01T10:00:00.000Z");
    email = new StubEmailAdapter(clock);
    instance = createApp({
      dbPath: ":memory:",
      clock,
      email,
      enableDevOutbox: true
    });
  });

  afterEach(() => {
    instance.close();
  });

  it("supports the 4 launch clip types, rejects deferred modes, and visibly shifts scoring weights and ranking", async () => {
    const { cookie } = await createVerifiedSession(
      instance,
      email,
      "cliptypes@example.com"
    );
    const { projectId } = await ingestVideo(
      instance,
      cookie,
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );

    // Deferred modes (trailer, product_ads, testimonial) must be rejected
    for (const deferred of ["trailer", "product_ads", "testimonial", "speakers_insights"]) {
      const badRes = await instance.app.request(`/api/projects/${projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ clipType: deferred })
      });
      expect(badRes.status).toBe(400);
    }

    const analyzeForType = async (clipType: string) => {
      const res = await instance.app.request(`/api/projects/${projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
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
    const { cookie, userId } = await createVerifiedSession(
      instance,
      email,
      "ceiling.quality@example.com"
    );

    // Pro account has 300 processing minutes/month to analyze a 45-minute source + additional runs
    instance.services.ledger.applyPlanChange({
      userId,
      plan: "pro",
      interval: "monthly"
    });

    // 1. Long / many-candidates video (>20 strong candidates) is hard-capped at 20
    const many = await ingestVideo(
      instance,
      cookie,
      "https://www.youtube.com/watch?v=long_vid_001"
    );
    const manyRes = await instance.app.request(`/api/projects/${many.projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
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
      instance,
      cookie,
      "https://www.youtube.com/watch?v=sparse_quality"
    );
    const sparseRes = await instance.app.request(
      `/api/projects/${sparse.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
      }
    );
    expect(sparseRes.status).toBe(201);
    const sparseBody = (await sparseRes.json()) as { moments: unknown[] };
    expect(sparseBody.moments).toHaveLength(2);

    // 3. Stricter vs Balanced vs More volume shifts count without exposing numeric cutoff
    const standard = await ingestVideo(
      instance,
      cookie,
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );
    const runMode = async (qualityMode: "stricter" | "balanced" | "more_volume") => {
      const r = await instance.app.request(`/api/projects/${standard.projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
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
    const { cookie } = await createVerifiedSession(
      instance,
      email,
      "zero.result@example.com"
    );
    const { projectId } = await ingestVideo(
      instance,
      cookie,
      "https://www.youtube.com/watch?v=zero_quality"
    );

    const analyzeRes = await instance.app.request(`/api/projects/${projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    expect(analyzeRes.status).toBe(201);

    const getRes = await instance.app.request(`/api/projects/${projectId}/moments`, {
      headers: { cookie }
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
    const { cookie } = await createVerifiedSession(
      instance,
      email,
      "review.actions@example.com"
    );
    const { projectId } = await ingestVideo(
      instance,
      cookie,
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );

    const analyzeRes = await instance.app.request(`/api/projects/${projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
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
    const acceptRes = await instance.app.request(
      `/api/projects/${projectId}/moments/${suggestedMoment!.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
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
    const badBoundaryRes = await instance.app.request(
      `/api/projects/${projectId}/moments/${autoFixedMoment!.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ startSec: 100, endSec: 90 })
      }
    );
    expect(badBoundaryRes.status).toBe(400);

    const exceedBoundaryRes = await instance.app.request(
      `/api/projects/${projectId}/moments/${autoFixedMoment!.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ startSec: 10, endSec: 999 })
      }
    );
    expect(exceedBoundaryRes.status).toBe(400);

    const editRes = await instance.app.request(
      `/api/projects/${projectId}/moments/${autoFixedMoment!.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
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
    const rejectRes = await instance.app.request(`/api/projects/${projectId}/moments/bulk`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ action: "reject", momentIds: firstTwoIds })
    });
    expect(rejectRes.status).toBe(200);
    const afterReject = (await rejectRes.json()) as {
      moments: Array<{ id: string; selected: boolean }>;
    };
    expect(afterReject.moments[0]!.selected).toBe(false);
    expect(afterReject.moments[1]!.selected).toBe(false);

    const topNRes = await instance.app.request(`/api/projects/${projectId}/moments/bulk`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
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
            { startSec: input.timeframeStartSec, endSec: input.timeframeEndSec, text: "Custom stub transcript cue." }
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
    const customApp = createApp({
      dbPath: ":memory:",
      clock: customClock,
      email: customEmail,
      transcriptionScoring: customPort
    });

    try {
      const { cookie } = await createVerifiedSession(
        customApp,
        customEmail,
        "custom.port@example.com"
      );
      const { projectId } = await ingestVideo(
        customApp,
        cookie,
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
      );

      const res = await customApp.app.request(`/api/projects/${projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ qualityMode: "balanced" })
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        moments: Array<{ overallScore: number }>;
      };
      expect(body.moments).toHaveLength(20);
      expect(body.moments[0]!.overallScore).toBe(94);
    } finally {
      customApp.close();
    }
  });
});
