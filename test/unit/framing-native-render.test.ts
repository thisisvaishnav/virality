import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { NodeClipRenderAdapter } from "../../src/server/adapters/node-clip-render.js";
import type { FramingTemplateV1 } from "../../src/shared/framing.js";

const nativeAvailable = ["ffmpeg", "ffprobe"].every((exe) => {
  try {
    execFileSync(exe, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
});

function sampleRgb(file: string, width: number, height: number, atSec: number, x: number, y: number): [number, number, number] {
  const raw = execFileSync("ffmpeg", [
    "-v", "error", "-ss", String(atSec), "-i", file, "-frames:v", "1", "-an",
    "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"
  ], { maxBuffer: 8 * 1024 * 1024 });
  const idx = (y * width + x) * 3;
  return [raw[idx] ?? 0, raw[idx + 1] ?? 0, raw[idx + 2] ?? 0];
}

function countBrightInBand(
  file: string,
  width: number,
  height: number,
  atSec: number,
  topFrac: number,
  bottomFrac: number
): number {
  const raw = execFileSync("ffmpeg", [
    "-v", "error", "-ss", String(atSec), "-i", file, "-frames:v", "1", "-an",
    "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"
  ], { maxBuffer: 4 * 1024 * 1024 });
  let count = 0;
  for (let y = Math.floor(height * topFrac); y < Math.floor(height * bottomFrac); y += 1) {
    for (let x = Math.floor(width * 0.1); x < Math.floor(width * 0.9); x += 1) {
      if ((raw[y * width + x] ?? 0) > 190) count += 1;
    }
  }
  return count;
}

describe("Native stacked framing, banner, captions, and tracking", () => {
  it.skipIf(!nativeAvailable)("renders a moving muted bottom loop with the selected panel ratio and preserves source audio", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-background-"));
    try {
      const sourcePath = join(dir, "speaker.mp4");
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:r=24:d=8",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=8",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", sourcePath
      ]);
      const adapter = new NodeClipRenderAdapter({
        resolveSource: async () => ({ path: sourcePath, durationSec: 8, inputFormat: "mov" })
      });
      const probe = (file: string) => JSON.parse(execFileSync("ffprobe", [
        "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", file
      ], { encoding: "utf8" })) as {
        format: { duration: string }; streams: { codec_type: string; width?: number; height?: number }[];
      };
      const audio = (file: string) => execFileSync("ffmpeg", [
        "-v", "error", "-ss", "6", "-i", file, "-t", "0.10", "-vn",
        "-ar", "8000", "-ac", "1", "-f", "s16le", "pipe:1"
      ]);
      const baseline = {
        clipId: "baseline", sourceId: "source", title: "Speaker", startSec: 0, endSec: 7,
        aspectRatio: "9:16" as const, resolution: "720p" as const, watermarked: false,
        captionCues: [], cropOffsetX: 0
      };
      const render = async (file: string, input: Parameters<typeof adapter.renderClip>[0]) => {
        const result = await adapter.renderClip(input);
        if (!result.ok) throw new Error(result.reason);
        await writeFile(file, result.mediaBytes);
      };
      const baselineFile = join(dir, "source-only.mp4");
      const splitFile = join(dir, "split.mp4");
      await render(baselineFile, baseline);
      const split = {
        ...baseline, clipId: "split",
        background: { preset: "kinetic_abstract" as const, ratio: "60:40" as const },
        captionCues: [{ startSec: 0.1, endSec: 0.9, text: "SPEAKER CAPTION" }]
      };
      await render(splitFile, split);
      expect(probe(splitFile).streams).toEqual([{ codec_type: "video", width: 720, height: 1280 }, { codec_type: "audio" }]);
      expect(Number(probe(splitFile).format.duration)).toBeCloseTo(7, 1);
      expect(audio(splitFile)).toEqual(audio(baselineFile));
      expect(countBrightInBand(splitFile, 720, 1280, 0.5, 0.50, 0.58)).toBeGreaterThan(150);
      const top = sampleRgb(splitFile, 720, 1280, 1, 360, 750);
      const bottomFirst = sampleRgb(splitFile, 720, 1280, 1, 360, 800);
      const bottomFrame = (at: number) => execFileSync("ffmpeg", [
        "-v", "error", "-ss", String(at), "-i", splitFile, "-frames:v", "1", "-an",
        "-vf", "crop=720:512:0:768,scale=48:32", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"
      ]);
      expect(top[0]).toBeGreaterThan(200);
      expect(bottomFirst).not.toEqual(top);
      // Both samples are after the bundled five-second movie's first iteration.
      const a = bottomFrame(5.5);
      const b = bottomFrame(6.5);
      const changedPixels = a.reduce((count, v, index) => count + Number(Math.abs(v - b[index]!) > 8), 0);
      expect(changedPixels).toBeGreaterThan(30);
      expect(sampleRgb(baselineFile, 720, 1280, 6.5, 360, 800)[0]).toBeGreaterThan(200);
      const invalid = { ...split, background: { ...split.background, preset: "../source" as never } };
      expect(await adapter.renderClip(invalid)).toMatchObject({ ok: false, retryable: false });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it.skipIf(!nativeAvailable)("fits explicit slots using source display aspect without changing legacy crops", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-slot-sar-"));
    try {
      const sourcePath = join(dir, "wide-pixels.mp4");
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i",
        "color=blue:s=320x320:r=24:d=2,drawbox=x=120:y=0:w=80:h=320:color=red:t=fill,setsar=2",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", sourcePath
      ]);
      const adapter = new NodeClipRenderAdapter({
        resolveSource: async () => ({ path: sourcePath, durationSec: 2, inputFormat: "mov" })
      });
      const region = { id: "cam1", x: 0, y: 0, width: 1, height: 1 } as const;
      for (const explicit of [false, true]) {
        const result = await adapter.renderClip({
          clipId: String(explicit), sourceId: "source", title: "Slot", startSec: 0, endSec: 1,
          aspectRatio: "1:1", resolution: "720p", watermarked: false, captionCues: [], cropOffsetX: 0,
          framing: { version: 1, layout: "single", tracking: "off", regions: [
            explicit ? { ...region, fit: "slot" } : region
          ] }
        });
        if (!result.ok) throw new Error(result.reason);
        const file = join(dir, explicit ? "explicit.mp4" : "legacy.mp4");
        await writeFile(file, result.mediaBytes);
        const [red, , blue] = sampleRgb(file, 720, 720, 0.5, 220, 360);
        expect(explicit ? red : blue).toBeGreaterThan(180);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it.skipIf(!nativeAvailable)("contains free single and stacked crops without losing source edges", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-free-framing-"));
    try {
      const sourcePath = join(dir, "source.mp4");
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i",
        "color=blue:s=320x180:r=24:d=2,drawbox=x=160:y=0:w=160:h=180:color=red:t=fill",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", sourcePath
      ]);
      const adapter = new NodeClipRenderAdapter({
        resolveSource: async () => ({ path: sourcePath, durationSec: 2, inputFormat: "mov" })
      });
      const cam1 = { id: "cam1", x: 0, y: 0, width: 0.5, height: 0.5, fit: "free" } as const;
      const cam2 = { ...cam1, id: "cam2", x: 0.5 } as const;
      for (const layout of ["single", "stacked"] as const) {
        const result = await adapter.renderClip({
          clipId: layout, sourceId: "source", title: "Free", startSec: 0, endSec: 1,
          aspectRatio: "9:16", resolution: "720p", watermarked: false, captionCues: [], cropOffsetX: 0,
          framing: { version: 1, layout, tracking: "off", regions: layout === "single" ? [cam1] : [cam1, cam2] }
        });
        if (!result.ok) throw new Error(result.reason);
        const file = join(dir, `${layout}.mp4`);
        await writeFile(file, result.mediaBytes);
        expect(Math.max(...sampleRgb(file, 720, 1280, 0.5, 360, 10))).toBeLessThan(20);
        if (layout === "stacked") {
          expect(sampleRgb(file, 720, 1280, 0.5, 20, 320)[0]).toBeGreaterThan(180);
          expect(sampleRgb(file, 720, 1280, 0.5, 20, 960)[2]).toBeGreaterThan(180);
        } else {
          expect(sampleRgb(file, 720, 1280, 0.5, 20, 640)[2]).toBeGreaterThan(180);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it.skipIf(!nativeAvailable)(
    "renders Cam 2 on top, Cam 1 on bottom, seam banner, optional captions, and scene-cut warnings",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "virality-framing-native-"));
      try {
        // 3s source: first 1.5s is LEFT=BLUE (Cam 1) / RIGHT=RED (Cam 2),
        // then cut to WHITE: a luma change that exceeds the scene detector threshold.
        const sourcePath = join(dir, "two-cam.mp4");
        execFileSync("ffmpeg", [
          "-v", "error",
          "-f", "lavfi", "-i", "color=c=blue:s=640x720:r=24:d=1.5",
          "-f", "lavfi", "-i", "color=c=red:s=640x720:r=24:d=1.5",
          "-f", "lavfi", "-i", "color=c=white:s=1280x720:r=24:d=1.5",
          "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=3",
          "-filter_complex", "[0:v][1:v]hstack=inputs=2[first];[first][2:v]concat=n=2:v=1:a=0[v]",
          "-map", "[v]", "-map", "3:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
          sourcePath
        ]);

        const stacked: FramingTemplateV1 = {
          version: 1,
          layout: "stacked",
          tracking: "face",
          regions: [
            { id: "cam1", x: 0.05, y: 0.1, width: 0.4, height: 0.8 },
            { id: "cam2", x: 0.55, y: 0.1, width: 0.4, height: 0.8 }
          ]
        };

        const adapter = new NodeClipRenderAdapter({
          resolveSource: async () => ({ path: sourcePath, durationSec: 3, inputFormat: "mov" }),
          maxConcurrent: 1
        });

        // 1. Stacked with seam banner + captions ON + face tracking
        const withCaptions = await adapter.renderClip({
          clipId: "c1",
          sourceId: "s1",
          title: "Test",
          startSec: 0,
          endSec: 2.5,
          aspectRatio: "9:16",
          resolution: "720p",
          watermarked: false,
          captionCues: [{ startSec: 0.1, endSec: 2.2, text: "HELLO PODCAST" }],
          cropOffsetX: 0,
          framing: stacked,
          captionEnabled: true,
          bannerEnabled: true,
          bannerText: "TWO CAM HEADLINE TEST",
          appearance: {
            captionStyle: "clean_minimal",
            fontFamily: "Inter",
            primaryColor: "#ffffff",
            accentColor: "#c5fa52"
          }
        });
        if (!withCaptions.ok) throw new Error(withCaptions.reason);
        const withFile = join(dir, "stacked-on.mp4");
        await writeFile(withFile, withCaptions.mediaBytes);

        // Verify exact Cam 2 (RED) on TOP and Cam 1 (BLUE) on BOTTOM at t=0.5s
        const topRgb = sampleRgb(withFile, 720, 1280, 0.5, 360, 220);
        const bottomRgb = sampleRgb(withFile, 720, 1280, 0.5, 360, 960);
        expect(topRgb[0]).toBeGreaterThan(180); // Red channel strong on top
        expect(topRgb[2]).toBeLessThan(80);
        expect(bottomRgb[2]).toBeGreaterThan(180); // Blue channel strong on bottom
        expect(bottomRgb[0]).toBeLessThan(80);

        // Seam banner bright white pixels at center seam (y around 640)
        expect(countBrightInBand(withFile, 720, 1280, 0.5, 0.45, 0.55)).toBeGreaterThan(150);
        // Burned-in caption pixels near bottom safe zone
        const captionPixelsOn = countBrightInBand(withFile, 720, 1280, 0.5, 0.84, 0.96);
        expect(captionPixelsOn).toBeGreaterThan(120);

        // Audio synced to duration
        const probe = JSON.parse(execFileSync("ffprobe", [
          "-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height",
          "-of", "json", withFile
        ], { encoding: "utf8" })) as {
          format: { duration: string };
          streams: Array<{ codec_type: string; codec_name: string; width?: number; height?: number }>;
        };
        expect(Number(probe.format.duration)).toBeCloseTo(2.5, 1);
        expect(probe.streams.find((s) => s.codec_type === "video")).toMatchObject({ codec_name: "h264", width: 720, height: 1280 });
        expect(probe.streams.find((s) => s.codec_type === "audio")?.codec_name).toBe("aac");

        // Scene cut at ~1.5s emits warnings for BOTH cameras while keeping order
        expect(withCaptions.framingWarnings?.length).toBeGreaterThanOrEqual(2);
        expect(withCaptions.framingWarnings?.some((w) => w.cameraId === "cam1" && w.reason === "scene_cut")).toBe(true);
        expect(withCaptions.framingWarnings?.some((w) => w.cameraId === "cam2" && w.reason === "scene_cut")).toBe(true);

        // 2. Stacked with captions OFF (no banner either) -> zero bright pixels in caption band
        const noCaptions = await adapter.renderClip({
          clipId: "c2",
          sourceId: "s1",
          title: "Test",
          startSec: 0,
          endSec: 1.2,
          aspectRatio: "9:16",
          resolution: "720p",
          watermarked: false,
          captionCues: [{ startSec: 0.1, endSec: 1.0, text: "SHOULD NOT BURN" }],
          cropOffsetX: 0,
          framing: { ...stacked, tracking: "off" },
          captionEnabled: false,
          bannerEnabled: false,
          bannerText: null
        });
        if (!noCaptions.ok) throw new Error(noCaptions.reason);
        const noCapFile = join(dir, "stacked-off.mp4");
        await writeFile(noCapFile, noCaptions.mediaBytes);
        expect(countBrightInBand(noCapFile, 720, 1280, 0.5, 0.84, 0.96)).toBe(0);

        // 3. Invalid framing geometry rejected cleanly
        const bad = await adapter.renderClip({
          clipId: "c3",
          sourceId: "s1",
          title: "Bad",
          startSec: 0,
          endSec: 1.0,
          aspectRatio: "9:16",
          resolution: "720p",
          watermarked: false,
          captionCues: [],
          cropOffsetX: 0,
          framing: {
            version: 1,
            layout: "stacked",
            tracking: "off",
            regions: [{ id: "cam1", x: 0.9, y: 0, width: 0.5, height: 0.5 }]
          }
        });
        expect(bad.ok).toBe(false);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    30_000
  );
});
