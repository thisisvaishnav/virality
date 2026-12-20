import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { makeNodeMediaAdapters } from "../../src/server/adapters/node-real-media.js";
import { signupAndVerifyOwner, startE2eServer } from "./harness.js";

export async function runClipLayoutE2e(browser: Browser): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "virality-clip-layout-"));
  const source = join(root, "source.mp4");
  try {
    execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "color=red:size=640x360:rate=15:duration=26",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=26",
      "-vf", "drawbox=x=320:y=0:w=320:h=360:color=blue:t=fill",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "2", "-c:a", "aac", source
    ]);
    const server = await startE2eServer({}, pg => ({
      ...makeNodeMediaAdapters(pg, { rootDir: join(root, "private") }).overrides,
      transcriptionScoring: {
        analyze: async () => ({
          cues: [{ startSec: 2, endSec: 5, text: "The captions are applied automatically." }],
          candidates: [{
            startSec: 1, endSec: 22, suggestedStartSec: null, suggestedEndSec: null,
            autoFixed: false, fixConfidence: "none", fixNote: null, summary: "Two colors", oneLineReason: "A test moment",
            weakTraitWarning: null, overallScore: 98, strengthLabel: "strong", isWeakerCandidate: false,
            hookScore: 98, retentionScore: 98, emotionScore: 98, clarityScore: 98, trendScore: 98,
            transcriptExcerpt: "The captions are applied automatically."
          }]
        })
      }
    }));
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 390, height: 844 } });
    try {
      const origin = new URL(server.baseUrl).origin;
      await context.route(/^https?:/, route => new URL(route.request().url()).origin === origin
        ? route.continue() : route.abort());
      const page = await context.newPage();
      await signupAndVerifyOwner(page, server.baseUrl, "clip.layout@example.com");
      await page.goto(server.baseUrl + "/dashboard/configure");
      const picker = page.getByTestId("configure-clip-layout");
      assert.equal(await picker.count(), 0, "Layout step should not precede the upload.");
      const upload = page.waitForResponse(r => r.url().endsWith("/api/sources/upload") && r.request().method() === "POST");
      await page.getByLabel("Upload video file").setInputFiles(source);
      assert.equal((await upload).status(), 201);
      const mode = picker.getByRole("radio", { name: "Top + bottom" });
      await mode.check();
      assert.equal(await picker.locator("video").count(), 0, "A still replaces the video player.");
      await picker.getByRole("button", { name: "Move top crop" }).press("ArrowRight");
      await picker.getByRole("button", { name: "Move bottom crop" }).press("Shift+ArrowLeft");
      const saves = page.waitForResponse(r => r.url().endsWith("/config") && r.request().method() === "PUT");
      await page.getByTestId("generate-clips-btn").click();
      const saved = await (await saves).json();
      assert.equal(saved.config.clipLayout.mode, "top-bottom");
      assert.ok(saved.config.clipLayout.top.x > 0 && saved.config.clipLayout.bottom.x < 0.5);
      await page.waitForURL("**/dashboard/projects/**");
      const ready = page.locator('[data-clip-status="ready"]').first();
      await ready.waitFor({ timeout: 60_000 });
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        ready.getByRole("link", { name: /download/i }).click()
      ]);
      const mp4 = join(root, "split.mp4");
      await download.saveAs(mp4);
      const probe = JSON.parse(execFileSync("ffprobe", [
        "-v", "error", "-show_entries", "stream=codec_type,width,height,codec_name", "-of", "json", mp4
      ], { encoding: "utf8" }));
      assert.deepEqual(probe.streams, [
        { codec_name: "h264", codec_type: "video", width: 720, height: 1280 },
        { codec_name: "aac", codec_type: "audio" }
      ]);
      for (const timestamp of ["0.3", "19"]) {
        const colorAt = (y: number) => execFileSync("ffmpeg", [
          "-v", "error", "-ss", timestamp, "-i", mp4, "-frames:v", "1",
          "-vf", `crop=8:8:220:${y},scale=1:1,format=rgb24`, "-f", "rawvideo", "-"
        ]);
        const [r, , b] = colorAt(230);
        const [rb, , bb] = colorAt(840);
        assert.ok(r! > b! + 60 && bb! > rb! + 60, "Fixed top and bottom match the independently selected source regions.");
      }
    } finally {
      await context.close();
      await server.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
