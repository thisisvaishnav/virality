import { expect, it } from "vitest";
import { youtubeSourceEmbedUrl } from "../../src/client/lib/youtube-source-preview.js";

it("uses the official source player at the selected moment boundaries", () => {
  const url = new URL(youtubeSourceEmbedUrl("8A-6NoJbsFg", 120.25, 149.5)!);
  expect(url.origin).toBe("https://www.youtube-nocookie.com");
  expect(url.pathname).toBe("/embed/8A-6NoJbsFg");
  expect(url.searchParams.get("start")).toBe("120");
  expect(url.searchParams.get("end")).toBe("150");
});

it("rejects arbitrary frame destinations and invalid ranges", () => {
  expect(youtubeSourceEmbedUrl("https://example.com", 0, 10)).toBeNull();
  expect(youtubeSourceEmbedUrl("8A-6NoJbsFg", 10, 9)).toBeNull();
});
