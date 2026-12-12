import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { NodeClipRenderAdapter } from "../../src/server/adapters/node-clip-render.js";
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
      expect(edited.vttContent).toContain("00:00:00.000 --> 00:00:00.500\\nfirst cue".replace("\\n", "\n"));
      expect(edited.vttContent).toContain("00:00:01.250 --> 00:00:01.500");
      const tiny = await new NodeClipRenderAdapter({ resolveSource, maxOutputBytes: 256 }).renderClip(renderInput);
      expect(tiny.ok).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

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
