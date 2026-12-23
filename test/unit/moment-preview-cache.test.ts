import { expect, it } from "vitest";
import { MomentPreviewCache } from "../../src/client/lib/moment-preview-cache.js";

it("reuses only an exact preview key, evicts least recently used media and expires entries", () => {
  let now = 0;
  const cache = new MomentPreviewCache(8, 1000, () => now);
  const first = new Blob(["1234"]);
  cache.put("moment:0:10", first);
  cache.put("other:0:10", new Blob(["abcd"]));
  expect(cache.get("moment:0:11")).toBeUndefined();
  expect(cache.get("moment:0:10")).toBe(first);
  cache.put("third", new Blob(["efgh"]));
  expect(cache.get("other:0:10")).toBeUndefined();
  expect(cache.get("moment:0:10")).toBe(first);
  now = 1000;
  expect(cache.get("moment:0:10")).toBeUndefined();
  expect(cache.get("third")).toBeUndefined();
});

it("does not keep oversized media and can discard a corrupt result or close the session", () => {
  const cache = new MomentPreviewCache(4);
  cache.put("too-large", new Blob(["12345"]));
  expect(cache.get("too-large")).toBeUndefined();
  cache.put("bad", new Blob(["1234"]));
  cache.delete("bad");
  expect(cache.get("bad")).toBeUndefined();
  cache.put("good", new Blob(["12"]));
  cache.clear();
  expect(cache.get("good")).toBeUndefined();
});
