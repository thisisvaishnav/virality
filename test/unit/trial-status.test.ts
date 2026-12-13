import { describe, expect, it } from "vitest";
import { buildTrialStatus } from "../../src/server/services/trial-status.js";
import { PLANS } from "../../src/shared/plans.js";

const at = Date.parse("2026-12-13T12:00:00Z");
const expiry = "2026-12-13T12:00:00Z";

describe("trial status contract", () => {
  it("reports trial limits from the plan and eligibility before an attempt", () => {
    const status = buildTrialStatus({
      plan: "free_trial", attemptUsedAt: null, trialExpiresAt: null, ineligible: false, nowMs: at
    });
    expect(status).toMatchObject({
      isExpired: false, hasUsedAttempt: false, remainingHours: null,
      maxSourceMinutes: PLANS.free_trial.trialMaxSourceMinutes,
      maxClipsPerRun: PLANS.free_trial.maxClipsPerRun,
      retentionHours: PLANS.free_trial.trialRetentionHours,
      capabilities: { canAnalyze: true, canRender: true, canDownload: true, canDirectPublish: false }
    });
  });

  it("keeps editing available on a used trial until the exact expiry boundary", () => {
    const input = {
      plan: "free_trial",
      attemptUsedAt: "2026-12-12T12:00:00Z",
      trialExpiresAt: expiry,
      ineligible: false
    } as const;
    expect(buildTrialStatus({ ...input, nowMs: at - 1 })).toMatchObject({
      hasUsedAttempt: true, isExpired: false, remainingHours: 1,
      capabilities: { canAnalyze: false, canRender: true, canEditBasic: true }
    });
    expect(buildTrialStatus({ ...input, nowMs: at })).toMatchObject({
      hasUsedAttempt: true, isExpired: true, remainingHours: 0,
      capabilities: { canAnalyze: false, canRender: false, canEditBasic: false }
    });
  });

  it("blocks analysis for an ineligible unused trial", () => {
    expect(buildTrialStatus({
      plan: "free_trial", attemptUsedAt: null, trialExpiresAt: null, ineligible: true, nowMs: at
    })).toMatchObject({ trialIneligible: true, capabilities: { canAnalyze: false } });
  });

  it.each(["pro", "agency"] as const)("keeps the %s capability and retention contract", plan => {
    expect(buildTrialStatus({ plan })).toMatchObject({
      isTrialUser: false, trialIneligible: false, remainingHours: null,
      maxSourceMinutes: PLANS[plan].monthlyMinutes, maxClipsPerRun: PLANS[plan].maxClipsPerRun,
      retentionHours: 2160,
      capabilities: { canAnalyze: true, canEditAdvanced: true, canExport1080p: true, canDirectPublish: true }
    });
  });
});
