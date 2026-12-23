import { createServer } from "vite";
import { acquireLocalYouTubePreview, transcribeLocalPreview, validateLocalPreviewRequest } from "./preview-youtube.mjs";

const host = "127.0.0.1";
const port = 5174;
const origin = `http://${host}:${port}`;
let active = false;
let cached;

async function payload(request) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 4096) throw new Error("Preview request is too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function json(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}

const server = await createServer({
  define: { __LOCAL_YOUTUBE_PREVIEW_SERVER__: "true" },
  server: { host, port, strictPort: true, open: "/preview-540.html" },
  plugins: [{ name: "local-preview-540", configureServer(vite) {
    vite.middlewares.use(async (request, response, next) => {
      const path = request.url?.split("?")[0];
      if (path !== "/api/dev/youtube-preview" && path !== "/api/dev/youtube-preview/transcript") return next();
      if (request.headers.host !== `${host}:${port}` || request.headers.origin !== origin || request.method !== "POST" ||
          request.headers["content-type"] !== "application/json") return json(response, 403, { error: "Local preview requests only." });
      if (active) return json(response, 409, { error: "Another local preview operation is running." });
      active = true;
      const controller = new AbortController();
      response.on("close", () => { if (!response.writableEnded) controller.abort(); });
      try {
        const { url, startSec, endSec } = await payload(request);
        const validated = validateLocalPreviewRequest(url, startSec, endSec);
        const key = `${validated.videoId}:${startSec}:${endSec}`;
        if (!cached || cached.key !== key || cached.expiresAt <= Date.now()) {
          if (path.endsWith("/transcript")) return json(response, 409, { error: "Prepare the framed preview first." });
          cached = undefined;
          const clip = await acquireLocalYouTubePreview({ ...validated, signal: controller.signal });
          cached = { key, clip, expiresAt: Date.now() + 300_000 };
        }
        if (path.endsWith("/transcript")) {
          cached.cues ??= await transcribeLocalPreview(cached.clip, controller.signal);
          return json(response, 200, { cues: cached.cues });
        }
        response.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": cached.clip.mediaBytes.byteLength,
          "Cache-Control": "no-store" });
        response.end(Buffer.from(cached.clip.mediaBytes));
      } catch (error) {
        if (!response.destroyed) json(response, 400, { error: error instanceof Error ? error.message : "Preview failed." });
      } finally { active = false; }
    });
  } }]
});
setInterval(() => { if (!active && cached?.expiresAt <= Date.now()) cached = undefined; }, 15_000).unref();
await server.listen();
console.log(`Open ${origin}/preview-540.html`);
