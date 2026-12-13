import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium, type Browser } from "playwright-core";

const [baseline, candidate, count = "5", viewport = "1440"] = process.argv.slice(2);
assert.ok(baseline && candidate, "Usage: tsx scripts/benchmark-homepage.mts BASE_DIST CANDIDATE_DIST [pairs] [width]");
const pairs = Number(count);
const width = Number(viewport);
assert.ok(Number.isSafeInteger(pairs) && pairs > 0 && pairs <= 25);
assert.ok(Number.isSafeInteger(width) && width >= 320 && width <= 2560);
const height = width < 640 ? 844 : 1000;
const profileDir = process.env.VIRALITY_PROFILE_DIR;
if (profileDir) mkdirSync(profileDir, { recursive: true });
const roots = [resolve(baseline), resolve(candidate)];
const executablePath = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  chromium.executablePath(),
  join(homedir(), ".cache/ms-playwright/chromium/chrome-linux/chrome")
].find((path): path is string => Boolean(path && existsSync(path)));
assert.ok(executablePath, "Install Chromium or set CHROME_PATH.");

const mime: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".webp": "image/webp", ".jpg": "image/jpeg",
  ".woff2": "font/woff2", ".mp4": "video/mp4", ".png": "image/png"
};

async function serveBuild(root: string) {
  assert.ok(existsSync(join(root, "index.html")));
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path === "/api/public/config") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        supabaseUrl: `http://127.0.0.1:${address.port}`,
        supabasePublishableKey: "sb_publishable_benchmark",
        mediaGenerationAvailable: false,
        providerAvailability: { checkout: false, socialPublishing: false }
      }));
      return;
    }
    const file = resolve(root, "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(root + "/") || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader("content-type", mime[extname(file)] ?? "application/octet-stream");
    res.end(readFileSync(file));
  });
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((ready, fail) => server.close(err => err ? fail(err) : ready()))
  };
}

async function measure(browser: Browser, url: string, side: string, round: number) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "no-preference" });
  try {
    const page = await context.newPage();
    const failed: string[] = [];
    page.on("pageerror", err => failed.push(err.message));
    page.on("response", response => {
      if (response.status() >= 400 && response.url().includes("/assets/")) failed.push(response.url());
    });
    await context.route("**/*", route => new URL(route.request().url()).origin === url
      ? route.continue() : route.abort());
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    if (profileDir) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.start");
    }
    const metrics = async () => new Map((await cdp.send("Performance.getMetrics")).metrics.map(x => [x.name, x.value]));
    const fresh = await metrics();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Upload a video" }).waitFor({ state: "visible" });
    const ready = await metrics();
    // The actual site sweep lasts 8 s after mount. Sample a separate steady window.
    await page.evaluate(async () => {
      const canvas = document.querySelector<HTMLCanvasElement>("#hero-pixel-gradient");
      if (!canvas) throw new Error("Missing canvas");
      if (!canvas.getContext("2d")) throw new Error("No canvas context");
      await new Promise(r => setTimeout(r, 8400));
    });
    const idleStart = await metrics();
    await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 1700)));
    const idleEnd = await metrics();
    if (profileDir) {
      const { profile } = await cdp.send("Profiler.stop");
      writeFileSync(join(profileDir, `${side}-${round}.cpuprofile`), JSON.stringify(profile));
    }
    await cdp.send("HeapProfiler.collectGarbage");
    const retained = await metrics();
    const pageValues = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>("#hero-pixel-gradient");
      if (!canvas || canvas.width < 500 && innerWidth > 800) throw new Error("Canvas never sized");
      const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
      let litAlphaSamples = 0;
      if (pixels) for (let i = 3; i < pixels.length; i += 148) if (pixels[i]) litAlphaSamples++;
      const resources = performance.getEntriesByType("resource").filter(
        (entry): entry is PerformanceResourceTiming => entry instanceof PerformanceResourceTiming
      );
      return { width: canvas.width, height: canvas.height, litAlphaSamples,
        encodedBodyBytes: resources.reduce((sum, x) => sum + x.encodedBodySize, 0) };
    });
    assert.ok(pageValues.litAlphaSamples > 100, "The pixel renderer must actually paint");
    assert.deepEqual(failed, [], "No page or asset errors");
    const ms = (to: Map<string, number>, from: Map<string, number>) =>
      1000 * ((to.get("TaskDuration") ?? NaN) - (from.get("TaskDuration") ?? NaN));
    const sample = { side, round, ...pageValues,
      readyTaskMs: ms(ready, fresh), revealTaskMs: ms(idleStart, ready),
      idleTaskMs: ms(idleEnd, idleStart), retainedJsHeapBytes: retained.get("JSHeapUsedSize") };
    assert.ok(Number.isFinite(sample.idleTaskMs) && sample.idleTaskMs >= 0);
    console.log(JSON.stringify(sample));
  } finally {
    await context.close();
  }
}

const [base, next] = await Promise.all(roots.map(serveBuild));
const browser = await chromium.launch({ executablePath, headless: true });
try {
  console.log(JSON.stringify({ browser: browser.version(), viewport: { width, height }, pairs, profiled: Boolean(profileDir) }));
  for (let round = 1; round <= pairs; round++) {
    const order = round % 2 ? [[base, "base"], [next, "candidate"]] as const : [[next, "candidate"], [base, "base"]] as const;
    for (const [side, name] of order) await measure(browser, side.url, name, round);
  }
} finally {
  await browser.close();
  await Promise.all([base.close(), next.close()]);
}
