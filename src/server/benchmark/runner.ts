import { performance } from "node:perf_hooks";
import type {
  RenderClipInput,
  RenderClipOutput,
  RenderPort,
  TranscriptionScoringInput,
  TranscriptionScoringPort,
  TranscriptionScoringResult
} from "../adapters/ports.js";
import {
  StubEmailAdapter,
  StubRenderAdapter,
  StubTranscriptionScoringAdapter,
  SystemClock
} from "../adapters/stubs.js";
import { createApp, type AppInstance } from "../app.js";
import type {
  AnalyticsEventsResponseDto,
  BenchmarkComputeCondition,
  BenchmarkQueueCondition,
  BenchmarkRecordDto,
  BenchmarkReportDto,
  ClipType,
  PlanTier,
  QualityMode,
  SourceKind
} from "../../shared/types.js";

export interface BenchmarkFixture {
  fixtureId: string;
  label: string;
  plan: PlanTier;
  sourceType: SourceKind;
  sourceDurationSec: number;
  youtubeUrl?: string;
  uploadFileName?: string;
  computeConditions: BenchmarkComputeCondition;
  queueConditions: BenchmarkQueueCondition;
  clipType: ClipType;
  qualityMode: QualityMode;
  renderTopN: number;
}

export const DEFAULT_BENCHMARK_FIXTURES: readonly BenchmarkFixture[] = [
  {
    fixtureId: "yt-8m-trial-nominal-clear",
    label: "YouTube 8m Free Trial (nominal compute, clear queue)",
    plan: "free_trial",
    sourceType: "youtube",
    sourceDurationSec: 480,
    youtubeUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    computeConditions: "nominal",
    queueConditions: "clear",
    clipType: "viral_clips",
    qualityMode: "balanced",
    renderTopN: 3
  },
  {
    fixtureId: "upload-7m-pro-nominal-clear",
    label: "Upload 7m Pro (nominal compute, clear queue)",
    plan: "pro",
    sourceType: "upload",
    sourceDurationSec: 420,
    uploadFileName: "studio-session-7m.mp4",
    computeConditions: "nominal",
    queueConditions: "clear",
    clipType: "viral_clips",
    qualityMode: "balanced",
    renderTopN: 3
  },
  {
    fixtureId: "yt-45m-pro-nominal-clear",
    label: "YouTube 45m Pro (nominal compute, clear queue)",
    plan: "pro",
    sourceType: "youtube",
    sourceDurationSec: 2700,
    youtubeUrl: "https://www.youtube.com/watch?v=long_demo_01",
    computeConditions: "nominal",
    queueConditions: "clear",
    clipType: "topic_clips",
    qualityMode: "balanced",
    renderTopN: 5
  },
  {
    fixtureId: "yt-8m-pro-constrained-congested",
    label: "YouTube 8m Pro (constrained compute, congested queue)",
    plan: "pro",
    sourceType: "youtube",
    sourceDurationSec: 480,
    youtubeUrl: "https://www.youtube.com/watch?v=bench_congested",
    computeConditions: "constrained",
    queueConditions: "congested",
    clipType: "viral_clips",
    qualityMode: "balanced",
    renderTopN: 3
  },
  {
    fixtureId: "upload-22m-agency-constrained-congested",
    label: "Upload 22m Agency (constrained compute, congested queue)",
    plan: "agency",
    sourceType: "upload",
    sourceDurationSec: 1320,
    uploadFileName: "creator-interview-22m.mp4",
    computeConditions: "constrained",
    queueConditions: "congested",
    clipType: "memorable_phrases",
    qualityMode: "balanced",
    renderTopN: 5
  }
];

class DelayedTranscriptionAdapter implements TranscriptionScoringPort {
  private readonly inner = new StubTranscriptionScoringAdapter();
  private readonly delayMs: number;

  constructor(delayMs: number) {
    this.delayMs = delayMs;
  }

  async analyze(input: TranscriptionScoringInput): Promise<TranscriptionScoringResult> {
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    return this.inner.analyze(input);
  }
}

class DelayedRenderAdapter implements RenderPort {
  private readonly inner = new StubRenderAdapter();
  private readonly delayMs: number;

  constructor(delayMs: number) {
    this.delayMs = delayMs;
  }

  async renderClip(input: RenderClipInput): Promise<RenderClipOutput> {
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    return this.inner.renderClip(input);
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function createVerifiedBenchmarkUser(
  instance: AppInstance,
  emailAdapter: StubEmailAdapter,
  email: string,
  plan: PlanTier
): Promise<{ cookie: string; userId: string; workspaceId: string }> {
  const signupRes = await instance.app.request("/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password: "benchmark-password-123"
    })
  });
  if (signupRes.status !== 201) {
    throw new Error(`Benchmark signup failed for ${email}: ${signupRes.status}`);
  }

  const sent = [...emailAdapter.outbox]
    .reverse()
    .find((item) => item.kind === "verification" && item.to === email.toLowerCase());
  if (!sent || sent.kind !== "verification") {
    throw new Error(`Missing verification email for ${email}`);
  }

  const verifyRes = await instance.app.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: sent.token })
  });
  if (verifyRes.status !== 200) {
    throw new Error(`Benchmark verify-email failed for ${email}: ${verifyRes.status}`);
  }

  const setCookie = verifyRes.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error(`Missing session cookie for ${email}`);
  }
  const cookie = setCookie.split(";")[0]!;
  const verifyBody = (await verifyRes.json()) as {
    user: { id: string };
    activeWorkspace: { id: string };
  };

  if (plan !== "free_trial") {
    const checkoutRes = await instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ plan, interval: "monthly" })
    });
    if (checkoutRes.status !== 200) {
      throw new Error(`Benchmark checkout failed for ${plan}: ${checkoutRes.status}`);
    }
  }

  return {
    cookie,
    userId: verifyBody.user.id,
    workspaceId: verifyBody.activeWorkspace.id
  };
}

async function ingestFixtureSource(
  instance: AppInstance,
  cookie: string,
  fixture: BenchmarkFixture
): Promise<{ projectId: string; durationSec: number }> {
  const res =
    fixture.sourceType === "youtube"
      ? await instance.app.request("/api/sources/youtube", {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({
            url:
              fixture.youtubeUrl ??
              "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
          })
        })
      : await instance.app.request("/api/sources/upload", {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({
            fileName: fixture.uploadFileName ?? "benchmark-upload.mp4",
            mimeType: "video/mp4",
            sizeBytes: 24_000_000,
            durationHintSec: fixture.sourceDurationSec
          })
        });

  if (res.status !== 201) {
    throw new Error(
      `Benchmark source ingest failed for ${fixture.fixtureId}: ${res.status}`
    );
  }
  const body = (await res.json()) as {
    project: { id: string };
    source: { durationSec: number };
  };
  return {
    projectId: body.project.id,
    durationSec: body.source.durationSec
  };
}

async function runSingleFixture(
  fixture: BenchmarkFixture
): Promise<BenchmarkRecordDto> {
  const clock = new SystemClock();
  const email = new StubEmailAdapter(clock);
  const computeDelayMs = fixture.computeConditions === "constrained" ? 12 : 0;
  const stageDelayMs = fixture.computeConditions === "constrained" ? 3 : 0;
  const isCongestedFixture = fixture.queueConditions === "congested";

  const instance = createApp({
    dbPath: ":memory:",
    clock,
    email,
    transcriptionScoring: new DelayedTranscriptionAdapter(computeDelayMs),
    render: new DelayedRenderAdapter(computeDelayMs),
    queueOptions: {
      autoStart: true,
      congestionThreshold: 2,
      stageDelayMs,
      forceCongested: isCongestedFixture
    }
  });

  try {
    const user = await createVerifiedBenchmarkUser(
      instance,
      email,
      `${fixture.fixtureId}@benchmark.local`,
      fixture.plan
    );

    // For congested queue runs, enqueue a competing free-tier job first so queue
    // contention and tier priority ordering are exercised directly.
    if (isCongestedFixture) {
      const decoyUser = await createVerifiedBenchmarkUser(
        instance,
        email,
        `${fixture.fixtureId}.decoy@benchmark.local`,
        "free_trial"
      );
      const decoySource = await ingestFixtureSource(instance, decoyUser.cookie, {
        ...fixture,
        fixtureId: `${fixture.fixtureId}-decoy`,
        plan: "free_trial",
        sourceType: "youtube",
        youtubeUrl: "https://www.youtube.com/watch?v=decoybench1"
      });
      await instance.app.request(
        `/api/projects/${decoySource.projectId}/analyze`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: decoyUser.cookie
          },
          body: JSON.stringify({ async: true })
        }
      );
    }

    const ingested = await ingestFixtureSource(instance, user.cookie, fixture);

    const startedAt = performance.now();
    const enqueueRes = await instance.app.request(
      `/api/projects/${ingested.projectId}/analyze`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({
          async: true,
          clipType: fixture.clipType,
          qualityMode: fixture.qualityMode
        })
      }
    );
    if (enqueueRes.status !== 202) {
      throw new Error(
        `Benchmark enqueue failed for ${fixture.fixtureId}: ${enqueueRes.status}`
      );
    }
    const enqueueBody = (await enqueueRes.json()) as {
      job: { id: string; isCongested: boolean };
    };
    let isCongestedObserved = Boolean(enqueueBody.job.isCongested);

    let jobStatus = "queued";
    for (let attempt = 0; attempt < 2000; attempt++) {
      const jobRes = await instance.app.request(`/api/jobs/${enqueueBody.job.id}`, {
        headers: { cookie: user.cookie }
      });
      if (jobRes.status !== 200) {
        throw new Error(`Benchmark job poll failed: ${jobRes.status}`);
      }
      const jobBody = (await jobRes.json()) as {
        job: { status: string; isCongested: boolean; failureReason: string | null };
      };
      if (jobBody.job.isCongested) {
        isCongestedObserved = true;
      }
      jobStatus = jobBody.job.status;
      if (jobStatus === "completed") {
        break;
      }
      if (jobStatus === "failed") {
        throw new Error(
          `Benchmark analysis job failed: ${jobBody.job.failureReason ?? "unknown"}`
        );
      }
      await sleep(5);
    }

    if (jobStatus !== "completed") {
      throw new Error(`Benchmark analysis timed out for ${fixture.fixtureId}`);
    }

    const momentsRes = await instance.app.request(
      `/api/projects/${ingested.projectId}/moments`,
      { headers: { cookie: user.cookie } }
    );
    if (momentsRes.status !== 200) {
      throw new Error(`Benchmark moments fetch failed: ${momentsRes.status}`);
    }
    const momentsBody = (await momentsRes.json()) as {
      moments: Array<{ id: string; strengthLabel: string }>;
    };
    const firstMomentAt = performance.now();
    const timeToFirstMomentMs = Math.max(0, Math.round(firstMomentAt - startedAt));

    const qualifyingMomentCount = momentsBody.moments.length;
    const strongClipCount = momentsBody.moments.filter(
      (m) => m.strengthLabel === "strong"
    ).length;

    const topN = Math.min(fixture.renderTopN, Math.max(1, qualifyingMomentCount));
    const renderRes = await instance.app.request(
      `/api/projects/${ingested.projectId}/render`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({ topN })
      }
    );
    if (renderRes.status !== 202) {
      throw new Error(`Benchmark render start failed: ${renderRes.status}`);
    }

    let firstClipAt: number | null = null;
    let totalCompletedAt: number | null = null;
    let renderedClipCount = 0;

    for (let attempt = 0; attempt < 2000; attempt++) {
      const clipsRes = await instance.app.request(
        `/api/projects/${ingested.projectId}/clips`,
        { headers: { cookie: user.cookie } }
      );
      if (clipsRes.status !== 200) {
        throw new Error(`Benchmark clips poll failed: ${clipsRes.status}`);
      }
      const clipsBody = (await clipsRes.json()) as {
        summary: { queued: number; rendering: number; ready: number };
      };
      if (firstClipAt === null && clipsBody.summary.ready >= 1) {
        firstClipAt = performance.now();
      }
      if (clipsBody.summary.queued === 0 && clipsBody.summary.rendering === 0) {
        totalCompletedAt = performance.now();
        renderedClipCount = clipsBody.summary.ready;
        break;
      }
      await sleep(5);
    }

    if (totalCompletedAt === null || firstClipAt === null) {
      throw new Error(`Benchmark render timed out for ${fixture.fixtureId}`);
    }

    const timeToFirstClipMs = Math.max(
      timeToFirstMomentMs,
      Math.round(firstClipAt - startedAt)
    );
    const totalCompletionMs = Math.max(
      timeToFirstClipMs,
      Math.round(totalCompletedAt - startedAt)
    );

    const analyticsRes = await instance.app.request(
      `/api/analytics/events?projectId=${encodeURIComponent(ingested.projectId)}`,
      { headers: { cookie: user.cookie } }
    );
    if (analyticsRes.status !== 200) {
      throw new Error(`Benchmark analytics check failed: ${analyticsRes.status}`);
    }
    const analyticsBody = (await analyticsRes.json()) as AnalyticsEventsResponseDto;

    return {
      fixtureId: fixture.fixtureId,
      label: fixture.label,
      plan: fixture.plan,
      sourceDurationSec: ingested.durationSec,
      sourceType: fixture.sourceType,
      computeConditions: fixture.computeConditions,
      queueConditions: fixture.queueConditions,
      timeToFirstMomentMs,
      timeToFirstClipMs,
      totalCompletionMs,
      strongClipCount,
      qualifyingMomentCount,
      renderedClipCount,
      firstStrongMomentSeen: analyticsBody.summary.firstStrongMomentSeen,
      isCongestedObserved
    };
  } finally {
    instance.close();
  }
}

export async function runBenchmarkSuite(options?: {
  fixtures?: readonly BenchmarkFixture[];
}): Promise<BenchmarkReportDto> {
  const fixtures = options?.fixtures ?? DEFAULT_BENCHMARK_FIXTURES;
  const records: BenchmarkRecordDto[] = [];

  for (const fixture of fixtures) {
    const record = await runSingleFixture(fixture);
    records.push(record);
  }

  const count = records.length;
  const maxStrongClipCount = records.reduce(
    (max, r) => Math.max(max, r.strongClipCount),
    0
  );
  const avgTimeToFirstMomentMs =
    count > 0
      ? Math.round(
          records.reduce((sum, r) => sum + r.timeToFirstMomentMs, 0) / count
        )
      : 0;
  const avgTimeToFirstClipMs =
    count > 0
      ? Math.round(
          records.reduce((sum, r) => sum + r.timeToFirstClipMs, 0) / count
        )
      : 0;
  const avgTotalCompletionMs =
    count > 0
      ? Math.round(
          records.reduce((sum, r) => sum + r.totalCompletionMs, 0) / count
        )
      : 0;

  const allPassed = records.every(
    (r) =>
      r.sourceDurationSec > 0 &&
      r.timeToFirstMomentMs >= 0 &&
      r.timeToFirstClipMs >= r.timeToFirstMomentMs &&
      r.totalCompletionMs >= r.timeToFirstClipMs &&
      r.strongClipCount > 0 &&
      r.strongClipCount <= 20 &&
      (r.plan !== "free_trial" || r.strongClipCount <= 3) &&
      r.firstStrongMomentSeen &&
      (r.queueConditions !== "congested" || r.isCongestedObserved)
  );

  return {
    generatedAt: new Date().toISOString(),
    fixtureCount: count,
    summary: {
      allPassed,
      maxStrongClipCount,
      avgTimeToFirstMomentMs,
      avgTimeToFirstClipMs,
      avgTotalCompletionMs
    },
    records
  };
}
