import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";

describe("Node browser media assets", () => {
  it("serves MP4 and WebP with their media types and supports video byte ranges", async () => {
    const root = await mkdtemp(join(tmpdir(), "virality-local-assets-"));
    await mkdir(join(root, "assets"));
    await writeFile(join(root, "assets", "loop.mp4"), Buffer.from([0, 1, 2, 3, 4, 5]));
    await writeFile(join(root, "assets", "poster.webp"), Buffer.from([1]));
    const instance = createApp({ clientDistDir: root, env: { NODE_ENV: "test" } });
    try {
      const image = await instance.app.request("/assets/poster.webp");
      expect(image.headers.get("content-type")).toBe("image/webp");
      const whole = await instance.app.request("/assets/loop.mp4");
      expect(whole.headers.get("content-type")).toBe("video/mp4");
      expect(whole.headers.get("accept-ranges")).toBe("bytes");
      expect(new Uint8Array(await whole.arrayBuffer())).toEqual(new Uint8Array([0,1,2,3,4,5]));
      const partial = await instance.app.request("/assets/loop.mp4", { headers: { range: "bytes=2-4" } });
      expect(partial.status).toBe(206);
      expect(partial.headers.get("content-range")).toBe("bytes 2-4/6");
      expect(new Uint8Array(await partial.arrayBuffer())).toEqual(new Uint8Array([2,3,4]));
      const invalid = await instance.app.request("/assets/loop.mp4", { headers: { range: "bytes=100-" } });
      expect(invalid.status).toBe(416);
      expect(invalid.headers.get("content-range")).toBe("bytes */6");
    } finally {
      instance.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
