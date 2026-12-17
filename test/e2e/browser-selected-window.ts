import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { NodeClipRenderAdapter } from "../../src/server/adapters/node-clip-render.js";
import { makeNodeMediaAdapters } from "../../src/server/adapters/node-real-media.js";
import { signupAndVerifyOwner, startE2eServer } from "./harness.js";

const directory = await mkdtemp(join(tmpdir(), "virality-browser-window-"));
const source = join(directory, "source.mp4");
const received = join(directory, "received.mp4");
const start = 88, end = 120;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"]
});
let uploadCount = 0;
const server = await createServer({
  configFile: false,
  server: { host: "127.0.0.1", port: 0 },
  plugins: [{ name: "selected-window-test", configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url === "/capture-window" && request.method === "POST") {
        const chunks: Buffer[] = [];
        let size = 0;
        request.on("data", (chunk: Buffer) => {
          size += chunk.byteLength;
          if (size > 50 * 1024 ** 2) request.destroy();
          else chunks.push(chunk);
        });
        request.on("end", () => {
          uploadCount++;
          void writeFile(received, Buffer.concat(chunks)).then(() => response.end("OK"), error => response.writeHead(500).end(String(error)));
        });
      } else if (request.url === "/exercise-window") {
        response.setHeader("Content-Type", "text/html");
        response.end('<input type="file"><p role="status"></p>');
      } else {
        next();
      }
    });
  } }]
});

try {
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=5:duration=128",
    "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000:duration=128",
    "-vf", "drawbox=x=0:y=0:w=4:h=4:color=red:t=fill:enable='lt(t,88)'",
    "-c:v", "libx264", "-preset", "ultrafast", "-g", "5", "-threads", "2",
    "-c:a", "aac", "-movflags", "+faststart", source
  ]);
  await server.listen();
  const address = server.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const page = await browser.newPage();
  assert.equal((await page.goto(`http://127.0.0.1:${address.port}/exercise-window`))?.status(), 200);
  await page.locator('input[type="file"]').setInputFiles(source);
  const result = await page.evaluate(async ({ start, end }) => {
    const moduleUrl = "/src/client/lib/local-video-window.ts";
    const { prepareVideoWindow } = await import(moduleUrl) as typeof import("../../src/client/lib/local-video-window.js");
    const file = document.querySelector<HTMLInputElement>("input")!.files![0]!;
    let invalidRejected = false;
    try { await prepareVideoWindow(file, "200", "230"); } catch { invalidRejected = true; }
    const segment = await prepareVideoWindow(file, String(start), String(end));
    const response = await fetch("/capture-window", { method: "POST", body: segment });
    return { invalidRejected, ok: response.ok, segmentBytes: segment.size, originalBytes: file.size };
  }, { start, end });
  assert.equal(result.invalidRejected, true);
  assert.ok(result.ok);
  assert.equal(uploadCount, 1);
  assert.equal((await stat(received)).size, result.segmentBytes);
  assert.ok(result.segmentBytes < result.originalBytes);

  const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_format", "-show_streams", "-of", "json", received], { encoding: "utf8" }));
  assert.ok(Math.abs(Number(probe.format.duration) - (end - start)) < 0.25);
  assert.ok(probe.streams.some((s: { width?: number; height?: number }) => s.width === 1920 && s.height === 1080));
  assert.ok(probe.streams.some((s: { codec_type: string }) => s.codec_type === "audio"));
  const frame = (path: string, offset: number) => execFileSync("ffmpeg", [
    "-v", "error", "-ss", String(offset), "-i", path,
    "-frames:v", "1", "-vf", "crop=2:2:0:0,scale=1:1,format=rgb24", "-f", "rawvideo", "-"
  ]);
  const colorDistance = (a: Buffer, b: Buffer) => a.reduce((sum, channel, i) => sum + Math.abs(channel - b[i]!), 0);
  assert.ok(colorDistance(frame(source, start), frame(received, 0)) < 20, "First frame matches selected original timestamp.");
  assert.ok(colorDistance(frame(source, 0), frame(received, 0)) > 100, "Output skips the preceding red footage.");
  execFileSync("ffmpeg", ["-v", "error", "-xerror", "-i", received, "-f", "null", "-"]);
  const rendered = await new NodeClipRenderAdapter({
    resolveSource: async () => ({ path: received, durationSec: Number(probe.format.duration), inputFormat: "mov" }),
    ffmpegThreads: 2
  }).renderClip({
    clipId: "browser-window-proof", sourceId: "bounded-source", title: "Window proof", startSec: 0, endSec: 30,
    aspectRatio: "16:9", resolution: "1080p", watermarked: false, captionCues: [], cropOffsetX: 0
  });
  assert.ok(rendered.ok, rendered.ok ? undefined : rendered.reason);
  const exportPath = join(directory, "export.mp4");
  await writeFile(exportPath, rendered.mediaBytes);
  const final = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_format", "-show_streams", "-of", "json", exportPath], { encoding: "utf8" }));
  assert.ok(Math.abs(Number(final.format.duration) - 30) < 0.25);
  assert.ok(final.streams.some((s: { width?: number; height?: number; codec_name: string }) =>
    s.width === 1920 && s.height === 1080 && s.codec_name === "h264"));
  assert.ok(final.streams.some((s: { codec_type: string; codec_name: string }) => s.codec_type === "audio" && s.codec_name === "aac"));
  execFileSync("ffmpeg", ["-v", "error", "-xerror", "-i", exportPath, "-f", "null", "-"]);
  if (process.env.VIRALITY_BROWSER_WINDOW_PROOF_OUTPUT) {
    await writeFile(process.env.VIRALITY_BROWSER_WINDOW_PROOF_OUTPUT, rendered.mediaBytes, { flag: "wx" });
  }

  let appUploadVerified = false;
  if (process.env.TEST_DATABASE_URL) {
    const privateMedia = join(directory, "private-media");
    const app = await startE2eServer({}, pg => makeNodeMediaAdapters(pg, { rootDir: privateMedia }).overrides);
    try {
      const appPage = await browser.newPage();
      await signupAndVerifyOwner(appPage, app.baseUrl, "bounded-window@example.com");
      await appPage.getByRole("link", { name: "Add video & configure" }).click();
      await appPage.getByText("Upload only a time range", { exact: true }).click();
      await appPage.getByLabel("Original video for time range").setInputFiles(source);
      await appPage.getByLabel("Range start (seconds)").fill(String(start));
      await appPage.getByLabel("Range end (seconds)").fill(String(end));
      const [response] = await Promise.all([
        appPage.waitForResponse(r => new URL(r.url()).pathname === "/api/sources/upload" &&
          r.request().method() === "POST"),
        appPage.getByRole("button", { name: "Upload selected range" }).click()
      ]);
      assert.equal(response.status(), 201, await response.text());
      await appPage.getByTestId("loaded-source-card").waitFor();
      const entries = await readdir(privateMedia);
      assert.equal(entries.length, 1);
      assert.equal((await stat(join(privateMedia, entries[0]!))).size, result.segmentBytes);
      appUploadVerified = true;
      await appPage.close();
    } finally {
      await app.close();
    }
  }

  console.log(JSON.stringify({
    ...result, duration: probe.format.duration, exportedDuration: final.format.duration,
    exportBytes: rendered.mediaBytes.byteLength, width: 1920, height: 1080, uploads: uploadCount, appUploadVerified
  }));
} finally {
  await browser.close();
  await server.close();
  await rm(directory, { force: true, recursive: true });
}
