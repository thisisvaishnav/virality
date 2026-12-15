import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { serve } from "@hono/node-server";
import { FileSourceMediaStorage, NodeMediaUploadAdapter } from "../src/server/adapters/node-source-media.js";
import type { SourceIngestResultDto } from "../src/shared/types.js";
import { createPgAppHarness, bootstrapPgOwner } from "../test/helpers/pg-app.js";

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function runCurl(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("curl", args, {stdio: ["ignore", "pipe", "pipe"]});
    let output = "", error = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {output += chunk;});
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {error += chunk;});
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(output) : reject(new Error(error)));
  });
}

const [, , path, mode] = process.argv;
if (!path || (mode !== "multipart" && mode !== "original")) {
  throw new Error("Usage: bench-original-upload.ts VIDEO [multipart|original]");
}
const testDb = new URL(process.env.TEST_DATABASE_URL ?? "");
if (!["postgres:", "postgresql:"].includes(testDb.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(testDb.hostname)) {
  throw new Error("Use a disposable loopback TEST_DATABASE_URL.");
}
const fixture = await stat(path);
const root = await mkdtemp(join(tmpdir(), "virality-upload-benchmark-"));
const storage = new FileSourceMediaStorage(join(root, "media"));
const h = await createPgAppHarness({mediaUpload: new NodeMediaUploadAdapter(storage, {maxOriginalBytes: 256 * 1024 ** 2})});
try {
  const owner = await bootstrapPgOwner(h, "original-benchmark@example.com");
  let signalAssigned!: () => void;
  const listening = new Promise<void>((resolve) => {signalAssigned = resolve;});
  const server = serve({fetch: h.instance.app.fetch, port: 0, hostname: "127.0.0.1"}, signalAssigned);
  try {
    await listening;
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Loopback server did not bind.");
    const target = "/api/sources/" + (mode === "original" ? "upload-original" : "upload");
    const headers = Object.entries(owner.headers).flatMap(([name, value]) => ["-H", `${name}: ${value}`]);
    const args = mode === "original"
      ? ["-H","content-type: application/octet-stream", "-H", `x-virality-upload-size: ${fixture.size}`,
          "-H", `x-virality-upload-name: ${encodeURIComponent(basename(path))}`, "--data-binary", `@${path}`]
      : ["-F", `file=@${path};type=video/mp4`];
    const baselineRss = process.memoryUsage.rss();
    let peakRss = baselineRss;
    const cpu = process.cpuUsage();
    const poll = setInterval(() => {peakRss = Math.max(peakRss, process.memoryUsage.rss());}, 5);
    let metrics;
    try {
      metrics = (await runCurl([
        "--silent","--show-error","--max-time","180","-o",join(root,"response.json"),
        "-w","%{http_code} %{size_upload} %{time_total}", ...headers, ...args, `http://127.0.0.1:${address.port}${target}`
      ])).split(" ");
    } finally {
      clearInterval(poll);
    }
    const usedCpu = process.cpuUsage(cpu);
    const [status, bytesSent, wallSeconds] = metrics.map(Number);
    const response = JSON.parse(await readFile(join(root,"response.json"),"utf8")) as SourceIngestResultDto;
    let persistedBytes = 0;
    let persistedSha256Match = false;
    if (status === 201) {
      const [row] = await h.ctx.sql<Array<{file_path:string}>>`SELECT file_path FROM sources WHERE id = ${response.source.id}`;
      const storedPath = storage.pathFor(row!.file_path);
      persistedBytes = (await stat(storedPath)).size;
      persistedSha256Match = await hashFile(storedPath) === await hashFile(path);
      if (!persistedSha256Match) throw new Error("Original bytes changed.");
    }
    console.log(JSON.stringify({
      mode, status, fixtureBytes: fixture.size, bytesSent, persistedBytes, persistedSha256Match,
      wallSeconds, rssIncreaseBytes: peakRss - baselineRss, processCpuSeconds: (usedCpu.user + usedCpu.system)/1e6
    }));
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
} finally {
  h.instance.close();
  await h.ctx.cleanup();
  await rm(root, {recursive: true, force: true});
}
