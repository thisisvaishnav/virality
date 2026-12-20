import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { NodeClipRenderAdapter, selectOriginalVideoTrack } from "../../src/server/adapters/node-clip-render.js";
import { audioPeak, createTimedClipVideo, pickFrameColor } from "../helpers/timed-clip-fixture.js";
import type { RenderClipInput } from "../../src/server/adapters/ports.js";

const nativeAvailable = ["ffmpeg", "ffprobe"].every((exe) => {
  try {
    execFileSync(exe, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
});

const renderInput: RenderClipInput = {
  clipId: "clip",
  sourceId: "source",
  accountId: "account",
  workspaceId: "workspace",
  title: "A title not read by FFmpeg",
  startSec: 1,
  endSec: 3,
  aspectRatio: "9:16",
  resolution: "720p",
  watermarked: true,
  captionCues: [
    { startSec: 0, endSec: 0.5, text: "outside cue" },
    { startSec: 0.75, endSec: 1.75, text: "first cue" },
    { startSec: 2.5, endSec: 4, text: "<b>&{\\an9}safe</b>" }
  ],
  cropOffsetX: 40,
  appearance: {
    captionStyle: "bold_lime",
    fontFamily: "Inter",
    primaryColor: "#ffffff",
    accentColor: "#bef264"
  }
};

function inspect(file: string) {
  return JSON.parse(execFileSync("ffprobe", [
    "-v", "error", "-show_entries", "stream=codec_name,width,height,sample_aspect_ratio:format=duration",
    "-of", "json", file
  ], { encoding: "utf8" })) as {
    streams: Array<{ codec_name: string; width?: number; height?: number; sample_aspect_ratio?: string }>;
    format: { duration: string };
  };
}

function brightPixels(
  file: string, width: number, height: number, at = 0.25, top = 0, bottom = 0.2, left = 0.55
): number {
  const raw = execFileSync("ffmpeg", [
    "-v", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-an", "-c:v", "rawvideo",
    "-threads:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"
  ], { maxBuffer: 4 * 1024 * 1024 });
  let count = 0;
  for (let y = Math.floor(height * top); y < height * bottom; y += 1) {
    for (let x = Math.floor(width * left); x < width; x += 1) {
      if ((raw[y * width + x] ?? 0) > 160) count += 1;
    }
  }
  return count;
}

describe("Node clip rendering", () => {
  it.skipIf(!nativeAvailable)("renders independent source crops and preserves the full frame when selected", async () => {
    const directory = await mkdtemp(join(tmpdir(), "virality-layout-"));
    try {
      const source = join(directory, "source.mp4");
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:r=24,drawbox=x=160:y=0:w=160:h=180:color=blue:t=fill",
        "-f", "lavfi", "-i", "sine=frequency=1000", "-t", "4", "-c:v", "libx264", "-threads", "1", "-c:a", "aac", source
      ]);
      const adapter = new NodeClipRenderAdapter({ resolveSource: async () => ({ path: source, durationSec: 4, inputFormat: "mov" }) });
      const sample = (file: string, x: number, y: number, at: number) => execFileSync("ffmpeg", [
        "-v", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-an",
        "-vf", `crop=16:16:${x}:${y},scale=1:1,format=rgb24`, "-threads:v", "1", "-f", "rawvideo", "pipe:1"
      ]);
      const base = { ...renderInput, captionCues: [], watermarked: false };
      const splitLayout = {
        mode: "top-bottom" as const,
        top: { x: 0.5, y: 0, width: 0.5, height: 0.79 },
        bottom: { x: 0, y: 0, width: 0.5, height: 0.79 }
      };
      const splitRequest = { ...base, clipLayout: splitLayout };
      const split = await adapter.renderClip(splitRequest);
      if (!split.ok) throw new Error(split.reason);
      const splitFile = join(directory, "split.mp4");
      await writeFile(splitFile, split.mediaBytes);
      expect(inspect(splitFile).streams.map((s) => s.codec_name)).toEqual(["h264", "aac"]);
      for (const at of [0.25, 1.5]) {
        expect(sample(splitFile, 350, 300, at)[2]).toBeGreaterThan(200);
        expect(sample(splitFile, 350, 950, at)[0]).toBeGreaterThan(200);
      }
      const fullLayout = { mode: "full-frame" as const };
      const fullRequest = { ...base, clipLayout: fullLayout };
      const full = await adapter.renderClip(fullRequest);
      if (!full.ok) throw new Error(full.reason);
      const fullFile = join(directory, "full.mp4");
      await writeFile(fullFile, full.mediaBytes);
      expect(sample(fullFile, 10, 630, 0.25)[0]).toBeGreaterThan(200);
      expect(sample(fullFile, 690, 630, 0.25)[2]).toBeGreaterThan(200);
      expect(Math.max(...sample(fullFile, 350, 10, 0.25))).toBeLessThan(20);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it("chooses the highest frame dimensions within the bound rather than the first track", () => {
    const low = { index: 0, width: 854, height: 480, disposition: { default: 1 } };
    const high = { index: 2, width: 7680, height: 4320 };
    const tooLarge = { index: 3, width: 12000, height: 6000 };
    expect(selectOriginalVideoTrack([low, high, tooLarge])).toBe(high);
    expect(selectOriginalVideoTrack([tooLarge, low])).toBe(low);
    expect(selectOriginalVideoTrack([tooLarge])).toBeUndefined();
    expect(selectOriginalVideoTrack([{ ...low, index: 4, disposition: { default: 0 } }, low])).toBe(low);
  });

  it.skipIf(!nativeAvailable && process.env.VIRALITY_REAL_MEDIA_TESTS !== "1")("renders real paid and trial MP4, relative cues and the trial-only watermark", async () => {
    const directory = await mkdtemp(join(tmpdir(), "virality-render-fixture-"));
    try {
      const source = join(directory, "clip's source.mp4");
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=320x180:r=24",
        "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=44100",
        "-t", "4", "-c:v", "libx264", "-threads", "1", "-c:a", "aac", source
      ]);
      const resolveSource = vi.fn(async () => ({ path: source, durationSec: 4, inputFormat: "mov" as const }));
      const adapter = new NodeClipRenderAdapter({ resolveSource, maxConcurrent: 1 });
      const trial = await adapter.renderClip(renderInput);
      const paid = await adapter.renderClip({
        ...renderInput, aspectRatio: "16:9", resolution: "1080p", watermarked: false
      });
      if (!trial.ok || !paid.ok) throw new Error(JSON.stringify({ trial, paid }));
      expect(resolveSource).toHaveBeenCalledWith({ sourceId: "source", accountId: "account", workspaceId: "workspace" });
      expect(trial.vttContent).toBe(paid.vttContent);
      expect(trial.vttContent).toContain("00:00:00.000 --> 00:00:00.750\nfirst cue");
      expect(trial.vttContent).toContain("00:00:01.500 --> 00:00:02.000\n&lt;b&gt;&amp;");
      expect(trial.vttContent).not.toContain("outside cue");

      const trialFile = join(directory, "trial.mp4");
      const paidFile = join(directory, "paid.mp4");
      await writeFile(trialFile, trial.mediaBytes);
      await writeFile(paidFile, paid.mediaBytes);
      for (const [path, width, height] of [[trialFile, 720, 1280], [paidFile, 1920, 1080]] as const) {
        const probe = inspect(path);
        expect(probe.streams[0]).toMatchObject({ codec_name: "h264", width, height, sample_aspect_ratio: "1:1" });
        expect(probe.streams[1]?.codec_name).toBe("aac");
        expect(Number(probe.format.duration)).toBeCloseTo(2, 1);
      }
      expect(brightPixels(trialFile, 720, 1280)).toBeGreaterThan(80);
      expect(brightPixels(paidFile, 1920, 1080)).toBe(0);
      // The VTT has a real 0.75–1.50s gap; the burned image must have it too.
      expect(brightPixels(paidFile, 1920, 1080, 0.25, 0.72, 1, 0)).toBeGreaterThan(80);
      expect(brightPixels(paidFile, 1920, 1080, 1, 0.72, 1, 0)).toBe(0);
      expect(brightPixels(paidFile, 1920, 1080, 1.75, 0.72, 1, 0)).toBeGreaterThan(80);

      const edited = await adapter.renderClip({ ...renderInput, startSec: 1.25, endSec: 2.75 });
      if (!edited.ok) throw new Error(edited.reason);
      expect(edited.vttContent).toContain("00:00:00.000 --> 00:00:00.500\nfirst cue");
      expect(edited.vttContent).toContain("00:00:01.250 --> 00:00:01.500");
      const tiny = await new NodeClipRenderAdapter({ resolveSource, maxOutputBytes: 256 }).renderClip(renderInput);
      expect(tiny.ok).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it.runIf(process.env.VIRALITY_REAL_HIGHRES_TESTS === "1")("renders a 4K VP9 WebM original to vertical H.264 MP4", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-webm-4k-"));
    try {
      const path = join(dir, "4k.webm");
      const out = join(dir, "vertical.mp4");
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=3840x2160:r=6:d=2",
        "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libvpx-vp9", "-threads:v", "2",
        "-cpu-used", "8", "-b:v", "0", "-crf", "40", "-c:a", "libopus", path
      ]);
      const resolveSource = async () => ({ path, durationSec: 2, inputFormat: "matroska" as const });
      const input = { ...renderInput, startSec: 0.25, endSec: 1.65, resolution: "1080p" as const };
      const result = await new NodeClipRenderAdapter({ resolveSource, allow8k: true }).renderClip(input);
      if (!result.ok) throw new Error(result.reason);
      expect(result.vttContent).toContain("first cue");
      await writeFile(out, result.mediaBytes);
      expect(inspect(out).streams).toEqual([
        expect.objectContaining({ codec_name: "h264", width: 1080, height: 1920 }),
        expect.objectContaining({ codec_name: "aac" })
      ]);
      execFileSync("ffmpeg", ["-v", "error", "-xerror", "-i", out, "-map", "0:v", "-map", "0:a", "-f", "null", "-"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it.runIf(process.env.VIRALITY_REAL_HIGHRES_TESTS === "1")("exports identical output when discarding 60 fps frames before spatial filters", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-4k60-"));
    try {
      const path = join(dir, "60fps.mp4");
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=3840x2160:r=60:d=2",
        "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-threads:v", "2",
        "-preset", "ultrafast", "-crf", "34", "-c:a", "aac", path
      ]);
      const resolveSource = async () => ({ path, durationSec: 2, inputFormat: "mov" as const });
      const input = { ...renderInput, startSec: 0.25, endSec: 1.65 };
      const before = await new NodeClipRenderAdapter({ resolveSource }).renderClip(input);
      const after = await new NodeClipRenderAdapter({ resolveSource, allow8k: true }).renderClip(input);
      if (!before.ok || !after.ok) throw new Error("Both render paths must succeed.");
      expect(after.vttContent).toBe(before.vttContent);
      expect(after.mediaBytes).toEqual(before.mediaBytes);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it.runIf(process.env.VIRALITY_REAL_HIGHRES_TESTS === "1")("renders 8K original frames, not a 480p proxy", async () => {
    const directory = await mkdtemp(join(tmpdir(), "virality-8k-"));
    try {
      const original = join(directory, "original.mp4");
      const proxy = join(directory, "proxy.mp4");
      const out = join(directory, "clip.mp4");
      const multi = join(directory, "preview-first.mp4");
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=7680x4320:r=6:d=3",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
        "-c:v", "libx264", "-threads:v", "1", "-preset", "ultrafast", "-crf", "34",
        "-c:a", "aac", original
      ]);
      execFileSync("ffmpeg", [
        "-v", "error", "-threads", "1", "-i", original, "-vf", "scale=854:480,setsar=1",
        "-c:v", "libx264", "-threads:v", "1", "-preset", "ultrafast", "-c:a", "copy", proxy
      ]);
      execFileSync("ffmpeg", [
        "-v", "error", "-i", proxy, "-i", original, "-map", "0:v", "-map", "1:v", "-map", "1:a",
        "-disposition:v:0", "default", "-disposition:v:1", "0", "-c", "copy", multi
      ]);
      const resolveAt = (path: string) => async () => ({ path, durationSec: 3, inputFormat: "mov" as const });
      const request = { ...renderInput, endSec: 2.75, resolution: "1080p" as const, watermarked: false };
      expect((await new NodeClipRenderAdapter({ resolveSource: resolveAt(original) }).renderClip(request)).ok).toBe(false);

      const high = await new NodeClipRenderAdapter({ resolveSource: resolveAt(original), allow8k: true }).renderClip(request);
      const low = await new NodeClipRenderAdapter({ resolveSource: resolveAt(proxy), allow8k: true }).renderClip(request);
      const mixed = await new NodeClipRenderAdapter({ resolveSource: resolveAt(multi), allow8k: true }).renderClip(request);
      if (!high.ok || !low.ok || !mixed.ok) throw new Error("Original, mixed input and control must render.");
      expect(mixed.vttContent).toBe(high.vttContent);
      expect(high.vttContent).toBe(low.vttContent);
      expect(high.vttContent).toContain("first cue");
      await writeFile(out, high.mediaBytes);
      const lowPath = join(directory, "low-clip.mp4");
      await writeFile(lowPath, low.mediaBytes);
      const frames = (path: string) => execFileSync("ffmpeg", [
        "-v", "error", "-i", path, "-an", "-f", "framemd5", "-"
      ], { encoding: "utf8" });
      const mixedPath = join(directory, "mixed-clip.mp4");
      await writeFile(mixedPath, mixed.mediaBytes);
      expect(frames(out)).not.toBe(frames(lowPath));
      expect(frames(out)).toBe(frames(mixedPath));
      const resultProbe = inspect(out);
      expect(resultProbe.streams[0]).toMatchObject({ codec_name: "h264", width: 1080, height: 1920 });
      expect(resultProbe.streams[1]?.codec_name).toBe("aac");
      expect(Number(resultProbe.format.duration)).toBeCloseTo(1.75, 1);
      execFileSync("ffmpeg", ["-v", "error", "-i", out, "-map", "0:v", "-map", "0:a", "-f", "null", "-"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it.runIf(nativeAvailable)("late_moment_keeps_video_audio_and_captions_aligned", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-late-moment-"));
    try {
      const path = join(dir, "segment.mkv");
      const out = join(dir, "clip.mp4");
      const commandLog = join(dir, "arguments");
      const ffmpegPath = join(dir, "logged-ffmpeg");
      await writeFile(ffmpegPath, `#!/bin/sh\nprintf '%s\\n' "$@" > '${commandLog}'\nexec ffmpeg "$@"\n`, { mode: 0o700 });
      createTimedClipVideo(path, "320x180", true);
      const resolveSource = vi.fn(async () => { throw new Error("Unexpected full source lookup"); });
      const dispose = vi.fn(() => rm(path, { force: true }));
      const fetch = vi.fn(async () => ({ path, inputFormat: "matroska" as const, durationSec: 37,
        sourceTimeAtLocalZeroSec: 1086.5, dispose }));
      const adapter = new NodeClipRenderAdapter({ resolveSource, ffmpegPath, youtube: {
        authorize: async () => true, fetch
      } });
      const result = await adapter.renderClip({
        ...renderInput, startSec: 1090, endSec: 1120, aspectRatio: "16:9", watermarked: false,
        youtubeSource: { videoId: "sample00001", language: "en" },
        captionCues: [{ startSec: 1092, endSec: 1092.8, text: "Aligned caption" }]
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.reason);
      const args = (await readFile(commandLog, "utf8")).split("\n");
      expect(args[args.indexOf("-ss") + 1]).toBe("3.500000");
      expect(args[args.indexOf("-t") + 1]).toBe("30.000000");
      expect(result.vttContent).toContain("00:00:02.000 --> 00:00:02.800\nAligned caption");
      expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        videoId: "sample00001", language: "en", startSec: 1090, endSec: 1120, resolution: "720p"
      }));
      expect(resolveSource).not.toHaveBeenCalled();
      expect(dispose).toHaveBeenCalledOnce();
      await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
      await writeFile(out, result.mediaBytes);
      expect(Number(inspect(out).format.duration)).toBeCloseTo(30, 1);
      const [red, , blue] = pickFrameColor(out, 0);
      expect(red).toBeGreaterThan(160);
      expect(blue).toBeLessThan(35);
      expect(pickFrameColor(out, 29.93)[2]).toBeGreaterThan(160);
      expect(pickFrameColor(out, 2.1)[1]).toBeGreaterThan(50);
      expect(audioPeak(out, 1.75)).toBeLessThan(500);
      expect(audioPeak(out, 2.1)).toBeGreaterThan(8000);
      expect(audioPeak(out, 2.52)).toBeLessThan(500);
      expect(brightPixels(out, 1280, 720, 1.8, 0.72, 1, 0)).toBe(0);
      expect(brightPixels(out, 1280, 720, 2.2, 0.72, 1, 0)).toBeGreaterThan(80);
      expect(brightPixels(out, 1280, 720, 3.0, 0.72, 1, 0)).toBe(0);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 60_000);

  it.each(["incomplete segment", "encode failure", "cancelled"])("disposes fetched media on %s", async (failure) => {
    const dir = await mkdtemp(join(tmpdir(), "virality-render-dispose-"));
    try {
      const path = join(dir, "segment.mkv");
      await writeFile(path, "Unused placeholder for failed render.");
      const abort = new AbortController();
      const dispose = vi.fn(() => rm(path, { force: true }));
      const resolveSource = vi.fn(async () => { throw new Error("Unexpected source fallback"); });
      const fetch = vi.fn(async () => {
        if (failure === "cancelled") abort.abort();
        return { path, inputFormat: "matroska" as const, sourceTimeAtLocalZeroSec: 1086.5,
          durationSec: failure === "incomplete segment" ? 33.49 : 37, dispose };
      });
      const adapter = new NodeClipRenderAdapter({ resolveSource, ffmpegPath: "/usr/bin/false",
        youtube: { authorize: async () => true, fetch } });
      const output = await adapter.renderClip({
        ...renderInput, startSec: 1090, endSec: 1120, signal: abort.signal,
        youtubeSource: { videoId: "sample00001", language: "en" }
      });
      const reason = failure === "incomplete segment" ? /does not cover/ : failure === "cancelled" ? /cancelled/ : /could not be rendered/;
      expect(output).toMatchObject({ ok: false, reason: expect.stringMatching(reason) });
      expect(dispose).toHaveBeenCalledOnce();
      expect(resolveSource).not.toHaveBeenCalled();
      expect(await readdir(dir)).toEqual([]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("requests only scoped source resolution and rejects out-of-range input before encoding", async () => {
    const resolveSource = vi.fn(async () => ({
      path: "/does-not-need-to-exist", durationSec: 2, inputFormat: "mov" as const
    }));
    const adapter = new NodeClipRenderAdapter({ resolveSource });
    expect((await adapter.renderClip({ ...renderInput, startSec: Number.NaN })).ok).toBe(false);
    expect(resolveSource).not.toHaveBeenCalled();
    expect((await adapter.renderClip(renderInput)).ok).toBe(false);
    expect(resolveSource).toHaveBeenCalledExactlyOnceWith({
      sourceId: "source", accountId: "account", workspaceId: "workspace"
    });
  });
});
