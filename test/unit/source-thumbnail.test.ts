import { describe, expect, it } from "vitest";
import { getSourceThumbnail } from "../../src/client/lib/source-thumbnail.js";

const source = {
  kind: "youtube",
  youtubeUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLexample",
  youtubeVideoId: "jNQXAC9IVRw",
  thumbnailUrl: "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg",
  status: "ready",
  isExpired: false
} as const;

describe("source artwork", () => {
  it("uses the submitted video ID, never a mismatched saved thumbnail", () => {
    expect(getSourceThumbnail(source)).toBe("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
    expect(getSourceThumbnail({...source, youtubeUrl: "https://youtu.be/jNQXAC9IVRw?t=2"}))
      .toBe("https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg");
    expect(getSourceThumbnail({...source, youtubeUrl: "https://www.youtube.com/shorts/dQw4w9WgXcQ"}))
      .toBe("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
  });

  it("omits the image for an invalid, deleted, expired or unthumbnailed upload", () => {
    expect(getSourceThumbnail({...source, youtubeUrl: "https://example.org/watch?v=dQw4w9WgXcQ"})).toBeNull();
    expect(getSourceThumbnail({...source, status: "deleted"})).toBeNull();
    expect(getSourceThumbnail({...source, isExpired: true})).toBeNull();
    expect(getSourceThumbnail({...source, kind: "upload", youtubeUrl: null, thumbnailUrl: null})).toBeNull();
  });
});
