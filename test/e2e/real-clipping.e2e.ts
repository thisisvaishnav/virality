import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { makeRustBenchPorts } from "./rust-bench-ports.js";
import { execFile } from "node:child_process";
import { openAsBlob } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Browser, Page } from "playwright-core";
import { createLocalSpeechToText, LocalWhisperAdapter } from "../../src/server/adapters/node-whisper.js";
import { makeNodeMediaAdapters } from "../../src/server/adapters/node-real-media.js";
import {
  getBearerHeaders,
  signupAndVerifyOwner,
  startE2eServer,
  upgradeToProViaApi
} from "./harness.js";

const exec = promisify(execFile);
const fixtureId = "RfFixtureA1";
const fixtureTitle = "Approved offline YouTube fixture";
const sourceDurationSec = 10;
const firstCue = "Why do most people never test their own clip workflow?";
const secondCue = "Here are three simple steps to actually fix that without paying for another editing tool.";
const processLimits = { timeout: 30_000, maxBuffer: 1024 * 1024 };

async function makeFixture(path: string, color: "red" | "blue", seconds = sourceDurationSec): Promise<void> {
  await exec("ffmpeg", [
    "-v", "error", "-nostdin",
    "-f", "lavfi", "-i", `color=c=${color}:s=320x180:r=24:d=${seconds}`,
    "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${seconds}`,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", path
  ], processLimits);
}

async function validatePlayableMedia(
  page: Page,
  path: string,
  flow: { height: number; color: "red" | "blue"; duration: number }
): Promise<void> {
  const { stdout } = await exec("ffprobe", [
    "-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height",
    "-of", "json", path
  ], processLimits);
  const report = JSON.parse(stdout) as {
    format: { duration: string };
    streams: Array<{ codec_type: string; codec_name: string; width?: number; height?: number }>;
  };
  const videoStream = report.streams.find((stream) => stream.codec_type === "video");
  assert.equal(videoStream?.codec_name, "h264");
  assert.equal(videoStream.height, flow.height);
  assert.equal(videoStream.width, flow.height * 9 / 16);
  assert.equal(report.streams.find((stream) => stream.codec_type === "audio")?.codec_name, "aac");
  assert.ok(Math.abs(Number(report.format.duration) - flow.duration) <= 0.2, "Export must match the requested segment.");

  // Decode both entire streams, not just the MP4 header.
  await exec("ffmpeg", [
    "-v", "error", "-xerror", "-nostdin", "-i", path,
    "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"
  ], processLimits);
  // Sample the center of the source image, away from the watermark and caption overlay.
  const { stdout: rgb } = await exec("ffmpeg", [
    "-v", "error", "-nostdin", "-ss", "2", "-i", path, "-frames:v", "1",
    "-vf", "crop=16:16:(iw-16)/2:(ih-16)/2,scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"
  ], { ...processLimits, encoding: "buffer" });
  assert.equal(rgb.length, 3);
  const channel = flow.color === "red" ? 0 : 2;
  assert.ok((rgb[channel] ?? 0) >= 180 && (rgb[1] ?? 255) < 60, "Export must contain the selected fixture.");
  assert.ok((rgb[2 - channel] ?? 255) < 60, "Wrong source pixels in downloaded MP4.");

  const media = await readFile(path);
  const playback = await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const objectUrl = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
    const player = document.createElement("video");
    player.muted = true;
    player.playsInline = true;
    let timeout: number | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timeout = window.setTimeout(() => {
        reject(new Error("Browser did not play the downloaded MP4."));
      }, 8000);
    });
    try {
      const advanced = new Promise<number>((resolve, reject) => {
        player.addEventListener("error", () => {
          reject(new Error(`Browser MP4 error: ${player.error?.message}`));
        }, { once: true });
        player.addEventListener("timeupdate", () => {
          if (player.currentTime >= 0.1) resolve(player.currentTime);
        });
      });
      player.src = objectUrl;
      const [playedSeconds] = await Promise.race([Promise.all([advanced, player.play()]), timedOut]);
      return { width: player.videoWidth, height: player.videoHeight, playedSeconds };
    } finally {
      window.clearTimeout(timeout);
      player.pause();
      player.removeAttribute("src");
      player.load();
      URL.revokeObjectURL(objectUrl);
    }
  }, media.toString("base64"));
  assert.equal(playback.height, flow.height);
  assert.equal(playback.width, flow.height * 9 / 16);
  assert.ok(playback.playedSeconds >= 0.1);
}

export async function runRealClippingE2e(browser: Browser): Promise<void> {
  const tempDir = await mkdtemp(join(tmpdir(), "virality-real-clipping-e2e-"));
  try {
    const manual = join(tempDir, "manual-fixture.mp4");
    const approved = join(tempDir, "approved-fixture.mp4");
    await makeFixture(manual, "red", 24);
    await makeFixture(approved, "blue");

    const binary = join(tempDir, "whisper-fixture");
    const canned = JSON.stringify({ transcription: [
      { offsets: { from: 1000, to: 4000 }, text: firstCue },
      { offsets: { from: 4000, to: 18000 }, text: secondCue }
    ] });
    await writeFile(binary, [
      "#!/bin/sh", "set -eu",
      'while [ "$#" -gt 0 ]; do case "$1" in --output-file) prefix="$2"; shift;; esac; shift; done',
      'cat > "$prefix.json" <<\'JSON\'', canned, "JSON", ""
    ].join("\n"), { mode: 0o700 });
    const fakeWhisper = new LocalWhisperAdapter({ binary, model: join(tempDir, "fixture-model"), tempRoot: tempDir });

    const metadataVideoIds: Array<string | null> = [];
    const acquiredVideoIds: string[] = [];
    const captionRequests: string[] = [];
    const transcribedPaths: string[] = [];
    const renderAttempts = new Map<string, number>();
    const server = await startE2eServer({}, (pg) => {
      const { overrides } = makeNodeMediaAdapters(pg, {
        rootDir: join(tempDir, "private-source-media"),
        youtube: {
          apiKey: "offline-test",
          fetcher: async (input) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            assert.equal(url.origin, "https://youtube.googleapis.com");
            assert.equal(url.pathname, "/youtube/v3/videos");
            metadataVideoIds.push(url.searchParams.get("id"));
            return Response.json({
              items: [{
                id: fixtureId,
                snippet: { title: fixtureTitle },
                contentDetails: { duration: `PT${sourceDurationSec}S` }
              }]
            });
          },
          enableYtdlp: true,
          enableCaptionLookup: true,
          captionFetcher: async (input, options) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            assert.equal(url.origin, "https://www.youtube.com");
            assert.equal(options?.redirect, "error");
            assert.equal(new Headers(options?.headers).has("cookie"), false);
            captionRequests.push(url.pathname);
            if (url.pathname === "/oembed") return Response.json({ title: fixtureTitle });
            const timedTextUrl = `https://www.youtube.com/api/timedtext?v=${fixtureId}&lang=en`;
            if (url.pathname === "/watch") return new Response(`ytInitialPlayerResponse = ${JSON.stringify({
              videoDetails: { title: fixtureTitle, lengthSeconds: String(sourceDurationSec) },
              captions: { playerCaptionsTracklistRenderer: { captionTracks: [
                { languageCode: "en", baseUrl: timedTextUrl }
              ] } }
            })};`);
            assert.equal(url.pathname, "/api/timedtext");
            assert.equal(url.searchParams.get("v"), fixtureId);
            return Response.json({ events: [
              { tStartMs: 1000, dDurationMs: 3000, segs: [{ utf8: firstCue }] },
              { tStartMs: 4000, dDurationMs: 4000, segs: [{ utf8: secondCue }] }
            ] });
          },
          youtubeDownloadPermission: true,
          permittedVideoIds: new Set([fixtureId]),
          downloader: async (id) => {
            acquiredVideoIds.push(id);
            assert.equal(id, fixtureId);
            return openAsBlob(approved, { type: "video/mp4" });
          }
        },
        speechToText: {
          transcribe: async (input) => {
            assert.equal(input.timeframeStartSec, 0);
            assert.equal(input.timeframeEndSec, 21);
            transcribedPaths.push(input.path);
            return fakeWhisper.transcribe(input);
          }
        }
      });
      const realRenderer = overrides.render;
      assert.ok(realRenderer, "Expected the real Node renderer.");
      return {
        ...overrides,
        render: {
          async renderClip(input) {
            const attempts = (renderAttempts.get(input.clipId) ?? 0) + 1;
            renderAttempts.set(input.clipId, attempts);
            if (input.watermarked && attempts === 1) {
              return { ok: false, reason: "Fixture-only transient render failure." };
            }
            return realRenderer.renderClip(input);
          }
        }
      };
    });

    try {
      const flows = [
        { source: "upload", resolution: "720p", height: 1280, duration: 17, watermarked: true, color: "red" },
        { source: "youtube", resolution: "1080p", height: 1920, duration: 7, watermarked: false, color: "blue" }
      ] as const;

      for (const flow of flows) {
        const context = await browser.newContext({ acceptDownloads: true });
        try {
          await context.route("**/*", (route) => new URL(route.request().url()).origin === server.baseUrl
            ? route.continue()
            : route.abort());
          const page = await context.newPage();
          await signupAndVerifyOwner(page, server.baseUrl, `real.${flow.source}@example.com`);
          if (!flow.watermarked) await upgradeToProViaApi(page, server.baseUrl);
          await page.getByRole("link", { name: "Add video & configure" }).click();
          await page.waitForURL("**/app/configure");

          if (flow.source === "upload") {
            await page.getByLabel("Upload video file").setInputFiles(manual);
          } else {
            await page.getByLabel("YouTube source URL").fill(`https://www.youtube.com/watch?v=${fixtureId}`);
            await page.getByRole("button", { name: "Load YouTube video" }).click();
          }
          const source = page.getByTestId("loaded-source-card");
          await source.waitFor({ state: "visible" });
          assert.ok((await source.textContent())?.includes(flow.source === "upload" ? "manual-fixture" : fixtureTitle));
          assert.match((await source.textContent()) ?? "", flow.source === "upload" ? /0:24|24s/ : /0:10|10s/);

          await page.getByLabel("Clip duration").selectOption("custom");
          await page.getByLabel("Min clip duration (sec)").fill(flow.source === "upload" ? "15" : "5");
          await page.getByLabel("Max clip duration (sec)").fill(flow.source === "upload" ? "18" : "8");
          await page.getByLabel(/Aspect ratio/).selectOption("9:16");
          await page.getByLabel("Quality control").selectOption("more_volume");
          await page.getByLabel("Start (sec)").fill("1");
          await page.getByLabel("End (sec)").fill(flow.source === "upload" ? "18" : "8");
          await page.getByTestId("generate-clips-btn").click();
          await page.waitForURL("**/app/jobs/**");
          const viewClips = page.getByTestId("view-clips-btn");
          await viewClips.waitFor({ state: "visible", timeout: 30_000 });
          await viewClips.click();
          await page.waitForURL("**/app/projects/**", { timeout: 30_000 });
          const moment = page.getByTestId("moment-card-1");
          await moment.waitFor({ state: "visible" });
          assert.ok((await moment.textContent())?.includes("Why do most people never test"));
          await page.getByLabel("Top N:").fill("1");
          await page.getByTestId("generate-top-n-btn").click();

          const ready = page.locator('[data-testid^="clip-card-"][data-clip-status="ready"]');
          await ready.waitFor({ state: "visible", timeout: 60_000 });
          const link = ready.getByRole("link", { name: "Download clip" });
          const mediaPath = await link.getAttribute("href");
          assert.ok(mediaPath);
          assert.match(mediaPath, /^\/api\/clips\/[^/]+\/download$/);
          const responsePromise = page.waitForResponse((response) =>
            new URL(response.url()).pathname === mediaPath && response.request().method() === "GET");
          const [download, response] = await Promise.all([
            page.waitForEvent("download", { timeout: 30_000 }),
            responsePromise,
            link.click()
          ]);
          assert.equal(response.status(), 200);
          assert.equal(response.headers()["content-type"], "video/mp4");
          const renderedClipId = response.headers()["x-virality-clip-id"];
          assert.ok(renderedClipId);
          assert.equal(renderAttempts.get(renderedClipId), flow.watermarked ? 2 : 1,
            flow.watermarked ? "The transient failure should retry exactly once." : "No retry expected for Pro.");
          assert.equal(response.headers()["x-virality-resolution"], flow.resolution);
          assert.equal(response.headers()["x-virality-watermarked"], String(flow.watermarked));
          assert.match(download.suggestedFilename(), /\.mp4$/);

          const output = join(tempDir, `${flow.source}-rendered.mp4`);
          await download.saveAs(output);
          await validatePlayableMedia(page, output, flow);

          const captionPath = mediaPath.replace(/\/download$/, "/captions.vtt");
          const captions = await page.request.get(server.baseUrl + captionPath, {
            headers: await getBearerHeaders(page)
          });
          assert.equal(captions.status(), 200);
          assert.match(captions.headers()["content-type"] ?? "", /^text\/vtt\b/);
          const vtt = await captions.text();
          assert.match(vtt, /^WEBVTT\b/);
          assert.match(vtt, /00:00:00\.000 --> 00:00:03\.000/);
          assert.match(vtt, flow.source === "upload" ? /00:00:03\.000 --> 00:00:17\.000/ : /00:00:03\.000 --> 00:00:07\.000/);
          assert.ok(vtt.includes(firstCue) && vtt.includes(secondCue), "VTT should contain both fixture cues.");
        } finally {
          await context.close();
        }
      }

      assert.ok(metadataVideoIds.length > 0);
      assert.deepEqual([...new Set(metadataVideoIds)], [fixtureId]);
      assert.deepEqual(acquiredVideoIds, [fixtureId]);
      assert.deepEqual(captionRequests, ["/oembed", "/watch", "/api/timedtext"]);
      assert.equal(new Set(transcribedPaths).size, 1, "Only the manual upload needs the STT fixture.");
    } finally {
      await server.close();
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function runRealSpeechUploadE2e(browser: Browser): Promise<void> {
  const starts = new Map<string, number>();
  const durations: Record<string, number> = {};
  const mark = (phase: string) => starts.set(phase, performance.now());
  const end = (phase: string) => { durations[phase] = Number((performance.now() - starts.get(phase)!).toFixed(2)); };
  const sample = process.env.VIRALITY_STT_SAMPLE;
  if (!sample) throw new Error("Set VIRALITY_STT_SAMPLE to a local MP4.");
  const root = await mkdtemp(join(tmpdir(), "virality-real-speech-e2e-"));
  try {
    const upload = join(root, "speaking-sample.mp4");
    // Re-encode locally to stay below the product's real 50 MiB upload cap.
    await exec("ffmpeg", [
      "-v", "error", "-nostdin", "-protocol_whitelist", "file", "-f", "mov", "-i", sample,
      "-t", "90", "-map", "0:v:0", "-map", "0:a:0", "-vf", "scale=-2:360",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "27", "-threads", "2", "-c:a", "aac", upload
    ], { ...processLimits, timeout: 60_000 });
    const statuses: string[] = [];
    const speechToText = await createLocalSpeechToText(process.env, (status) => statuses.push(status));
    assert.deepEqual(statuses, ["Local speech-to-text enabled."]);
    const rustBinary = process.env.VIRALITY_BENCH_RUST_BINARY;
    const server = await startE2eServer({}, (pg) => {
      const { overrides, storage } = makeNodeMediaAdapters(pg, {
        rootDir: join(root, "private-media"), speechToText
      });
      return rustBinary ? { ...overrides, ...makeRustBenchPorts(pg, storage, speechToText, rustBinary) } : overrides;
    });

    try {
      const context = await browser.newContext({ acceptDownloads: true });
      try {
        await context.route("**/*", (route) => new URL(route.request().url()).origin === server.baseUrl
          ? route.continue() : route.abort());
        const page = await context.newPage();
        await signupAndVerifyOwner(page, server.baseUrl, "real.speech@example.com");
        await page.getByRole("link", { name: "Add video & configure" }).click();
        await page.waitForURL("**/app/configure");
        mark("upload_and_probe_ms");
        await page.getByLabel("Upload video file").setInputFiles(upload);
        await page.getByTestId("loaded-source-card").waitFor({ state: "visible" });
        end("upload_and_probe_ms");
        await page.getByLabel("Clip duration").selectOption("custom");
        await page.getByLabel("Min clip duration (sec)").fill("15");
        await page.getByLabel("Max clip duration (sec)").fill("60");
        await page.getByLabel("Quality control").selectOption("more_volume");
        mark("get_clips_to_download_ms");
        mark("enqueue_to_job_page_ms");
        mark("get_clips_to_moments_ms");
        await page.getByTestId("generate-clips-btn").click();
        await page.waitForURL("**/app/jobs/**");
        end("enqueue_to_job_page_ms");
        mark("job_page_to_ready_ms");
        const viewClips = page.getByTestId("view-clips-btn");
        await viewClips.waitFor({ state: "visible", timeout: 90_000 });
        end("job_page_to_ready_ms");
        await viewClips.click();
        await page.waitForURL("**/app/projects/**", { timeout: 90_000 });
        await page.getByTestId("moment-card-1").waitFor({ state: "visible" });
        end("get_clips_to_moments_ms");
        await page.getByLabel("Top N:").fill("1");
        mark("first_render_to_ready_ms");
        await page.getByTestId("generate-top-n-btn").click();
        const ready = page.locator('[data-testid^="clip-card-"][data-clip-status="ready"]');
        await ready.waitFor({ state: "visible", timeout: 60_000 });
        end("first_render_to_ready_ms");
        const link = ready.getByRole("link", { name: "Download clip" });
        const bench = process.env.VIRALITY_BENCH_BROWSER === "1";
        let evidence: { sha256: string; probe: unknown } | undefined;
        if (bench) {
          mark("first_download_ms");
          const [firstDownload] = await Promise.all([page.waitForEvent("download"), link.click()]);
          const firstMp4 = join(root, "first-render.mp4");
          await firstDownload.saveAs(firstMp4);
          end("first_download_ms");
          end("get_clips_to_download_ms");
          const firstProbe = await exec("ffprobe", ["-v","error","-show_entries","format=duration:stream=codec_name,width,height","-of","json",firstMp4], processLimits);
          evidence = { sha256: createHash("sha256").update(await readFile(firstMp4)).digest("hex"), probe: JSON.parse(firstProbe.stdout) };
        }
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
        if (evidence) console.log("VIRALITY_BENCH " + JSON.stringify({
          side: rustBinary ? "rust" : "node", durations, evidence,
          vttSha256: createHash("sha256").update(initial).digest("hex"), originalStartSec: oldStart, originalEndSec: oldEnd
        }));
        assert.ok(Math.abs(Number(stdout) - (newEnd - newStart)) < 0.25);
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
