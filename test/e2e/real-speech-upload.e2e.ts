import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Browser } from "playwright-core";
import { YOUTUBE_CLIPPING_UNAVAILABLE_MESSAGE } from "../../src/shared/media-availability.js";
import { createLocalSpeechToText, LocalWhisperAdapter } from "../../src/server/adapters/node-whisper.js";
import { createPgClient } from "../../src/server/db/pg-client.js";
import { makeNodeMediaAdapters } from "../../src/server/adapters/node-real-media.js";
import { getBearerHeaders, openCompletedClips, signupAndVerifyOwner, startE2eServer } from "./harness.js";

const exec = promisify(execFile);
const processLimits = { timeout: 30_000, maxBuffer: 1024 * 1024 };

export async function runRealSpeechUploadE2e(browser: Browser): Promise<void> {
  const sample = process.env.VIRALITY_STT_SAMPLE;
  if (!sample) throw new Error("Set VIRALITY_STT_SAMPLE to a local MP4.");
  const staging = process.env.VIRALITY_ISOLATED_STAGING === "1";
  const root = await mkdtemp(join(staging ? process.env.VIRALITY_STAGING_DATA_DIR ?? tmpdir() : tmpdir(), "virality-real-speech-e2e-"));
  try {
    const original = process.env.VIRALITY_E2E_ORIGINAL_FILE;
    const upload = original ?? join(root, "speaking-sample.mp4");
    // Re-encode locally to stay below the product's real 50 MiB upload cap.
    if (!original) await exec("ffmpeg", [
      "-v", "error", "-nostdin", "-protocol_whitelist", "file", "-f", "mov", "-i", sample,
      "-t", "90", "-map", "0:v:0", "-map", "0:a:0", "-vf", "scale=-2:360",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "27", "-threads", "2", "-c:a", "aac", upload
    ], { ...processLimits, timeout: 60_000 });
    const statuses: string[] = [];
    const speechToText = await createLocalSpeechToText(process.env, (status) => statuses.push(status));
    assert.ok(speechToText instanceof LocalWhisperAdapter, statuses.join("\n"));
    const mediaDirectory = join(root, "private-media");
    const server = staging
      ? await (await import("./isolated-native-staging.js")).startIsolatedNativeStaging(mediaDirectory)
      : await startE2eServer({}, (pg) => makeNodeMediaAdapters(pg, {
          rootDir: mediaDirectory, speechToText,
          allow8k: process.env.VIRALITY_ENABLE_8K === "1",
          ...(original ? { originalUploadMaxBytes: 512 * 1024 ** 2 } : {})
        }).overrides);

    try {
      const fixtureTLS = staging && Boolean(process.env.VIRALITY_HOSTED_TEST_TLS_CERT);
      const context = await browser.newContext({ acceptDownloads: true, ignoreHTTPSErrors: fixtureTLS });
      try {
        const sameOrigin = server.baseUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        // Do not intercept the giant same-origin request: Playwright's CDP
        // interception can deserialize a second copy of the entire upload.
        await context.route(new RegExp(`^(?!${sameOrigin}/)https?://`), (route) => route.abort());
        const page = await context.newPage();
        await signupAndVerifyOwner(page, server.baseUrl, "real.speech@example.com");
        const config = await page.request.get(server.baseUrl + "/api/public/config");
        const { mediaGenerationAvailable, youtubeGenerationAvailable, providerAvailability } = await config.json();
        assert.deepEqual({ mediaGenerationAvailable, youtubeGenerationAvailable, providerAvailability }, {
          mediaGenerationAvailable: true,
          youtubeGenerationAvailable: false,
          providerAvailability: { billing: false, socialPublishing: false }
        });
        const blockedLink = await page.request.post(server.baseUrl + "/api/public/youtube-metadata", {
          data: { url: "https://www.youtube.com/watch?v=good_vid_003" }
        });
        assert.equal(blockedLink.status(), 503);
        assert.equal((await blockedLink.json()).error.code, "YOUTUBE_CLIPPING_UNAVAILABLE");
        await page.getByRole("link", { name: "Add video & configure" }).click();
        await page.waitForURL("**/dashboard/configure");
        await page.getByText(YOUTUBE_CLIPPING_UNAVAILABLE_MESSAGE, { exact: true }).waitFor();
        assert.equal(await page.getByRole("button", { name: "Load YouTube video" }).isEnabled(), false);
        assert.equal(await page.getByTestId("generate-clips-btn").isEnabled(), false);
        const uploadStart = performance.now();
        const originalResponse = original ? page.waitForResponse(response =>
          new URL(response.url()).pathname === "/api/sources/upload-original" &&
          response.request().method() === "POST", { timeout: 120_000 }) : undefined;
        await page.getByLabel("Upload video file").setInputFiles(upload);
        if (originalResponse) assert.equal((await originalResponse).status(), 201);
        await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });
        const uploadMs = performance.now() - uploadStart;
        if (original) {
          const entries = await readdir(mediaDirectory);
          assert.equal(entries.length, 1, "A single raw source must be retained.");
          const digestFile = async (file: string) => {
            const { createReadStream } = await import("node:fs");
            const hash = createHash("sha256");
            for await (const bytes of createReadStream(file)) hash.update(bytes);
            return hash.digest("hex");
          };
          assert.equal(await digestFile(join(mediaDirectory, entries[0]!)), await digestFile(upload));
        }
        await page.getByTestId("configure-more-options").locator("summary").click();
        await page.getByLabel("Clip duration").selectOption("custom");
        await page.getByLabel("Min clip duration (sec)").fill("15");
        await page.getByLabel("Max clip duration (sec)").fill("60");
        await page.getByLabel("Quality control").selectOption("more_volume");
        const analyzeStart = performance.now();
        await page.getByTestId("generate-clips-btn").click();
        await page.waitForURL("**/dashboard/jobs/**");
        await page.getByTestId("view-clips-btn").waitFor({ state: "visible", timeout: 90_000 });
        const analyzeMs = performance.now() - analyzeStart;
        await openCompletedClips(page);
        await page.getByTestId("moment-card-1").waitFor({ state: "visible" });
        const previewResponse = page.waitForResponse(r => new URL(r.url()).pathname.endsWith("/preview"));
        await page.getByRole("button", { name: "Preview moment", exact: true }).click();
        assert.equal((await previewResponse).status(), 200);
        await page.getByTestId("moment-preview-canvas").waitFor({ state: "visible" });
        assert.equal(await page.getByTestId("moment-preview-canvas").getAttribute("width"), "540");
        assert.equal(await page.getByTestId("moment-preview-canvas").getAttribute("height"), "960");
        await page.getByLabel("Top N:").fill("1");
        const renderStart = performance.now();
        await page.getByTestId("generate-top-n-btn").click();
        const ready = page.locator('[data-testid^="clip-card-"][data-clip-status="ready"]');
        await ready.waitFor({ state: "visible", timeout: 60_000 });
        if (original) {
          process.stdout.write(JSON.stringify({
            originalIntakeMs: uploadMs, discoveryMs: analyzeMs, firstReadyMs: performance.now() - renderStart
          }) + "\n");
        }
        const link = ready.getByRole("link", { name: "Download clip" });
        const path = await link.getAttribute("href");
        assert.ok(path);
        const capPath = server.baseUrl + path.replace(/\/download$/, "/captions.vtt");
        const captions = async () => {
          const response = await page.request.get(capPath, { headers: await getBearerHeaders(page) });
          assert.equal(response.status(), 200);
          return response.text();
        };
        const initial = await captions();
        assert.match(initial, /^WEBVTT\n\n00:00:00\.000 --> /);
        assert.match(initial, /[a-z]{3} [a-z]{3}/i);

        await ready.locator('[data-testid^="edit-clip-btn-"]').click();
        const startField = page.getByLabel("Trim start (sec)");
        const endField = page.getByLabel("Trim end (sec)");
        const oldStart = Number(await startField.inputValue());
        const oldEnd = Number(await endField.inputValue());
        assert.ok(oldEnd - oldStart >= 15 && oldEnd - oldStart <= 60);
        const newStart = oldStart + 0.125;
        const newEnd = oldEnd - 0.125;
        await startField.fill(newStart.toFixed(3));
        await endField.fill(newEnd.toFixed(3));
        await page.getByTestId("save-clip-edits-btn").click();
        await page.getByTestId("clip-editor-saved-banner").waitFor({ timeout: 60_000 });
        const edited = await captions();
        assert.notEqual(edited, initial, "Trimming should change the clip-relative VTT.");
        assert.match(edited, /^WEBVTT\n\n00:00:00\.000 --> /);
        const firstEnd = /^WEBVTT\n\n00:00:(\d+\.\d+) --> 00:00:(\d+\.\d+)/.exec(initial);
        const editedEnd = /^WEBVTT\n\n00:00:(\d+\.\d+) --> 00:00:(\d+\.\d+)/.exec(edited);
        assert.ok(firstEnd && editedEnd);
        assert.ok(Math.abs(Number(firstEnd[2]) - Number(editedEnd[2]) - 0.125) < 0.002);

        await page.getByRole("button", { name: "Close editor" }).click();
        const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
        const mp4 = join(root, "rendered.mp4");
        await download.saveAs(mp4);
        await exec("ffmpeg", [
          "-v", "error", "-xerror", "-nostdin", "-i", mp4,
          "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"
        ], processLimits);
        const { stdout } = await exec("ffprobe", [
          "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", mp4
        ], processLimits);
        assert.ok(Math.abs(Number(stdout) - (newEnd - newStart)) < 0.25);
        await page.reload();
        await ready.waitFor({ state: "visible" });
        assert.equal(await captions(), edited, "Reopening an existing uploaded project preserves edited captions.");
        assert.equal(await page.getByTestId("moment-preview-video").count(), 0,
          "Reopening a project must not fetch any video until preview is requested.");
        if ("restart" in server) {
          const digest = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex");
          const before = digest(await readFile(mp4));
          await server.restart();
          await page.reload({ waitUntil: "networkidle" });
          await ready.waitFor({ state: "visible" });
          assert.equal(await captions(), edited, "Edited captions survived the actual Node process restart.");
          const [again] = await Promise.all([page.waitForEvent("download"), link.click()]);
          const persisted = join(root, "after-restart.mp4");
          await again.saveAs(persisted);
          assert.equal(digest(await readFile(persisted)), before, "The downloaded MP4 is byte-identical after restart.");
          const denied = await browser.newContext({ ignoreHTTPSErrors: fixtureTLS });
          try {
            await denied.route("**/*", (route) => new URL(route.request().url()).origin === server.baseUrl
              ? route.continue() : route.abort());
            const response = await denied.request.get(server.baseUrl + path, { maxRedirects: 0 });
            assert.equal(response.status(), 401, "Signed-out users must not be able to fetch the clip.");
            const other = await denied.newPage();
            await signupAndVerifyOwner(other, server.baseUrl, "other.staging@example.com");
            const forbidden = await other.request.get(server.baseUrl + path, { headers: await getBearerHeaders(other) });
            assert.ok([403, 404].includes(forbidden.status()), "Other accounts must not be able to fetch the clip.");
          } finally {
            await denied.close();
          }

          const clipId = /\/clips\/([a-f0-9-]+)\/download$/.exec(path)?.[1];
          assert.ok(clipId, "A persisted clip URL must contain its clip ID.");
          await server.restart(clipId);
          await page.reload({ waitUntil: "networkidle" });
          await ready.waitFor({ state: "visible" });
          assert.equal(await captions(), edited, "Interrupted render was recovered from the persistent source.");

          await ready.locator('[data-testid^="edit-clip-btn-"]').click();
          await startField.fill((newStart + 0.125).toFixed(3));
          await page.getByTestId("save-clip-edits-btn").click();
          await page.getByTestId("clip-editor-saved-banner").waitFor({ timeout: 60_000 });
          assert.notEqual(await captions(), edited, "The retained source must still render after restart.");
          process.stdout.write("Staging worker restarted; persistence, re-render and access checks passed.\n");
        }
        if (process.env.VIRALITY_E2E_4K_EXPORT === "1") {
          const databaseUrl = process.env.TEST_DATABASE_URL;
          assert.ok(staging && original && databaseUrl, "4K browser proof requires the isolated staging fixture.");
          const target = new URL(databaseUrl);
          assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) &&
            target.pathname.endsWith("_staging_test"), "Use only a disposable local staging database.");
          const db = createPgClient(databaseUrl);
          try {
            const rows = await db`UPDATE accounts SET plan = 'pro' WHERE owner_email = 'real.speech@example.com' RETURNING id`;
            assert.equal(rows.length, 1);
          } finally {
            await db.end();
          }
          await page.reload({ waitUntil: "networkidle" });
          const export4k = page.getByRole("button", { name: "Export current moment in 4K" });
          await export4k.waitFor({ state: "visible" });
          const started = performance.now();
          await export4k.click();
          const ready4k = ready.filter({ hasText: "2160p" });
          await ready4k.waitFor({ state: "visible", timeout: 125_000 });
          const [uhd] = await Promise.all([
            page.waitForEvent("download"),
            ready4k.getByRole("link", { name: "Download clip" }).click()
          ]);
          const uhdf = join(root, "browser-4k-export.mp4");
          await uhd.saveAs(uhdf);
          const evidence = await exec("ffprobe", [
            "-v", "error", "-show_entries", "stream=codec_name,width,height:format=duration", "-of", "json", uhdf
          ], processLimits);
          const parsed = JSON.parse(evidence.stdout);
          assert.ok(parsed.streams.some((stream: {codec_name?: string; width?: number; height?: number}) =>
            stream.codec_name === "h264" && stream.width === 2160 && stream.height === 3840));
          await exec("ffmpeg", ["-v", "error", "-xerror", "-i", uhdf, "-map", "0:v", "-map", "0:a", "-f", "null", "-"], {
            ...processLimits, timeout: 60_000
          });
          assert.equal((await page.request.get(server.baseUrl + path, { headers: await getBearerHeaders(page) })).status(), 200);
          process.stdout.write(JSON.stringify({ browser4kVerifiedMs: performance.now() - started, media: parsed }) + "\n");
        }
      } finally {
        await context.close();
      }
    } finally {
      await server.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
