import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { EngineJobStore } from "../src/pipeline.js";
import {
  createSyntheticMediaFixture,
  SYNTHETIC_DURATION_SEC,
  SYNTHETIC_FRAME_RATE,
  SYNTHETIC_TRANSCRIPT,
  SYNTHETIC_TRANSCRIPT_TEXT
} from "./media-fixture.js";

const execFileAsync = promisify(execFile);
const providerKeys = ["OPENAI_API_KEY", "GEMINI_API_KEY"] as const;

interface ProbeStream {
  codec_type: string;
  codec_name: string;
  width?: number;
  height?: number;
  nb_read_frames?: string;
}

interface MediaProbe {
  streams: ProbeStream[];
  format: { duration?: string; format_name: string };
}

async function inspect(path: string): Promise<MediaProbe> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "error", "-protocol_whitelist", "file,pipe", "-count_frames",
    "-show_streams", "-show_format", "-of", "json", path
  ], { timeout: 30_000 });
  return JSON.parse(stdout) as MediaProbe;
}

async function main(): Promise<void> {
  const tempDir = await mkdtemp(join(tmpdir(), "virality-engine-smoke-"));
  const originalFetch = globalThis.fetch;
  const savedKeys = providerKeys.map((key) => [key, process.env[key]] as const);
  let networkAttempts = 0;
  const denyNetwork = async (): Promise<never> => {
    networkAttempts++;
    throw new Error("Network is disabled for the real-media smoke test.");
  };

  try {
    for (const key of providerKeys) delete process.env[key];
    globalThis.fetch = denyNetwork;
    const sourcePath = await createSyntheticMediaFixture(tempDir);
    const store = new EngineJobStore(join(tempDir, "jobs"));
    const job = await store.runJobSync({
      uploadedFile: { fileName: "synthetic-source.mp4", bytes: await readFile(sourcePath) },
      title: "Original synthetic media",
      rawTranscript: SYNTHETIC_TRANSCRIPT,
      fetchImpl: denyNetwork,
      youTubeFetcher: denyNetwork,
      options: {
        maxClips: 1, minDurationSec: 5, maxDurationSec: 8,
        aspectRatio: "9:16", hookStyle: "question",
        includeHookOverlay: false, language: "en"
      }
    });
    assert.equal(job.status, "completed", job.error ?? job.stageMessage);
    assert.equal(job.warning, null);
    assert.equal(job.metadata?.sourceType, "upload");
    assert.equal(job.metadata.durationSec, SYNTHETIC_DURATION_SEC);
    assert.deepEqual(job.transcriptCues, [{ startSec: 2, endSec: 8, text: SYNTHETIC_TRANSCRIPT_TEXT }]);
    assert.equal(job.hooks.length, 1);
    assert.equal(job.clips.length, 1);
    const clip = job.clips[0]!;
    assert.deepEqual([clip.startSec, clip.endSec, clip.durationSec], [2, 8, 6]);
    assert.equal((await stat(clip.outputPath)).size, clip.sizeBytes);
    assert.ok(clip.sizeBytes > 0);

    const probe = await inspect(clip.outputPath);
    assert.ok(probe.format.format_name.split(",").includes("mp4"));
    assert.ok(Math.abs(Number(probe.format.duration) - 6) < 1 / SYNTHETIC_FRAME_RATE);
    const video = probe.streams.find((stream) => stream.codec_type === "video");
    const audio = probe.streams.find((stream) => stream.codec_type === "audio");
    const captions = probe.streams.find((stream) => stream.codec_type === "subtitle");
    assert.deepEqual([video?.codec_name, video?.width, video?.height], ["h264", 720, 1280]);
    assert.equal(Number(video?.nb_read_frames), 6 * SYNTHETIC_FRAME_RATE);
    assert.equal(audio?.codec_name, "aac");
    assert.ok(Number(audio.nb_read_frames) > 0);
    assert.equal(captions?.codec_name, "mov_text");

    // Decode the entire output; unlike checking the MP4 header, corrupt frames must fail.
    await execFileAsync("ffmpeg", [
      "-v", "error", "-nostdin", "-xerror", "-err_detect", "explode",
      "-protocol_whitelist", "file,pipe", "-i", clip.outputPath,
      "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"
    ], { timeout: 30_000 });
    const sidecar = await readFile(clip.vttPath, "utf8");
    assert.match(sidecar, /^WEBVTT\n\n/);
    assert.match(sidecar, /^00:00:00\.000 --> 00:00:06\.000$/m);
    assert.ok(sidecar.includes(SYNTHETIC_TRANSCRIPT_TEXT));
    const vtt = await inspect(clip.vttPath);
    assert.ok(vtt.streams.some((stream) => stream.codec_name === "webvtt"));
    const { stdout: embeddedVtt } = await execFileAsync("ffmpeg", [
      "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-i", clip.outputPath,
      "-map", "0:s:0", "-f", "webvtt", "-"
    ], { timeout: 30_000 });
    assert.ok(embeddedVtt.includes(SYNTHETIC_TRANSCRIPT_TEXT));
    const manifest = JSON.parse(await readFile(join(store.getJobDir(job.id), "hooks.json"), "utf8")) as {
      engineMode: string;
      clips: Array<{ outputFileName: string; vttFileName: string; durationSec: number }>;
    };
    assert.equal(manifest.engineMode, "heuristic");
    assert.equal(manifest.clips[0]?.outputFileName, clip.outputFileName);
    assert.equal(manifest.clips[0]?.vttFileName, clip.vttFileName);
    assert.equal(manifest.clips[0]?.durationSec, 6);
    assert.equal(networkAttempts, 0);
    console.log("PASS: uploaded bytes → 2–8 s clip; decoded 72 H.264 frames (720×1280), AAC, embedded captions and WebVTT sidecar. No provider calls.");
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of savedKeys) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(tempDir, { recursive: true, force: true });
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
