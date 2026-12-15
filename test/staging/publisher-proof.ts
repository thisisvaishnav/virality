/** Disposable loopback-only staging proof. Local test identity; never a public service. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { join, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { createTrustedPublisher } from "../../src/server/adapters/trusted-publisher.js";
import { makeNodeMediaAdapters } from "../../src/server/adapters/node-real-media.js";
import { StubEmailAdapter, SystemClock } from "../../src/server/adapters/stubs.js";
import { SupabaseAuthAdminAdapter } from "../../src/server/adapters/supabase-auth.js";
import { createApp } from "../../src/server/app.js";
import type { ProjectClipsResultDto, ProjectMomentsResultDto, SourceIngestResultDto } from "../../src/shared/types.js";
import { createGoTrueStub } from "../e2e/gotrue-stub.js";
import { createPgTestContext } from "../helpers/pg-test.js";

const watchLinkProof = process.env.VIRALITY_PUBLISHER_WATCH_LINK_PROOF === "1";
const apiPort = watchLinkProof ? 3108 : 3098;
const publisherPort = watchLinkProof ? 3109 : 3099;
const apiBase = `http://127.0.0.1:${apiPort}`;
const publisherBase = `https://127.0.0.1:${publisherPort}`;
const apiKey = "sb_publishable_isolated_publisher_stage";
const secretKey = "sb_secret_isolated_publisher_stage";

function stageRssKiB(): number {
  const tree = execFileSync("ps", ["-e", "-o", "pid=,ppid=,rss="], { encoding: "utf8" }).trim()
    .split("\n").map(line => line.trim().split(/\s+/u).map(Number));
  const nested = new Set([process.pid]);
  for (;;) {
    const before = nested.size;
    for (const [id, parent] of tree) if (id && parent && nested.has(parent)) nested.add(id);
    if (before === nested.size) break;
  }
  return tree.reduce((sum, [id, , kb]) => sum + (id && kb && nested.has(id) ? kb : 0), 0);
}

async function main() {
  assert.equal(process.env.VIRALITY_ISOLATED_PUBLISHER_STAGE, "1");
  assert.equal(process.env.NODE_ENV, "staging");
  const db = new URL(process.env.TEST_DATABASE_URL ?? "");
  assert.equal(db.protocol, "postgresql:");
  assert.equal(db.hostname, "127.0.0.1");
  assert.equal(db.port, "55440");
  assert.equal(db.pathname, "/virality_bounded");
  const root = resolve(process.env.VIRALITY_STAGE_PROOF_HOME ?? "");
  assert.ok(root.endsWith("/scratch") && root !== "/scratch");
  const sourceRoot = resolve("publisher");
  const scratch = join(root, "render-proof");
  const lock = join(root, "render-lock");
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  const counts: Array<{ path: string; bytes: number }> = [];
  const publisher = createServer({
    cert: await readFile(process.env.VIRALITY_PUBLISHER_TLS_CERT ?? ""),
    key: await readFile(process.env.VIRALITY_PUBLISHER_TLS_KEY ?? "")
  }, async (req, res) => {
    try {
      const path = req.url ?? "";
      if (!/^(?:\/releases\/pubclip0001\.json|\/thumbnail\.jpg|\/(?:v480|v1080|v2160|audio)\/(?:index\.m3u8|init\.mp4|[A-Za-z0-9_-]+\.(?:m4s|mp4)))$/u.test(path) ||
          !["GET", "HEAD"].includes(req.method ?? "")) return void res.writeHead(404).end();
      const asset = join(sourceRoot, path);
      const details = await stat(asset);
      const mime = path.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" :
        path.endsWith(".json") ? "application/json" : path.endsWith(".jpg") ? "image/jpeg" : "video/mp4";
      res.writeHead(200, { "Content-Length": details.size, "Content-Type": mime });
      if (req.method === "HEAD") return void res.end();
      counts.push({ path, bytes: details.size });
      createReadStream(asset).on("error", () => res.destroy()).pipe(res);
    } catch { res.writeHead(404).end(); }
  });
  publisher.listen(publisherPort, "127.0.0.1");
  await once(publisher, "listening");
  const pg = await createPgTestContext(db.href);
  const clock = new SystemClock();
  const email = new StubEmailAdapter(clock);
  const gotrue = await createGoTrueStub({ baseUrl: apiBase, secretKey, pgCtx: pg, clock, email });
  const provider = createTrustedPublisher({ descriptorBase: publisherBase + "/releases/" });
  const transfers: Array<{ resolution: number; mediaBytes: number; socketBytes: number; elapsedMs: number }> = [];
  const node = makeNodeMediaAdapters(pg.sql, { ...provider, rootDir: join(root, "originals"), renderScratchRoot: scratch,
    allow4kExport: true, maxConcurrent4k: 1, host4kRoot: lock, maxMediaRequests: 2, ffmpegThreads: 2,
    recordYouTubeTransfer(event) { transfers.push(event); console.log(JSON.stringify({ transfer: event })); } });
  const instance = createApp({ ...node.overrides, pg: pg.sql, appUrl: apiBase, clock, email, env: { NODE_ENV: "staging" },
    supabaseConfig: { url: apiBase, publishableKey: apiKey }, authAdmin: new SupabaseAuthAdminAdapter(apiBase, secretKey),
    clientDistDir: resolve("dist/client"), enableDevOutbox: true });
  const composite = new Hono();
  composite.route("/auth/v1", gotrue.app);
  composite.route("/", instance.app);
  const app = serve({ fetch: composite.fetch, hostname: "127.0.0.1", port: apiPort });
  await once(app, "listening");
  const close = async () => {
    instance.close();
    await instance.waitForBackgroundTasks().catch(() => {});
    await Promise.all([new Promise<void>(r => publisher.close(() => r())), new Promise<void>(r => app.close(() => r()))]);
    await pg.cleanup();
  };
  process.once("SIGTERM", () => { void close(); });
  try {
    const request = async (method: string, path: string, body?: unknown, token?: string) => {
      const response = await fetch(apiBase + path, { method, redirect: "manual",
        headers: { apikey: apiKey, ...(body ? { "content-type": "application/json" } : {}),
          ...(token ? { authorization: "Bearer " + token } : {}) },
        body: body ? JSON.stringify(body) : undefined });
      if (!response.ok && response.status !== 302) {
        const msg = await response.text();
        throw new Error(`${method} ${path.replace(/\?.*$/u, "")} -> ${response.status}: ${msg.slice(0, 400)}`);
      }
      return response;
    };
    const addr = `stage-proof-${randomUUID()}@example.test`, password = randomUUID();
    await request("POST", "/auth/v1/signup", { email: addr, password });
    const out = await (await request("GET", "/api/dev/outbox?to=" + encodeURIComponent(addr))).json() as {
      emails: Array<{ kind: string; verifyUrl: string }>
    };
    await request("GET", out.emails.find(e => e.kind === "verification")!.verifyUrl);
    const authenticated = await (await request("POST", "/auth/v1/token?grant_type=password",
      { email: addr, password })).json() as { access_token: string };
    const token = authenticated.access_token;
    const user = await (await request("POST", "/api/auth/bootstrap", {}, token)).json() as { user: { id: string } };
    assert.ok(user.user.id);
    await pg.sql`UPDATE accounts SET plan = 'pro' WHERE id = ${user.user.id}`;
    const screen = await request("GET", "/dashboard/configure");
    assert.match(await screen.text(), /<html/iu);
    const cold = performance.now();
    const source = watchLinkProof
      ? "https://www.youtube.com/watch?v=pubclip0001"
      : publisherBase + "/releases/pubclip0001.json";
    if (watchLinkProof) await request("POST", "/api/sources/youtube/inspect", { url: source }, token);
    const pasted = await (await request("POST", "/api/sources/youtube",
      { url: source }, token)).json() as SourceIngestResultDto;
    const metadataMs = performance.now() - cold;
    const path = "/api/projects/" + pasted.project.id;
    await request("PUT", path + "/config", { ...pasted.config, qualityMode: "more_volume", aspectRatio: "16:9" }, token);
    const analyzeStart = performance.now();
    const result = await (await request("POST", path + "/analyze", { mode: "sync" }, token)).json() as ProjectMomentsResultDto;
    const analyzeMs = performance.now() - analyzeStart;
    const again = performance.now();
    const repeat = await (await request("POST", path + "/analyze", { mode: "sync" }, token)).json() as ProjectMomentsResultDto;
    const cachedMs = performance.now() - again;
    assert.ok(result.transcriptCues.length > 0);
    const selected = repeat.moments[0] ?? repeat.weakerMoments[0];
    assert.ok(selected, "No candidate from the real NASA captions.");
    assert.equal(counts.filter(p => p.path.startsWith("/v")).length, 0);
    assert.equal(transfers.length, 0);
    await request("PATCH", `${path}/moments/${selected.id}`, { startSec: 0, endSec: 30 }, token);
    const preview = performance.now();
    const previewBytes = (await (await request("POST", `${path}/moments/${selected.id}/preview`, {}, token)).arrayBuffer()).byteLength;
    const previewMs = performance.now() - preview;
    assert.equal(counts.filter(p => p.path.startsWith("/v2160/") && !p.path.endsWith(".m3u8")).length, 0);
    const started = performance.now();
    let peakProcessTreeRssKiB = stageRssKiB();
    let peakScratchBytes = 0;
    const sample = setInterval(() => {
      peakProcessTreeRssKiB = Math.max(peakProcessTreeRssKiB, stageRssKiB());
      const disk = Number(execFileSync("du", ["-sb", scratch], { encoding: "utf8" }).trim().split(/\s+/u)[0]);
      peakScratchBytes = Math.max(peakScratchBytes, disk);
    }, 500);
    try {
      await request("POST", path + "/render", { momentIds: [selected.id], resolution: "2160p" }, token);
      await instance.waitForBackgroundTasks();
    } finally { clearInterval(sample); }
    const clips = await (await request("GET", path + "/clips", undefined, token)).json() as ProjectClipsResultDto;
    const clip = clips.clips.find(c => c.resolution === "2160p");
    assert.equal(clip?.renderStatus, "ready", clip?.renderError ?? "Missing render");
    const response = await request("GET", `/api/clips/${clip.id}/download`, undefined, token);
    const output = join(root, "publisher-stage-4k.mp4");
    await writeFile(output, new Uint8Array(await response.arrayBuffer()), { mode: 0o600 });
    const renderAndDownloadMs = performance.now() - started;
    assert.deepEqual(await readdir(scratch), []);
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries",
      "stream=codec_type,codec_name,width,height,start_time,duration:format=duration,size", "-of", "json", output],
      { encoding: "utf8" }));
    assert.deepEqual(probe.streams.map((s: { codec_type: string }) => s.codec_type), ["video", "audio"]);
    assert.equal(Number(probe.format.duration), 30);
    assert.equal(Math.min(probe.streams[0].width, probe.streams[0].height), 2160);
    execFileSync("ffmpeg", ["-v", "error", "-xerror", "-i", output, "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"]);
    const uhd = counts.filter(p => p.path.startsWith("/v2160/") && !p.path.endsWith(".m3u8"));
    const directory = join(sourceRoot, "v2160");
    const all = (await readdir(directory)).filter(p => !p.endsWith(".m3u8"));
    assert.ok(uhd.length < all.length, "Fetched the entire prepared UHD publisher rendition");
    console.log(JSON.stringify({ verified: true, revision: process.env.VIRALITY_CANDIDATE_REVISION,
      app: apiBase + "/dashboard/configure", watchLinkProof, metadataMs, analyzeMs, cachedMs, previewMs, previewBytes, renderAndDownloadMs,
      candidates: result.moments.length + result.weakerMoments.length, transcriptCues: result.transcriptCues.length,
      selectedUhdObjects: uhd.length, totalUhdObjects: all.length, transfers, probe, peakProcessTreeRssKiB, peakScratchBytes, scratchEmpty: true }));
    if (process.env.VIRALITY_PUBLISHER_KEEP_ALIVE === "1") return;
  } catch (error) {
    await close();
    throw error;
  }
  await close();
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Isolated publisher staging proof failed.");
  process.exitCode = 1;
});
