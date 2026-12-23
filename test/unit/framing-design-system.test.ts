import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FramingSetupPanel } from "../../src/client/components/framing/FramingSetupPanel.js";
import { defaultEditableFramingTemplate } from "../../src/shared/framing.js";
import type { SourceDto } from "../../src/shared/types.js";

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

  it("reuses camera controls with a local decoded reference, without requesting remote stills or tracking", () => {
    const markup = renderToStaticMarkup(createElement(FramingSetupPanel, {
      source: null, aspectRatio: "9:16", framingTemplate: defaultEditableFramingTemplate("stacked"),
      localReference: { sourceKey: "local-preview", frame: null },
      captionEnabled: false, captionStyle: "clean_minimal", bannerEnabled: false,
      fontFamily: "Geist", primaryColor: "#fff", accentColor: "#b8f842",
      onChangeFraming: () => {}, onChangeCaptionEnabled: () => {},
      onChangeCaptionStyle: () => {}, onChangeBannerEnabled: () => {}
    }));
    expect(markup).toMatch(/aria-pressed="true" data-testid="framing-layout-stacked-btn"/);
    expect(markup).toContain("Cam 1 (Bottom)");
    expect(markup).toContain("Cam 2 (Top)");
    expect(markup).toContain("Free resize");
    expect(markup).toContain("Waiting for a decoded source frame.");
    expect(markup).not.toContain("framing-seek-");
    expect(markup).not.toContain("framing-tracking-toggle");
  });

  it("offers playable framing inside the existing project configuration for a ready YouTube source", () => {
    const source: SourceDto = {
      id: "source", workspaceId: "workspace", userId: "owner", kind: "youtube", youtubeUrl: "https://youtu.be/BaW_jenozKc",
      youtubeVideoId: "BaW_jenozKc", title: "Podcast", thumbnailUrl: null, durationSec: 300, filePath: null, status: "ready",
      failureCode: null, failureReason: null, deletedAt: null, retentionExpiresAt: null, isExpired: false,
      remainingDays: null, remainingHours: null, createdAt: "2026-01-01T00:00:00Z"
    };
    const markup = renderToStaticMarkup(createElement(FramingSetupPanel, {
      source, projectPreview: { projectId: "project", startSec: 120 }, aspectRatio: "9:16",
      framingTemplate: defaultEditableFramingTemplate("stacked"), captionEnabled: true,
      captionStyle: "clean_minimal", bannerEnabled: false, fontFamily: "Geist", primaryColor: "#fff", accentColor: "#b8f842",
      onChangeFraming: () => {}, onChangeCaptionEnabled: () => {}, onChangeCaptionStyle: () => {}, onChangeBannerEnabled: () => {}
    }));
    expect(markup).toContain("configure-video-preview");
    expect(markup).toContain("Play framed preview");
    expect(markup).toContain("Play original");
    expect(markup).toContain("value=\"120\"");
    expect(markup).toContain("framing-layout-stacked-btn");
    expect(markup).toContain("framing-tracking-toggle");
  });
});
