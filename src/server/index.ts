import { serve } from "@hono/node-server";
import { resolve } from "node:path";
import { makeNodeMediaAdapters, reconcileNodeSourceStorage } from "./adapters/node-real-media.js";
import { createLocalSpeechToText } from "./adapters/node-whisper.js";
import { createApp } from "./app.js";
import { getDatabaseUrl, loadDotEnv } from "./db/env.js";
import { createPgClient } from "./db/pg-client.js";

loadDotEnv();

const port = Number(process.env.PORT ?? "3000");
const pg = createPgClient(getDatabaseUrl());
const mode = process.env.VIRALITY_MEDIA_MODE ?? "stub";
if (mode !== "stub" && mode !== "node") {
  throw new Error("VIRALITY_MEDIA_MODE must be stub or node in the Node app.");
}
const nodeMedia = mode === "node" ? makeNodeMediaAdapters(pg, {
  speechToText: await createLocalSpeechToText(process.env),
  rootDir: resolve(process.env.VIRALITY_MEDIA_ROOT ?? "tmp/source-media"),
  youtube: {
    apiKey: process.env.YOUTUBE_METADATA_API_KEY,
    enableYtdlp: process.env.ENABLE_YTDLP === "true",
    enableCaptionLookup: process.env.YOUTUBE_ALLOW_CAPTION_LOOKUP === "true",
    youtubeDownloadPermission: process.env.YOUTUBE_DOWNLOAD_PERMISSION === "true",
    permittedVideoIds: new Set((process.env.YOUTUBE_APPROVED_VIDEO_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean))
  }
}) : undefined;

const instance = createApp({ pg, ...nodeMedia?.overrides });

serve({
  fetch: instance.app.fetch,
  port,
  hostname: "127.0.0.1"
});

if (nodeMedia) {
  let cleaning = false;
  const clean = async () => {
    if (cleaning) return;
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
