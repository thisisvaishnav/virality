import { describe, expect, it } from "vitest";
import { parseStandaloneClipperResult } from "../../src/server/adapters/standalone-youtube-clipper.js";
import { SOURCE_UPLOAD_REQUIRED_MESSAGE } from "../../src/shared/youtube.js";

describe("standalone YouTube clipper queue contract", () => {
  it("asks for the original only for a typed source access error, without echoing the subprocess error", () => {
    expect(() => parseStandaloneClipperResult(JSON.stringify({
      ok: false, error: { code: "source_access_error", message: "sensitive remote output" }
    }), 1, 2160, 30)).toThrow(SOURCE_UPLOAD_REQUIRED_MESSAGE);
    expect(() => parseStandaloneClipperResult(JSON.stringify({
      ok: false, error: { code: "resolution_unavailable" }
    }), 1, 2160, 30)).not.toThrow(SOURCE_UPLOAD_REQUIRED_MESSAGE);
  });

  it("requires native dimensions, matching duration, and available audio", () => {
    const result = { width: 3840, height: 2160, duration: 30, audio_codec: "aac" };
    expect(parseStandaloneClipperResult(JSON.stringify({ ok: true, result }), 0, 2160, 30)).toBe(30);
    for (const patch of [{ width: 1920 }, { duration: 33 }, { audio_codec: null }]) {
      expect(() => parseStandaloneClipperResult(JSON.stringify({ ok: true, result: { ...result, ...patch } }),
        0, 2160, 30)).toThrow();
    }
  });
});
