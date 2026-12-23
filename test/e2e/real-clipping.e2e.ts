import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { makeNodeMediaAdapters } from "../../src/server/adapters/node-real-media.js";
import type { ScoredCandidate } from "../../src/server/adapters/ports.js";
import { createTimedClipAudio, createTimedClipVideo } from "../helpers/timed-clip-fixture.js";
import { getBearerHeaders, signupAndVerifyOwner, startE2eServer } from "./harness.js";

export async function runRealClippingE2e(browser: Browser): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "review-native-"));
  const assets = new Map<string, Buffer>();
  const reads: string[] = [];
  const served: Array<{ path: string; bytes: number }> = [];
  const windows: Array<[number, number]> = [];
  let previewFault: "budget" | "interrupted" | undefined;
  const prefix = 8 * 1024 ** 2;
  const originServer = createServer((req, res) => {
    const path = req.url ?? "";
    const asset = assets.get(path.split("/").at(-1) ?? "");
    reads.push(path);
    if (!asset || req.headers.range !== `bytes=${prefix}-${prefix + asset.length - 1}`) {
      res.writeHead(416).end(); return;
    }
    if (previewFault === "interrupted" && path.endsWith("/480")) {
      res.socket?.destroy(); return;
    }
    served.push({ path, bytes: asset.length });
    res.writeHead(206, { "Content-Range": `bytes ${prefix}-${prefix + asset.length - 1}/${prefix + asset.length}`,
      "Content-Length": asset.length }).end(asset);
  });
  try {
    for (const [key, size] of [["480", "854x480"], ["720", "1280x720"], ["1080", "1920x1080"], ["2160", "3840x2160"]]) {
      const path = join(root, key + ".mkv");
      createTimedClipVideo(path, size!);
      assets.set(key!, await readFile(path));
    }
    const audio = join(root, "audio.mka"); createTimedClipAudio(audio);
    assets.set("audio", await readFile(audio));
    originServer.listen(0, "127.0.0.1"); await once(originServer, "listening");
    const address = originServer.address();
    assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    const id = "preview0001";
    // Keep the first two exact media windows; the remaining moments must be
    // distinct and in bounds or the real ranker legitimately removes them.
    const candidates: ScoredCandidate[] = Array.from({ length: 20 }, (_, index) => ({
      startSec: index === 0 ? 100 : index === 1 ? 140 : 180 + (index - 2) * 20,
      endSec: index === 0 ? 130 : index === 1 ? 170 : 195 + (index - 2) * 20,
      suggestedStartSec: null, suggestedEndSec: null,
      autoFixed: false, fixConfidence: "none", fixNote: null, summary: "Candidate " + index, oneLineReason: "Browser fixture",
      weakTraitWarning: null, overallScore: 95 - index, strengthLabel: "strong", isWeakerCandidate: false,
      hookScore: 90, retentionScore: 90, emotionScore: 90, clarityScore: 90, trendScore: 90, transcriptExcerpt: "Timed speech"
    }));
    const server = await startE2eServer({ env: { NODE_ENV: "test" } }, pg => ({
      ...makeNodeMediaAdapters(pg, {
        rootDir: join(root, "uploads"), segmentTempRoot: root, allow4kExport: true,
        allowYouTubeSegmentOrigin: url => url.origin === origin,
        youtubeMomentProvider: { resolveFormats: async ({ startSec, endSec }) => {
          windows.push([startSec, endSec]);
          const window = (key: string) => {
            const length = key === "480" && previewFault === "budget" ? 17 * 1024 ** 2 : assets.get(key)!.length;
            return { startSec: startSec - 0.5, endSec: endSec + 0.5, range: {
              url: `${origin}/${startSec}/${key}`, length, offset: prefix,
              objectLength: prefix + length, inputFormat: "matroska" as const
            } };
          };
          const qualities = [{ k: "480", w: 854 }, { k: "720", w: 1280 }, { k: "1080", w: 1920 },
            ...(startSec === 137 ? [{ k: "2160", w: 3840 }] : [])];
          return { videoId: id, formats: [
            ...qualities.map(({ k, w }) => ({ kind: "video" as const, id: k, width: w, height: Number(k), windows: [window(k)] })),
            { kind: "audio", id: "audio", windows: [window("audio")] }
          ] };
        } },
        stagedYouTube: {
          permission: { isVideoPermitted: async video => video === id },
          metadata: { inspectUrl: async () => ({ ok: true, videoId: id, title: "Browser fixture", thumbnailUrl: "https://example.test/preview.jpg", durationSec: 560 }) },
          captions: { getCaptions: async () => ({ language: "en", intervals: [{
            startSec: 0, endSec: 560, cues: [{ startSec: 102, endSec: 105, text: "Timed speech" }]
          }] }) }
        }
      }).overrides,
      transcriptionScoring: { supportsYouTubeTranscripts: true,
        analyze: async input => ({ cues: input.youtubeTranscript?.cues ?? [], candidates }) }
    }));
    let context = await browser.newContext();
    const restrict = () => context.route("**/*", route => route.request().url().startsWith(server.baseUrl + "/")
        ? route.continue() : route.abort());
    try {
      await restrict();
      let page = await context.newPage();
      const owner = async (email: string, pro: boolean) => {
        await signupAndVerifyOwner(page, server.baseUrl, email);
        const headers = await getBearerHeaders(page);
        if (pro) await server.pgCtx.sql`UPDATE accounts SET plan = 'pro' WHERE owner_email = ${email}`;
        const publicConfig = await page.request.get(server.baseUrl + "/api/public/config");
        const availability = await publicConfig.json();
        assert.equal(availability.youtubeGenerationAvailable, false, "Anonymous extraction stays disabled.");
        assert.equal(availability.authorizedYouTubeGenerationAvailable, true);
        // Isolate review/discovery traffic from Configure's intentional reference-still requests.
        const result = await page.request.post(server.baseUrl + "/api/sources/youtube", {
          headers, data: { url: `https://www.youtube.com/watch?v=${id}` }
        });
        assert.equal(result.status(), 201, await result.text());
        const { project } = await result.json();
        const analyze = await page.request.post(server.baseUrl + `/api/projects/${project.id}/analyze`, { headers, data: pro ? {} : { timeframeEndSec: 560 } });
        assert.equal(analyze.status(), 201, await analyze.text());
        return { projectId: project.id as string, headers, moments: (await analyze.json()).moments };
      };
      const paid = await owner("preview-pro@example.com", true);
      await page.goto(server.baseUrl + `/dashboard/projects/${paid.projectId}`);
      await page.getByTestId("moment-card-20").waitFor();
      assert.equal(await page.locator('[data-testid^="moment-card-"]').count(), 20);
      assert.deepEqual(reads, []);
      const ledgerBefore = await server.pgCtx.sql`SELECT id FROM minute_ledger ORDER BY id`;
      const preview = page.waitForResponse(r => new URL(r.url()).pathname.endsWith("/preview"));
      await page.getByRole("button", { name: "Preview moment", exact: true }).click();
      assert.equal((await preview).status(), 200);
      await page.waitForFunction(() => {
        const video = document.querySelector<HTMLVideoElement>('[data-testid="moment-preview-video"]');
        return video?.videoHeight === 480 && video.currentTime > 0 && Math.abs(video.duration - 30) < .3;
      });
      assert.deepEqual(reads, ["/97/480", "/97/audio"]);
      const canvas = page.getByTestId("moment-preview-canvas");
      assert.equal(await canvas.getAttribute("width"), "540");
      assert.equal(await canvas.getAttribute("height"), "960");
      await page.getByTestId("moment-card-2").getByRole("button", { name: "Candidate 1", exact: true }).click();
      await page.getByTestId("moment-card-1").getByRole("button", { name: "Candidate 0", exact: true }).click();
      await page.getByRole("button", { name: "Preview moment", exact: true }).click();
      await page.getByTestId("moment-preview-video").waitFor();
      assert.deepEqual(reads, ["/97/480", "/97/audio"], "Returning to the same moment uses the mounted preview cache.");
      assert.equal((await server.pgCtx.sql`SELECT id FROM clips`).length, 0);
      assert.deepEqual(await server.pgCtx.sql`SELECT id FROM minute_ledger ORDER BY id`, ledgerBefore);
      assert.ok(!(await readdir(root)).some(name => name.startsWith("virality-render-")));
      await page.getByLabel("Top N:").fill("1");
      await page.getByTestId("generate-top-n-btn").click();
      const ready = page.locator('[data-clip-status="ready"]');
      await ready.first().waitFor({ timeout: 90_000 });
      assert.match(await ready.first().innerText(), /1080p/);
      const export4k = page.getByRole("button", { name: "Export current moment in 4K" });
      await page.getByTestId("moment-card-2").getByRole("button", { name: "Candidate 1", exact: true }).click();
      await export4k.click();
      await ready.nth(1).waitFor({ timeout: 90_000 });
      assert.match(await ready.nth(1).innerText(), /4K|2160p/);
      assert.deepEqual(reads, ["/97/480", "/97/audio", "/97/1080", "/97/audio", "/137/2160", "/137/audio"]);
      assert.deepEqual(windows, [[97,133], [97,133], [137,173]]);
      await page.getByTestId("moment-card-1").getByRole("button", { name: "Candidate 0", exact: true }).click();
      await export4k.click();
      const failure = page.locator('[data-clip-status="failed"]');
      await failure.getByText(/No 4K source format/).waitFor({ timeout: 30_000 });
      await failure.getByRole("link", { name: "Upload original" }).waitFor();
      assert.equal(reads.length, 6, "Unavailable quality must not fetch lower-quality media.");
      assert.equal(await ready.count(), 2);
      // Reload clears the session-local cache, so fault injection exercises fresh requests.
      await page.reload();
      await page.getByTestId("moment-card-2").waitFor();
      await page.getByTestId("moment-card-2").getByRole("button", { name: "Candidate 1", exact: true }).click();
      previewFault = "budget";
      await page.getByRole("button", { name: "Preview moment", exact: true }).click();
      await page.getByTestId("moment-preview-box").getByText(/transfer budget/).waitFor();
      assert.equal(reads.length, 6);
      previewFault = "interrupted";
      // Change away and back so the next click starts a fresh attempt.
      await page.getByTestId("moment-card-1").getByRole("button", { name: "Candidate 0", exact: true }).click();
      await page.getByRole("button", { name: "Preview moment", exact: true }).click();
      await page.getByRole("button", { name: "Retry preview" }).waitFor();
      assert.deepEqual(reads.slice(6), ["/97/480", "/97/480"]);
      previewFault = undefined;
      await page.getByRole("button", { name: "Retry preview" }).click();
      await page.getByTestId("moment-preview-video").waitFor();
      const recovery = reads.slice(6);
      assert.deepEqual(recovery, ["/97/480", "/97/480", "/97/480", "/97/audio"]);
      await context.close();
      context = await browser.newContext();
      await restrict();
      page = await context.newPage();
      const trial = await owner("preview-trial@example.com", false);
      await page.goto(server.baseUrl + `/dashboard/projects/${trial.projectId}`);
      await page.getByTestId("moment-card-1").waitFor();
      assert.equal(await page.getByRole("button", { name: "Export current moment in 4K" }).count(), 0);
      const denied = await page.request.post(server.baseUrl + `/api/projects/${trial.projectId}/render`, {
        headers: trial.headers, data: { momentIds: [trial.moments[0].id], resolution: "2160p" }
      });
      assert.equal(denied.status(), 403);
      const outsider = await page.request.post(server.baseUrl +
        `/api/projects/${paid.projectId}/moments/${paid.moments[0].id}/preview`, { headers: trial.headers });
      assert.equal(outsider.status(), 404);
      assert.equal(reads.length, 10);
      await page.getByLabel("Top N:").fill("1");
      await page.getByTestId("generate-top-n-btn").click();
      const trialReady = page.locator('[data-clip-status="ready"]');
      await trialReady.first().waitFor({ timeout: 90_000 });
      assert.match(await trialReady.first().innerText(), /720p.*Watermarked/);
      assert.deepEqual(reads.slice(10), ["/97/720", "/97/audio"]);
      console.log(JSON.stringify({ case: "review_network", discovery: [], preview: served.slice(0, 2),
        selectedExports: served.slice(2, 6), unavailable4k: [], budgetExceeded: [], recovery, trialDefault: served.slice(8) }));
    } finally {
      await context.close(); await server.close();
    }
  } finally {
    if (originServer.listening) await new Promise<void>(resolve => originServer.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}
