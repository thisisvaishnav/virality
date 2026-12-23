import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Browser } from "playwright-core";
import { makeNodeMediaAdapters } from "../../src/server/adapters/node-real-media.js";
import { NodeYouTubeMetadataAdapter } from "../../src/server/adapters/node-youtube-import.js";
import { FileSourceMediaStorage } from "../../src/server/adapters/node-source-media.js";
import { createYouTubeCliFixture } from "../helpers/youtube-cli-fixture.js";
import { openCompletedClips, signupAndVerifyOwner, startE2eServer } from "./harness.js";

export async function runYouTubeImportE2e(browser: Browser): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "youtube-browser-flow-"));
  const fixture = await createYouTubeCliFixture(root, 30);
  const server = await startE2eServer({ env: { NODE_ENV: "test" } }, pg => {
    const storage = new FileSourceMediaStorage(join(root, "objects"));
    return makeNodeMediaAdapters(pg, {
      rootDir: join(root, "objects"), renderScratchRoot: join(root, "renders"),
      youtubeMetadata: new NodeYouTubeMetadataAdapter({ binary: fixture.binary, storage, tempRoot: root }),
      speechToText: { transcribe: async () => [
        { startSec: 2, endSec: 10, text: "The problem was we could not fit a full video on disk." },
        { startSec: 10, endSec: 22, text: "Instead, we used three small clips, which reduced transfer by 90% and saved time for every creator." }
      ] }
    }).overrides;
  });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  try {
    await signupAndVerifyOwner(page, server.baseUrl, "youtube.browser@example.com");
    await page.goto(server.baseUrl);
    await page.getByPlaceholder("Paste a YouTube link").first().fill("https://youtu.be/BaW_jenozKc");
    await page.getByRole("button", { name: "Continue", exact: true }).first().click();
    await page.waitForURL("**/dashboard/configure**");
    await page.getByRole("button", { name: "Load YouTube video", exact: true }).click();
    await page.getByTestId("loaded-source-card").waitFor();
    await page.getByTestId("framing-reference-image").waitFor();
    await page.waitForFunction(() => {
      const image = document.querySelector<HTMLImageElement>('[data-testid="framing-reference-image"]');
      return Boolean(image?.complete && image.naturalWidth > 0);
    });
    let previewRequests = 0;
    page.on("request", request => { if (new URL(request.url()).pathname.endsWith("/framing-preview")) previewRequests++; });
    await page.getByLabel("Preview start (sec)").fill("5");
    const playable = page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/framing-preview"));
    await page.getByTestId("configure-play-framed-preview").click();
    assert.equal((await playable).status(), 200);
    await page.getByRole("button", { name: "Frame this moment", exact: true }).waitFor();
    await page.locator('button:has-text("Frame this moment"):enabled').click();
    await page.getByTestId("framing-layout-stacked-btn").click();
    const topCamera = page.getByTestId("framing-box-cam2");
    await topCamera.waitFor();
    const oldLeft = await topCamera.evaluate(element => element.style.left);
    await topCamera.press("ArrowLeft");
    assert.notEqual(await topCamera.evaluate(element => element.style.left), oldLeft);
    const canvas = page.getByTestId("moment-preview-canvas");
    assert.equal(await canvas.getAttribute("width"), "540");
    assert.equal(await canvas.getAttribute("height"), "960");
    assert.equal(previewRequests, 1, "Changing camera framing must not re-acquire the excerpt");
    await page.getByTestId("configure-quick-count-3").click();
    await page.getByTestId("generate-clips-btn").click();
    await openCompletedClips(page);
    await page.getByTestId("moment-ranked-list").waitFor();
    await page.getByLabel("Top N:").fill("1");
    await page.getByTestId("generate-top-n-btn").click();
    await page.locator('[data-clip-status="ready"]').first().waitFor({ timeout: 90_000 });
    const downloadReady = page.waitForEvent("download");
    await page.locator('[data-testid^="download-clip-btn-"]').first().click();
    const download = await downloadReady;
    const output = join(root, "browser-export.mp4");
    await download.saveAs(output);
    assert.equal(await download.failure(), null);
    assert.match(download.suggestedFilename(), /\.mp4$/);
    const { stdout } = await promisify(execFile)("ffprobe", ["-v", "error", "-show_entries",
      "stream=codec_type,width,height:format=duration", "-of", "json", output]);
    const media = JSON.parse(stdout);
    assert.ok(media.streams.some((s: { codec_type: string; width?: number; height?: number }) =>
      s.codec_type === "video" && s.width === 720 && s.height === 1280));
    assert.ok(media.streams.some((s: { codec_type: string }) => s.codec_type === "audio"));
    assert.ok(Number(media.format.duration) >= 15);
    console.log(JSON.stringify({ case: "youtube_browser_import_export", duration: media.format.duration,
      video: "720x1280", audio: true, downloaded: true }));
  } finally {
    await context.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
}
