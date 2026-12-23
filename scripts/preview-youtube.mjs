import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { AuthenticatedYouTubeSections } from "../src/server/adapters/node-youtube-sections.ts";
import { makeNodeYouTubePreview } from "../src/server/adapters/node-youtube-preview.ts";
import { NativeJobLimiter } from "../src/server/adapters/native-job-limiter.ts";
import { createLocalSpeechToText, LocalWhisperAdapter } from "../src/server/adapters/node-whisper.ts";
import { extractYouTubeVideoId } from "../src/shared/youtube.ts";
import { buildPreview540 } from "./build-preview-540.mjs";

async function executable(name, configured) {
  const candidates = configured ? [configured] : (process.env.PATH ?? "").split(delimiter).map(dir => join(dir, name));
  for (const path of candidates.filter(isAbsolute)) {
    try { await access(path, constants.X_OK); return path; } catch { /* Try the next PATH entry. */ }
  }
  throw new Error(`${name} is missing. Install it or configure its absolute executable path.`);
}

export function validateLocalPreviewRequest(url, startSec, endSec) {
  if (typeof url !== "string" || url.length > 2048) throw new Error("Enter a valid HTTPS YouTube video URL.");
  const videoId = extractYouTubeVideoId(url);
  if (!videoId || !/^[A-Za-z0-9_-]{11}$/u.test(videoId) || !url.startsWith("https://")) throw new Error("Enter a valid HTTPS YouTube video URL.");
  const parsed = new URL(url);
  if (parsed.username || parsed.password || parsed.port) throw new Error("Enter a valid HTTPS YouTube video URL.");
  if (!Number.isSafeInteger(startSec) || !Number.isSafeInteger(endSec) || startSec < 0 || endSec <= startSec || endSec - startSec > 60) {
    throw new Error("Choose a positive excerpt of at most 60 seconds using integer timestamps.");
  }
  return { videoId, url: `https://www.youtube.com/watch?v=${videoId}`, startSec, endSec };
}

export async function acquireLocalYouTubePreview({ url: inputUrl, startSec, endSec, signal: callerSignal }) {
  const { videoId, url } = validateLocalPreviewRequest(inputUrl, startSec, endSec);
  const cookieFile = process.env.VIRALITY_YOUTUBE_COOKIE_FILE;
  if (!cookieFile || !isAbsolute(cookieFile)) throw new Error("Set VIRALITY_YOUTUBE_COOKIE_FILE to an absolute private YouTube-only Netscape cookie file (mode 0600).");
  // Prefer the working full FFmpeg installation on this Mac without changing the system PATH.
  if (process.platform === "darwin") {
    try { await access("/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg", constants.X_OK);
      process.env.PATH = `/opt/homebrew/opt/ffmpeg-full/bin:${process.env.PATH ?? ""}`; } catch { /* Use the supplied PATH. */ }
  }
  const binary = await executable("yt-dlp", process.env.VIRALITY_YTDLP_BIN);
  const denoPath = await executable("deno", process.env.VIRALITY_DENO_BIN);
  for (const name of ["ffmpeg", "ffprobe", ...(process.platform === "linux" ? ["flock"] : [])]) {
    try { execFileSync(name, [name === "flock" ? "--version" : "-version"], { stdio: "ignore", timeout: 5000 }); }
    catch { throw new Error(`${name} is not working on PATH.`); }
  }
  const root = await mkdtemp(join(tmpdir(), "virality-local-youtube-"));
  let failureDetail;
  const provider = new AuthenticatedYouTubeSections({ binary, denoPath, cookieFile, tempRoot: root,
    shutdownSignal: callerSignal,
    onDiagnostic: ({ stage, status, elapsedMs, reason, incomingBytes }) => {
      const transferred = incomingBytes === undefined ? "" : `, ${(incomingBytes / 1024 ** 2).toFixed(2)} MiB received`;
      console.log(`[YouTube] ${stage}: ${status} (${elapsedMs}ms${transferred})${reason ? ` — ${reason}` : ""}`);
      if (status === "failed") failureDetail = `${stage}: ${reason ?? "failed"}`;
    } });
  try {
    await provider.verifySessionFile();
    // The acquisition already verifies fresh public metadata before and after
    // transfer. Avoid a third discovery before the first frame can be prepared.
    console.log(`Preparing ${startSec}–${endSec}s.`);
    // The offline diagnostic command allows a slower cold acquisition; the real
    // application's preview deadline remains unchanged. The byte cap still applies.
    const preview = makeNodeYouTubePreview({ scratchRoot: join(root, "scratch"), limiter: new NativeJobLimiter(1), timeoutMs: 90_000,
      onDiagnostic: ({ stage, status, reason }) => { console.log(`[Preview] ${stage}: ${status}${reason ? ` — ${reason}` : ""}`);
        if (status === "failed") failureDetail ??= `${stage}: ${reason ?? "failed"}`; },
      youtubeMoments: input => provider.fetchSection({ ...input, quality: 480 }) });
    const identity = randomUUID();
    const acquisitionStarted = performance.now();
    const result = await preview({ sourceId: identity, accountId: identity, workspaceId: identity,
      videoId, startSec, endSec, language: "auto", signal: AbortSignal.any([AbortSignal.timeout(90_000), ...(callerSignal ? [callerSignal] : [])]) });
    if (!result.ok) throw new Error(`${result.message}${failureDetail ? ` (${failureDetail})` : ""}`);
    console.log(`Extracted ${endSec - startSec}s (${Math.round(result.mediaBytes.byteLength / 1024)} KiB) in ${((performance.now() - acquisitionStarted) / 1000).toFixed(2)}s.`);
    const metadata = await provider.inspectUrl(url); // Reuses the post-transfer metadata cache.
    if (!metadata.ok || metadata.videoId !== videoId) throw new Error("YouTube access could not be verified after extraction.");
    return { title: metadata.title, videoId, startSec, endSec, mediaBytes: result.mediaBytes };
  } finally { await rm(root, { recursive: true, force: true }); }
}

// Decode the same extracted video for optional captions without fetching or encoding it again.
export async function transcribeLocalPreview(clip, signal) {
  const speech = await createLocalSpeechToText(process.env, console.info, signal);
  if (!(speech instanceof LocalWhisperAdapter)) throw new Error("Whisper is not configured for this local preview.");
  const root = await mkdtemp(join(tmpdir(), "virality-local-preview-stt-"));
  try {
    const path = join(root, "preview.mp4");
    await writeFile(path, clip.mediaBytes, { mode: 0o600 });
    const started = performance.now();
    const cues = (await speech.transcribe({ sourceId: randomUUID(), path, inputFormat: "mov", language: "auto", signal,
      timeframeStartSec: 0, timeframeEndSec: clip.endSec - clip.startSec })).map(cue => ({ ...cue,
      startSec: cue.startSec + clip.startSec, endSec: cue.endSec + clip.startSec }));
    console.log(`Transcribed ${cues.length} cues in ${((performance.now() - started) / 1000).toFixed(2)}s.`);
    return cues;
  } finally { await rm(root, { recursive: true, force: true }); }
}

async function main() {
  const [url, startArg = "0", endArg = "30", ...extra] = process.argv.slice(2);
  if (!url || extra.length) throw new Error('Usage: pnpm preview:youtube "https://www.youtube.com/watch?v=VIDEO_ID" [startSec] [endSec]');
  const clip = await acquireLocalYouTubePreview({ url, startSec: Number(startArg), endSec: Number(endArg) });
  let cues = [];
  try { cues = await transcribeLocalPreview(clip); } catch { console.warn("Transcription could not finish; the video preview is still available."); }
  await buildPreview540({ outputPath: "dist/youtube-preview-540.html", initialPreview: {
    mediaUrl: `data:video/mp4;base64,${Buffer.from(clip.mediaBytes).toString("base64")}`,
    title: clip.title, startSec: clip.startSec, endSec: clip.endSec, cues
  } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); } catch (error) { console.error(error instanceof Error ? error.message : "YouTube preview failed."); process.exitCode = 1; }
}
