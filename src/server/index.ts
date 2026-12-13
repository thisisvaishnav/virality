import { serve } from "@hono/node-server";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { assertLocalNodeMediaEnvironment, makeNodeMediaAdapters, reconcileNodeSourceStorage } from "./adapters/node-real-media.js";
import { createLocalSpeechToText, LocalWhisperAdapter } from "./adapters/node-whisper.js";
import { createApp } from "./app.js";
import { getAppUrl, getDatabaseUrl, getSupabasePublicConfig, loadDotEnv } from "./db/env.js";
import { createPgClient } from "./db/pg-client.js";

loadDotEnv();

const port = Number(process.env.PORT ?? "3000");
const mode = process.env.VIRALITY_MEDIA_MODE ?? "stub";
if (mode !== "stub" && mode !== "node") {
  throw new Error("VIRALITY_MEDIA_MODE must be stub or node in the Node app.");
}
if (mode === "node" && process.env.NODE_ENV === "production") {
  throw new Error("Local Node media mode is not supported in production.");
}
const databaseUrl = getDatabaseUrl();
const lifetime = new AbortController();
let speechToText: LocalWhisperAdapter | undefined;
if (mode === "node") {
  assertLocalNodeMediaEnvironment(databaseUrl, getSupabasePublicConfig().url, getAppUrl());
  const adapter = await createLocalSpeechToText(process.env, console.info, lifetime.signal);
  if (!(adapter instanceof LocalWhisperAdapter)) throw new Error("Local Node media mode requires Whisper and a readable model.");
  const exec = promisify(execFile);
  try {
    await Promise.all(["ffmpeg", "ffprobe"].map((name) => exec(name, ["-version"], {
      timeout: 5_000, maxBuffer: 64 * 1024
    })));
  } catch {
    throw new Error("Local Node media mode requires FFmpeg and ffprobe on PATH.");
  }
  speechToText = adapter;
}
const pg = createPgClient(databaseUrl);
const nodeMedia = speechToText ? makeNodeMediaAdapters(pg, {
  speechToText,
  rootDir: resolve(process.env.VIRALITY_MEDIA_ROOT ?? "tmp/source-media")
}) : undefined;

const instance = createApp({ pg, ...nodeMedia?.overrides });

const httpServer = serve({
  fetch: instance.app.fetch,
  port,
  hostname: "127.0.0.1"
});

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  const deadline = setTimeout(() => process.exit(1), 20_000);
  deadline.unref();
  lifetime.abort();
  instance.close();
  try {
    await Promise.all([
      new Promise<void>((resolve, reject) => httpServer.close((error) => error ? reject(error) : resolve())),
      instance.waitForBackgroundTasks()
    ]);
    await pg.end({ timeout: 5 });
    clearTimeout(deadline);
  } catch {
    console.warn("Local shutdown did not finish cleanly.");
    process.exitCode = 1;
  }
}
process.once("SIGINT", () => { void shutdown(); });
process.once("SIGTERM", () => { void shutdown(); });

if (nodeMedia) {
  let cleaning = false;
  const clean = async () => {
    if (cleaning || shuttingDown) return;
    cleaning = true;
    try {
      await reconcileNodeSourceStorage(instance, pg, nodeMedia.storage, instance.services.clock.now());
    } catch {
      console.warn("Source media reconciliation failed. The next interval will retry.");
    } finally {
      cleaning = false;
    }
  };
  const timer = setInterval(() => { void clean(); }, 60_000);
  timer.unref();
}
