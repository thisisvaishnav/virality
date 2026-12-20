import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeroSection } from "../../src/client/components/landing/HeroSection.js";
import { FeaturesSection } from "../../src/client/components/landing/FeaturesSection.js";
import { DistributionSection } from "../../src/client/components/landing/DistributionSection.js";

describe("landing podcast visuals", () => {
  it("shows a podcast source and creator examples without surfing copy", () => {
    const markup = [HeroSection, FeaturesSection, DistributionSection]
      .map((component) => renderToStaticMarkup(createElement(component)))
      .join("");

    expect(markup).toContain("podcast recording");
    expect(markup).toContain("IShowSpeed");
    expect(markup).toContain("Call Her Daddy");
    expect(markup).toContain("not affiliated");
    expect(markup).not.toMatch(/surfer|surfing|the wave|swell|barrel/i);
  });
});
