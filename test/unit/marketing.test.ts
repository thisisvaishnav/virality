import { describe, it, expect } from "vitest";
import {
  buildTrustRowText,
  formatDuration,
  formatPriceFromCents,
  getVisibleFaqItems
} from "../../src/shared/marketing.js";

describe("Marketing domain helpers", () => {
  it("formats video durations and plan prices deterministically", () => {
    expect(formatDuration(480)).toBe("8:00");
    expect(formatDuration(2700)).toBe("45:00");
    expect(formatDuration(3665)).toBe("1:01:05");

    expect(formatPriceFromCents(0)).toBe("$0");
    expect(formatPriceFromCents(3900)).toBe("$39");
    expect(formatPriceFromCents(3120)).toBe("$31.20");
    expect(formatPriceFromCents(11920)).toBe("$119.20");
  });

  it("gates no-training claims in trust row and FAQ behind verification flag", () => {
    expect(
      buildTrustRowText({
        noModelTraining: true,
        deleteAnytime: true,
        noCardRequired: true
      })
    ).toBe("Never used for training · Delete anytime · No card required");

    expect(
      buildTrustRowText({
        noModelTraining: false,
        deleteAnytime: true,
        noCardRequired: true
      })
    ).toBe("Delete anytime · No card required");

    const verifiedFaq = getVisibleFaqItems(true);
    const unverifiedFaq = getVisibleFaqItems(false);
    expect(verifiedFaq.length).toBeGreaterThan(unverifiedFaq.length);
    expect(unverifiedFaq.some((item) => item.requiresNoTrainingVerification)).toBe(false);
  });
});
