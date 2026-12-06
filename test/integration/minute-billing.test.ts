import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  StubRenderAdapter,
  StubTranscriptionScoringAdapter
} from "../../src/server/adapters/stubs.js";
import type {
  RenderClipInput,
  RenderClipOutput,
  RenderPort,
  TranscriptionScoringPort
} from "../../src/server/adapters/ports.js";
import { PLANS, TOPUP_PACKS } from "../../src/shared/plans.js";
import {
  bootstrapPgOwner,
  createPgAppHarness,
  type PgAppHarness
} from "../helpers/pg-app.js";

async function uploadSourceWithDuration(
  harness: PgAppHarness,
  headers: { authorization: string },
  title: string,
  durationSec: number
): Promise<{ projectId: string; sourceId: string }> {
  const form = new FormData();
  form.append("file", new File(["FAKE_MP4"], `${title}.mp4`, { type: "video/mp4" }));
  form.append("durationHintSec", String(durationSec));
  const res = await harness.instance.app.request("/api/sources/upload", {
    method: "POST",
    headers,
    body: form
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as {
    project: { id: string };
    source: { id: string };
  };
  return { projectId: body.project.id, sourceId: body.source.id };
}

describe("Source-minute accounting, cached reruns, top-ups, and resets", () => {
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

  it("reserves and settles minutes on source duration (never per clip), and includes rendering at 0 extra minutes", async () => {
    const owner = await bootstrapPgOwner(harness, "meter.reserve@example.com");

    const { projectId } = await uploadSourceWithDuration(
      harness,
      owner.headers,
      "source-8min",
      480
    );

    const analyzeRes = await harness.instance.app.request(`/api/projects/${projectId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
    });
    expect(analyzeRes.status).toBe(201);

    const balanceAfterAnalyze = await harness.instance.services.ledger.getBalanceSummary(
      owner.userId
    );
    expect(balanceAfterAnalyze.remainingMinutes).toBe(2);

    // Ledger must contain append-only reserve (-8) and settle (0) entries
    const ledgerRows = await harness.ctx.sql<
      Array<{
        entry_type: string;
        bucket: string;
        minutes_delta: number;
      }>
    >`
      SELECT entry_type, bucket, minutes_delta
      FROM minute_ledger
      WHERE account_id = ${owner.userId}
      ORDER BY created_at ASC, seq ASC
    `;

    expect(ledgerRows.map((r) => r.entry_type)).toEqual([
      "monthly_grant",
      "reserve",
      "settle"
    ]);
    expect(ledgerRows[1]).toMatchObject({
      entry_type: "reserve",
      bucket: "monthly",
      minutes_delta: -8
    });
    expect(ledgerRows[2]).toMatchObject({
      entry_type: "settle",
      bucket: "monthly",
      minutes_delta: 0
    });

    // Render 3 clips — rendering is included, balance stays 2 regardless of clip count
    const renderRes = await harness.instance.app.request(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ topN: 3 })
    });
    expect(renderRes.status).toBe(202);

    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 15));
      const clipsRes = await harness.instance.app.request(`/api/projects/${projectId}/clips`, {
        headers: owner.headers
      });
      const clipsJson = (await clipsRes.json()) as {
        summary: { ready: number; total: number };
      };
      if (clipsJson.summary.ready === clipsJson.summary.total && clipsJson.summary.total > 0) {
        break;
      }
    }

    expect(
      (await harness.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes
    ).toBe(2);
  });

  it("automatically refunds reserved minutes on Virality-caused analysis failure", async () => {
    const failingScoring: TranscriptionScoringPort = {
      async analyze() {
        throw new Error("Upstream transcription worker crashed");
      }
    };

    const failHarness = await createPgAppHarness({
      initialIso: "2026-06-01T10:00:00.000Z",
      transcriptionScoring: failingScoring,
      enableDevOutbox: true
    });

    try {
      const owner = await bootstrapPgOwner(failHarness, "refund.analysis@example.com");

      const { projectId } = await uploadSourceWithDuration(
        failHarness,
        owner.headers,
        "failing-source",
        420
      );

      const analyzeRes = await failHarness.instance.app.request(
        `/api/projects/${projectId}/analyze`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...owner.headers },
          body: JSON.stringify({ clipType: "viral_clips", qualityMode: "balanced" })
        }
      );
      expect(analyzeRes.status).toBe(500);

      // Balance is fully restored from 10 -> reserve (-7) -> refund (+7) = 10
      const balance = await failHarness.instance.services.ledger.getBalanceSummary(owner.userId);
      expect(balance.remainingMinutes).toBe(10);

      const ledgerRows = await failHarness.ctx.sql<
        Array<{ entry_type: string; minutes_delta: number }>
      >`
        SELECT entry_type, minutes_delta
        FROM minute_ledger
        WHERE account_id = ${owner.userId}
        ORDER BY created_at ASC, seq ASC
      `;

      expect(ledgerRows).toEqual([
        { entry_type: "monthly_grant", minutes_delta: 10 },
        { entry_type: "reserve", minutes_delta: -7 },
        { entry_type: "refund", minutes_delta: 7 }
      ]);

      const failedEvents = await failHarness.ctx.sql<Array<{ event_name: string }>>`
        SELECT event_name
        FROM analytics_events
        WHERE account_id = ${owner.userId} AND event_name = 'processing_failed'
      `;
      expect(failedEvents).toHaveLength(1);
    } finally {
      failHarness.instance.close();
      await failHarness.ctx.cleanup();
    }
  });

  it("settles partial render failures fairly: charges successful clips and refunds unrendered portion", async () => {
    const baseRender = new StubRenderAdapter();
    const failIds = new Set<string>();
    const partialRender: RenderPort = {
      async renderClip(input: RenderClipInput): Promise<RenderClipOutput> {
        if (input.momentId && failIds.has(input.momentId)) {
          return { ok: false, reason: "Simulated persistent render error" };
        }
        return baseRender.renderClip(input);
      }
    };

    const renderHarness = await createPgAppHarness({
      initialIso: "2026-06-01T10:00:00.000Z",
      render: partialRender,
      enableDevOutbox: true
    });

    try {
      const owner = await bootstrapPgOwner(renderHarness, "partial.render@example.com");

      const { projectId } = await uploadSourceWithDuration(
        renderHarness,
        owner.headers,
        "partial-source",
        480
      );

      const analyzeRes = await renderHarness.instance.app.request(
        `/api/projects/${projectId}/analyze`,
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
      expect(analyzed.moments.length).toBeGreaterThanOrEqual(2);

      // Fail 1 of 2 clips persistently -> 50% unrendered -> refund 4 of 8 settled minutes
      const selectedTwo = analyzed.moments.slice(0, 2).map((m) => m.id);
      failIds.add(selectedTwo[1]!);

      const renderRes = await renderHarness.instance.app.request(
        `/api/projects/${projectId}/render`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...owner.headers },
          body: JSON.stringify({ momentIds: selectedTwo })
        }
      );
      expect(renderRes.status).toBe(202);

      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 15));
        const clipsRes = await renderHarness.instance.app.request(
          `/api/projects/${projectId}/clips`,
          { headers: owner.headers }
        );
        const clipsJson = (await clipsRes.json()) as {
          summary: { queued: number; rendering: number; ready: number; failed: number };
        };
        if (clipsJson.summary.queued === 0 && clipsJson.summary.rendering === 0) {
          expect(clipsJson.summary.ready).toBe(1);
          expect(clipsJson.summary.failed).toBe(1);
          break;
        }
      }

      // Started at 10, spent 8 on analysis (2 remaining), refunded 4 for 1/2 failed renders -> 6 remaining
      const balance = await renderHarness.instance.services.ledger.getBalanceSummary(owner.userId);
      expect(balance.remainingMinutes).toBe(6);
    } finally {
      renderHarness.instance.close();
      await renderHarness.ctx.cleanup();
    }
  });

  it("reuses cached transcripts at 0 minute cost for reruns and charges only newly uncovered source minutes when expanding timeframe", async () => {
    const baseScoring = new StubTranscriptionScoringAdapter();
    let analyzeCalls = 0;
    let lastHadCachedCues = false;
    const spyScoring: TranscriptionScoringPort = {
      async analyze(input) {
        analyzeCalls += 1;
        lastHadCachedCues = Boolean(input.cachedCues && input.cachedCues.length > 0);
        return baseScoring.analyze(input);
      }
    };

    const spyHarness = await createPgAppHarness({
      initialIso: "2026-06-01T10:00:00.000Z",
      transcriptionScoring: spyScoring,
      enableDevOutbox: true
    });

    try {
      const owner = await bootstrapPgOwner(spyHarness, "cached.rerun@example.com");

      // Upgrade user to Pro (300 min/mo) so we can analyze a 20-minute source in slices
      await spyHarness.instance.services.ledger.applyPlanChange({
        userId: owner.userId,
        plan: "pro",
        interval: "monthly"
      });

      const { projectId } = await uploadSourceWithDuration(
        spyHarness,
        owner.headers,
        "twenty-min-podcast",
        1200
      );

      // 1. Analyze [0, 300] (5 min) -> bills 5 min, 295 remaining
      const firstAnalyze = await spyHarness.instance.app.request(
        `/api/projects/${projectId}/analyze`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...owner.headers },
          body: JSON.stringify({
            clipType: "viral_clips",
            qualityMode: "balanced",
            timeframeStartSec: 0,
            timeframeEndSec: 300
          })
        }
      );
      expect(firstAnalyze.status).toBe(201);
      const firstBody = (await firstAnalyze.json()) as {
        job: { reusedMinutes: number; billedMinutes: number };
      };
      expect(firstBody.job.reusedMinutes).toBe(0);
      expect(firstBody.job.billedMinutes).toBe(5);
      expect(lastHadCachedCues).toBe(false);
      expect(
        (await spyHarness.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes
      ).toBe(295);

      // 2. Preview rerun of [0, 300] on Configure -> shows 5 reused, 0 billed
      const samePreviewRes = await spyHarness.instance.app.request(
        `/api/projects/configure-context?projectId=${projectId}&timeframeStartSec=0&timeframeEndSec=300`,
        { headers: owner.headers }
      );
      expect(samePreviewRes.status).toBe(200);
      const samePreview = (await samePreviewRes.json()) as {
        costPreview: { estimatedMinutes: number; reusedMinutes: number; billedMinutes: number };
      };
      expect(samePreview.costPreview.estimatedMinutes).toBe(5);
      expect(samePreview.costPreview.reusedMinutes).toBe(5);
      expect(samePreview.costPreview.billedMinutes).toBe(0);

      // 3. Rerun [0, 300] with updated clipType/qualityMode -> reuses cache at 0 minute cost
      const rerunRes = await spyHarness.instance.app.request(`/api/projects/${projectId}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({
          clipType: "topic_clips",
          qualityMode: "stricter",
          timeframeStartSec: 0,
          timeframeEndSec: 300
        })
      });
      expect(rerunRes.status).toBe(201);
      const rerunBody = (await rerunRes.json()) as {
        job: { reusedMinutes: number; billedMinutes: number };
      };
      expect(rerunBody.job.reusedMinutes).toBe(5);
      expect(rerunBody.job.billedMinutes).toBe(0);
      expect(lastHadCachedCues).toBe(true);
      expect(
        (await spyHarness.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes
      ).toBe(295);

      // 4. Preview expanding timeframe to [0, 600] (10 min total) -> 5 reused, ONLY 5 billed
      const expandPreviewRes = await spyHarness.instance.app.request(
        `/api/projects/configure-context?projectId=${projectId}&timeframeStartSec=0&timeframeEndSec=600`,
        { headers: owner.headers }
      );
      expect(expandPreviewRes.status).toBe(200);
      const expandPreview = (await expandPreviewRes.json()) as {
        costPreview: { estimatedMinutes: number; reusedMinutes: number; billedMinutes: number };
      };
      expect(expandPreview.costPreview.estimatedMinutes).toBe(10);
      expect(expandPreview.costPreview.reusedMinutes).toBe(5);
      expect(expandPreview.costPreview.billedMinutes).toBe(5);

      // 5. Execute expanded timeframe [0, 600] -> charges ONLY newly uncovered 5 minutes
      const expandAnalyze = await spyHarness.instance.app.request(
        `/api/projects/${projectId}/analyze`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...owner.headers },
          body: JSON.stringify({
            clipType: "viral_clips",
            qualityMode: "balanced",
            timeframeStartSec: 0,
            timeframeEndSec: 600
          })
        }
      );
      expect(expandAnalyze.status).toBe(201);
      const expandBody = (await expandAnalyze.json()) as {
        job: { reusedMinutes: number; billedMinutes: number };
      };
      expect(expandBody.job.reusedMinutes).toBe(5);
      expect(expandBody.job.billedMinutes).toBe(5);
      expect(
        (await spyHarness.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes
      ).toBe(290);
      expect(analyzeCalls).toBe(3);

      // 6. Rerunning [0, 600] now costs 0 minutes
      const fullCachedPreviewRes = await spyHarness.instance.app.request(
        `/api/projects/configure-context?projectId=${projectId}&timeframeStartSec=0&timeframeEndSec=600`,
        { headers: owner.headers }
      );
      const fullCachedPreview = (await fullCachedPreviewRes.json()) as {
        costPreview: { reusedMinutes: number; billedMinutes: number };
      };
      expect(fullCachedPreview.costPreview.reusedMinutes).toBe(10);
      expect(fullCachedPreview.costPreview.billedMinutes).toBe(0);
    } finally {
      spyHarness.instance.close();
      await spyHarness.ctx.cleanup();
    }
  });

  it("consumes monthly minutes before top-ups, expires unused monthly minutes at month end (even on annual billing), and expires top-ups after 12 months", async () => {
    const owner = await bootstrapPgOwner(harness, "reset.topup@example.com");

    // Switch to Pro Annual (20% off, monthly allowance STILL resets monthly at 300 min/mo)
    await harness.instance.services.ledger.applyPlanChange({
      userId: owner.userId,
      plan: "pro",
      interval: "annual"
    });

    // Purchase 60-minute top-up pack (valid 12 months)
    const pack60 = TOPUP_PACKS.find((p) => p.code === "topup_60")!;
    await harness.instance.services.ledger.grantTopupPack({ userId: owner.userId, pack: pack60 });

    let bal = await harness.instance.services.ledger.getBalanceSummary(owner.userId);
    expect(bal.monthlyRemainingMinutes).toBe(300);
    expect(bal.topupRemainingMinutes).toBe(60);
    expect(bal.remainingMinutes).toBe(360);

    // Run 310 minutes of work in month 1 -> consumes all 300 monthly minutes first, then 10 top-up minutes
    const { projectId: p1 } = await uploadSourceWithDuration(
      harness,
      owner.headers,
      "heavy-source-310",
      310 * 60
    );
    const r1 = await harness.instance.app.request(`/api/projects/${p1}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({})
    });
    expect(r1.status).toBe(201);

    bal = await harness.instance.services.ledger.getBalanceSummary(owner.userId);
    expect(bal.monthlyRemainingMinutes).toBe(0);
    expect(bal.topupRemainingMinutes).toBe(50);
    expect(bal.remainingMinutes).toBe(50);

    // Advance 1 month -> unused monthly minutes would expire (0 here), fresh 300 monthly granted, 50 top-up preserved!
    harness.clock.advanceMonths(1);
    bal = await harness.instance.services.ledger.getBalanceSummary(owner.userId);
    expect(bal.monthlyRemainingMinutes).toBe(300);
    expect(bal.topupRemainingMinutes).toBe(50);
    expect(bal.remainingMinutes).toBe(350);

    // Use 40 minutes in month 2 (leaving 260 unused monthly minutes)
    const { projectId: p2 } = await uploadSourceWithDuration(
      harness,
      owner.headers,
      "month2-source-40",
      40 * 60
    );
    const r2 = await harness.instance.app.request(`/api/projects/${p2}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({})
    });
    expect(r2.status).toBe(201);
    expect(
      (await harness.instance.services.ledger.getBalanceSummary(owner.userId))
        .monthlyRemainingMinutes
    ).toBe(260);

    // Advance 1 month -> 260 unused monthly minutes expire (`monthly_expire`) and fresh 300 granted (`monthly_grant`); NOT a yearly pool!
    harness.clock.advanceMonths(1);
    bal = await harness.instance.services.ledger.getBalanceSummary(owner.userId);
    expect(bal.monthlyRemainingMinutes).toBe(300);
    expect(bal.topupRemainingMinutes).toBe(50);

    const expireRows = await harness.ctx.sql<
      Array<{ entry_type: string; minutes_delta: number }>
    >`
      SELECT entry_type, minutes_delta
      FROM minute_ledger
      WHERE account_id = ${owner.userId} AND entry_type = 'monthly_expire'
    `;
    expect(expireRows.some((row) => row.minutes_delta === -260)).toBe(true);

    // Advance remaining 10 months (total 12 months since top-up purchase) -> 50 remaining top-up minutes expire (`topup_expire`)
    harness.clock.advanceMonths(10);
    bal = await harness.instance.services.ledger.getBalanceSummary(owner.userId);
    expect(bal.monthlyRemainingMinutes).toBe(300);
    expect(bal.topupRemainingMinutes).toBe(0);
    expect(bal.remainingMinutes).toBe(300);

    const topupExpireRows = await harness.ctx.sql<
      Array<{ entry_type: string; minutes_delta: number }>
    >`
      SELECT entry_type, minutes_delta
      FROM minute_ledger
      WHERE account_id = ${owner.userId} AND entry_type = 'topup_expire'
    `;
    expect(topupExpireRows).toEqual([{ entry_type: "topup_expire", minutes_delta: -50 }]);
  });

  it("supports Pro/Agency subscriptions, 20%-off annual billing (with monthly resets), extra seats, top-up packs, and Agency downgrade seat suspension + FIFO restoration", async () => {
    const owner = await bootstrapPgOwner(harness, "billing.plans@example.com");

    // Pricing contract: top-ups have higher per-minute cost than included plan minutes, and larger packs have volume discounts
    const proPerMin = PLANS.pro.monthlyPriceCents / PLANS.pro.monthlyMinutes;
    const agencyPerMin = PLANS.agency.monthlyPriceCents / PLANS.agency.monthlyMinutes;
    const packPerMins = TOPUP_PACKS.map((p) => p.priceCents / p.minutes);
    expect(packPerMins[0]!).toBeGreaterThan(proPerMin);
    expect(packPerMins[1]!).toBeGreaterThan(proPerMin);
    expect(packPerMins[2]!).toBeGreaterThan(proPerMin);
    expect(packPerMins[0]!).toBeGreaterThan(agencyPerMin);
    expect(packPerMins[0]!).toBeGreaterThan(packPerMins[1]!);
    expect(packPerMins[1]!).toBeGreaterThan(packPerMins[2]!);

    // Track upgrade_clicked and upgrade to Pro Annual (20% off -> $31.20/mo equivalent)
    const intentRes = await harness.instance.app.request("/api/billing/upgrade-intent", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ targetPlan: "pro", source: "billing_page" })
    });
    expect(intentRes.status).toBe(200);

    const proAnnualRes = await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ plan: "pro", interval: "annual" })
    });
    expect(proAnnualRes.status).toBe(200);
    const proAnnual = (await proAnnualRes.json()) as {
      monthlyEquivalentCents: number;
      annualTotalCents: number;
      summary: {
        user: { plan: string; billingInterval: string; billingCycleEnd: string };
        balance: { monthlyLimitMinutes: number; remainingMinutes: number };
      };
    };
    expect(proAnnual.monthlyEquivalentCents).toBe(3120);
    expect(proAnnual.annualTotalCents).toBe(37440);
    expect(proAnnual.summary.user.plan).toBe("pro");
    expect(proAnnual.summary.user.billingInterval).toBe("annual");
    // Annual billing keeps monthly-resetting allowance (300/mo, not 3600/yr)
    expect(proAnnual.summary.balance.monthlyLimitMinutes).toBe(300);
    expect(proAnnual.summary.balance.remainingMinutes).toBe(300);
    expect(proAnnual.summary.user.billingCycleEnd).toBe("2026-07-01T10:00:00.000Z");

    // Extra seats rejected on Pro
    const seatRejectRes = await harness.instance.app.request("/api/billing/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ addSeats: 1 })
    });
    expect(seatRejectRes.status).toBe(403);

    // Upgrade to Agency ($149/mo, 3000 min/mo, 3 seats) and add 2 extra seats ($29/mo each)
    const agencyRes = await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ plan: "agency", interval: "monthly" })
    });
    expect(agencyRes.status).toBe(200);
    const agencyBody = (await agencyRes.json()) as {
      monthlyEquivalentCents: number;
      summary: {
        user: { plan: string };
        balance: { monthlyLimitMinutes: number; remainingMinutes: number };
        includedSeats: number;
        extraSeats: number;
        totalSeats: number;
      };
    };
    expect(agencyBody.monthlyEquivalentCents).toBe(14900);
    expect(agencyBody.summary.balance.monthlyLimitMinutes).toBe(3000);
    expect(agencyBody.summary.includedSeats).toBe(3);
    expect(agencyBody.summary.totalSeats).toBe(3);

    const seatsRes = await harness.instance.app.request("/api/billing/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ addSeats: 2 })
    });
    expect(seatsRes.status).toBe(200);
    const seatsBody = (await seatsRes.json()) as {
      extraSeats: number;
      totalSeats: number;
      monthlySeatAddonCents: number;
    };
    expect(seatsBody.extraSeats).toBe(2);
    expect(seatsBody.totalSeats).toBe(5);
    expect(seatsBody.monthlySeatAddonCents).toBe(5800);

    // Purchase top-up pack via HTTP API
    const topupRes = await harness.instance.app.request("/api/billing/topups", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ packCode: "topup_250" })
    });
    expect(topupRes.status).toBe(201);
    const topupBody = (await topupRes.json()) as {
      pack: { packCode: string; totalMinutes: number; expiresAt: string };
      summary: {
        balance: {
          monthlyRemainingMinutes: number;
          topupRemainingMinutes: number;
          remainingMinutes: number;
        };
        ledger: Array<{ entryType: string; minutesDelta: number }>;
      };
    };
    expect(topupBody.pack.packCode).toBe("topup_250");
    expect(topupBody.pack.totalMinutes).toBe(250);
    expect(topupBody.pack.expiresAt).toBe("2027-06-01T10:00:00.000Z");
    expect(topupBody.summary.balance.monthlyRemainingMinutes).toBe(3000);
    expect(topupBody.summary.balance.topupRemainingMinutes).toBe(250);
    expect(topupBody.summary.balance.remainingMinutes).toBe(3250);

    // Invite & activate 3 non-owner Agency seats, check downgrade preview, downgrade to Pro -> suspends all 3 seats
    for (const memberEmail of ["seat.a@example.com", "seat.b@example.com", "seat.c@example.com"]) {
      harness.clock.advanceMinutes(5);
      const invRes = await harness.instance.app.request("/api/workspaces/seats", {
        method: "POST",
        headers: { "content-type": "application/json", ...owner.headers },
        body: JSON.stringify({ email: memberEmail })
      });
      expect(invRes.status).toBe(201);
      if (memberEmail !== "seat.b@example.com") {
        const authUser = await harness.authAdmin.findUserByEmail(memberEmail);
        harness.authAdmin.seedUser({ id: authUser!.id, email: memberEmail });
        const tok = `tok-${randomUUID()}`;
        harness.jwtVerifier.registerToken(tok, {
          authUserId: authUser!.id,
          email: memberEmail,
          emailVerified: true
        });
        expect(
          (
            await harness.instance.app.request("/api/auth/accept-invite", {
              method: "POST",
              headers: { authorization: `Bearer ${tok}` }
            })
          ).status
        ).toBe(200);
      }
    }

    const previewRes = await harness.instance.app.request(
      "/api/billing/downgrade-preview?targetPlan=pro",
      { headers: owner.headers }
    );
    expect(previewRes.status).toBe(200);
    expect((await previewRes.json()) as { seatsToSuspendCount: number; extraSeatsToReset: number }).toMatchObject({
      seatsToSuspendCount: 3,
      extraSeatsToReset: 2
    });

    const downgradeRes = await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });
    expect(downgradeRes.status).toBe(200);
    const seatsSuspended = (await (
      await harness.instance.app.request("/api/workspaces/seats", { headers: owner.headers })
    ).json()) as { seats: Array<{ email: string; status: string }> };
    expect(Object.fromEntries(seatsSuspended.seats.map((s) => [s.email, s.status]))).toEqual({
      "billing.plans@example.com": "active",
      "seat.a@example.com": "suspended",
      "seat.b@example.com": "suspended",
      "seat.c@example.com": "suspended"
    });

    // Re-upgrade to Agency -> restores 2 oldest seats FIFO (seat.a active, seat.b invited+reinvited); seat.c stays suspended until extra seat added
    const invitesBefore = harness.authAdmin.invites.length;
    const reUpgradeRes = await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ plan: "agency", interval: "monthly" })
    });
    expect(reUpgradeRes.status).toBe(200);
    expect(harness.authAdmin.invites.length).toBe(invitesBefore + 1);
    expect(harness.authAdmin.invites[harness.authAdmin.invites.length - 1]?.email).toBe(
      "seat.b@example.com"
    );

    const seatsMid = (await (
      await harness.instance.app.request("/api/workspaces/seats", { headers: owner.headers })
    ).json()) as { seats: Array<{ email: string; status: string }> };
    expect(Object.fromEntries(seatsMid.seats.map((s) => [s.email, s.status]))).toEqual({
      "billing.plans@example.com": "active",
      "seat.a@example.com": "active",
      "seat.b@example.com": "invited",
      "seat.c@example.com": "suspended"
    });

    // Adding 1 extra seat restores seat.c
    await harness.instance.app.request("/api/billing/seats", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ addSeats: 1 })
    });
    const seatsRestored = (await (
      await harness.instance.app.request("/api/workspaces/seats", { headers: owner.headers })
    ).json()) as { seats: Array<{ email: string; status: string }> };
    expect(Object.fromEntries(seatsRestored.seats.map((s) => [s.email, s.status]))).toEqual({
      "billing.plans@example.com": "active",
      "seat.a@example.com": "active",
      "seat.b@example.com": "invited",
      "seat.c@example.com": "active"
    });

    // Analytics events upgrade_clicked & upgrade_completed emitted
    const events = await harness.ctx.sql<Array<{ event_name: string }>>`
      SELECT event_name
      FROM analytics_events
      WHERE account_id = ${owner.userId}
        AND event_name IN ('upgrade_clicked', 'upgrade_completed')
    `;
    expect(events.map((e) => e.event_name)).toContain("upgrade_clicked");
    expect(events.map((e) => e.event_name)).toContain("upgrade_completed");
  });

  it("never triggers automatic overages and returns structured out-of-minutes options highlighting the least-expensive sensible route", async () => {
    const owner = await bootstrapPgOwner(harness, "out.of.minutes@example.com");

    // 1. Free Trial with 10 min remaining attempting 45-min video -> 403 TRIAL_SOURCE_CAP_EXCEEDED with structured trim_timeframe options
    const { projectId: trialProj } = await uploadSourceWithDuration(
      harness,
      owner.headers,
      "long-trial-video",
      45 * 60
    );
    const trialFail = await harness.instance.app.request(`/api/projects/${trialProj}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({})
    });
    expect(trialFail.status).toBe(403);
    const trialErr = (await trialFail.json()) as {
      error: {
        code: string;
        details: {
          options: {
            recommendedOption: string;
            trimTimeframe: {
              available: boolean;
              maxAffordableMinutes: number;
              suggestedEndSec: number;
            };
            topUp: { available: boolean };
            upgrade: { available: boolean; targetPlan: string };
          };
        };
      };
    };
    expect(trialErr.error.code).toBe("TRIAL_SOURCE_CAP_EXCEEDED");
    expect(trialErr.error.details.options.recommendedOption).toBe("trim_timeframe");
    expect(trialErr.error.details.options.trimTimeframe.available).toBe(true);
    expect(trialErr.error.details.options.trimTimeframe.maxAffordableMinutes).toBe(10);
    expect(trialErr.error.details.options.trimTimeframe.suggestedEndSec).toBe(600);
    expect(trialErr.error.details.options.upgrade.targetPlan).toBe("pro");
    // Balance was never charged negatively
    expect(
      (await harness.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes
    ).toBe(10);

    // 2. Upgrade to Pro (300 min), consume 290 min (10 min left), then attempt 45-min video -> 402 OUT_OF_MINUTES recommending trim_timeframe ($0)
    await harness.instance.app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({ plan: "pro", interval: "monthly" })
    });

    const { projectId: p290 } = await uploadSourceWithDuration(
      harness,
      owner.headers,
      "burn-290",
      290 * 60
    );
    const burn290Res = await harness.instance.app.request(`/api/projects/${p290}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({})
    });
    expect(burn290Res.status).toBe(201);
    expect(
      (await harness.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes
    ).toBe(10);

    const { projectId: p45Pro } = await uploadSourceWithDuration(
      harness,
      owner.headers,
      "need-45-pro",
      45 * 60
    );
    const pro45Fail = await harness.instance.app.request(`/api/projects/${p45Pro}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({})
    });
    expect(pro45Fail.status).toBe(402);
    const pro45Err = (await pro45Fail.json()) as {
      error: {
        code: string;
        details: {
          options: {
            recommendedOption: string;
            trimTimeframe: {
              available: boolean;
              maxAffordableMinutes: number;
              suggestedEndSec: number;
            };
          };
        };
      };
    };
    expect(pro45Err.error.code).toBe("OUT_OF_MINUTES");
    expect(pro45Err.error.details.options.recommendedOption).toBe("trim_timeframe");
    expect(pro45Err.error.details.options.trimTimeframe.available).toBe(true);
    expect(pro45Err.error.details.options.trimTimeframe.maxAffordableMinutes).toBe(10);
    expect(pro45Err.error.details.options.trimTimeframe.suggestedEndSec).toBe(600);

    // 3. Consume remaining 10 min (0 min left), then attempt 40-min video -> recommends top_up ($12 < $149 Agency)
    const { projectId: p10 } = await uploadSourceWithDuration(
      harness,
      owner.headers,
      "burn-10",
      10 * 60
    );
    const burnRes = await harness.instance.app.request(`/api/projects/${p10}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({})
    });
    expect(burnRes.status).toBe(201);
    expect(
      (await harness.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes
    ).toBe(0);

    const { projectId: p40 } = await uploadSourceWithDuration(
      harness,
      owner.headers,
      "need-40",
      40 * 60
    );
    const pro40Fail = await harness.instance.app.request(`/api/projects/${p40}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({})
    });
    expect(pro40Fail.status).toBe(402);
    const pro40Err = (await pro40Fail.json()) as {
      error: {
        code: string;
        details: {
          options: {
            recommendedOption: string;
            trimTimeframe: { available: boolean };
            topUp: { available: boolean; packCode: string; priceCents: number };
            upgrade: { available: boolean; targetPlan: string };
          };
        };
      };
    };
    expect(pro40Err.error.code).toBe("OUT_OF_MINUTES");
    expect(pro40Err.error.details.options.trimTimeframe.available).toBe(false);
    expect(pro40Err.error.details.options.topUp.available).toBe(true);
    expect(pro40Err.error.details.options.topUp.packCode).toBe("topup_60");
    expect(pro40Err.error.details.options.topUp.priceCents).toBe(1200);
    expect(pro40Err.error.details.options.recommendedOption).toBe("top_up");

    // 4. Pro with 0 min remaining needing 700 min (> largest 600m top-up pack) -> recommends upgrade to Agency ($149 for 3000 min)
    const { projectId: p700 } = await uploadSourceWithDuration(
      harness,
      owner.headers,
      "need-700",
      700 * 60
    );
    const pro700Fail = await harness.instance.app.request(`/api/projects/${p700}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json", ...owner.headers },
      body: JSON.stringify({})
    });
    expect(pro700Fail.status).toBe(402);
    const pro700Err = (await pro700Fail.json()) as {
      error: {
        details: {
          options: {
            recommendedOption: string;
            upgrade: { targetPlan: string };
          };
        };
      };
    };
    expect(pro700Err.error.details.options.recommendedOption).toBe("upgrade");
    expect(pro700Err.error.details.options.upgrade.targetPlan).toBe("agency");
    expect(
      (await harness.instance.services.ledger.getBalanceSummary(owner.userId)).remainingMinutes
    ).toBe(0);
  });
});
