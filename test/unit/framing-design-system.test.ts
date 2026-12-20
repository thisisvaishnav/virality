import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FramingSetupPanel } from "../../src/client/components/framing/FramingSetupPanel.js";
import { defaultEditableFramingTemplate } from "../../src/shared/framing.js";

describe("Configure framing studio shared controls", () => {
  it("renders shared Switches and selected buttons without changing controls or test IDs", () => {
    const markup = renderToStaticMarkup(createElement(FramingSetupPanel, {
      source: null, aspectRatio: "9:16", framingTemplate: defaultEditableFramingTemplate(),
      captionEnabled: true, captionStyle: "clean_minimal", bannerEnabled: false,
      fontFamily: "Geist", primaryColor: "#fff", accentColor: "#b8f842",
      onChangeFraming: () => {}, onChangeCaptionEnabled: () => {},
      onChangeCaptionStyle: () => {}, onChangeBannerEnabled: () => {}
    }));

    expect(markup.match(/class="sv-switch-input"/g)).toHaveLength(3);
    expect(markup).toMatch(/disabled="" data-testid="framing-banner-toggle"/);
    expect(markup).toMatch(/skeuo-pill-tab-active sv-framing-format-card" aria-pressed="true" data-testid="framing-layout-single-btn"/);
    expect(markup).toMatch(/skeuo-pill-tab-active sv-framing-caption-tile" data-style="clean_minimal"/);
    expect(markup).not.toContain("sv-cfg-switch");
  });
});
