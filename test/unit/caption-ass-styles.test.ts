import { describe, expect, it } from "vitest";

import { asAss } from "../../src/server/adapters/node-clip-render.js";
import { CAPTION_STYLES } from "../../src/shared/types.js";

const SAMPLE_CUES = [
  { startSec: 0, endSec: 2, text: "No way bro" }
];

describe("asAss caption style parity", () => {
  it("produces distinct ASS styles for all 6 supported caption styles", () => {
    const scripts = new Map<string, string>();
    for (const style of CAPTION_STYLES) {
      const ass = asAss(SAMPLE_CUES, 1080, 1920, 10, false, {
        captionStyle: style.id,
        fontFamily: "Geist",
        primaryColor: "#ffffff",
        accentColor: "#c5fa52"
      });
      expect(ass).toContain("Style: Captions,");
      expect(ass).toContain("Dialogue: 0,");
      scripts.set(style.id, ass);
    }

    expect(new Set(scripts.values()).size).toBe(CAPTION_STYLES.length);
  });

  it("renders editorial_serif with serif font and cream primary color", () => {
    const ass = asAss(SAMPLE_CUES, 1080, 1920, 10, false, {
      captionStyle: "editorial_serif",
      fontFamily: "Geist",
      primaryColor: "#ffffff",
      accentColor: "#c5fa52"
    });
    expect(ass).toContain("Style: Captions,DejaVu Serif,");
    expect(ass).toContain("&H00DFF1FF");
  });

  it("renders cyan_outline with cyan primary color and uppercase cues", () => {
    const ass = asAss(SAMPLE_CUES, 1080, 1920, 10, false, {
      captionStyle: "cyan_outline",
      fontFamily: "Geist",
      primaryColor: "#ffffff",
      accentColor: "#c5fa52"
    });
    expect(ass).toContain("&H00FFF9C2");
    expect(ass).toContain("NO WAY BRO");
  });
});
