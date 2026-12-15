import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { createLocalSpeechToText, LocalWhisperAdapter, localWhisperThreads, parseWhisperCues } from "../../src/server/adapters/node-whisper.js";

const exec = promisify(execFile);
const media = process.env.VIRALITY_REAL_MEDIA_TESTS === "1";
const real = process.env.VIRALITY_REAL_STT === "1";
const params = { sourceId: "fixture", language: "en", inputFormat: "mov" as const, timeframeStartSec: 1, timeframeEndSec: 4 };
const json = JSON.stringify({ transcription: [
  { offsets: { from: 900, to: 1200 }, text: "Second." },
  { offsets: { from: 100, to: 900 }, text: " First." },
  { offsets: { from: 1800, to: 2500 }, text: "[MUSIC]" }
] });

describe("local Whisper", () => {
  it("caps native Whisper threads to the CPU affinity and accepts a lower worker budget", () => {
    expect(localWhisperThreads(undefined, 2)).toBe(2);
    expect(localWhisperThreads(undefined, 16)).toBe(4);
    expect(localWhisperThreads("4", 2)).toBe(2);
    expect(localWhisperThreads(" 1 ", 2)).toBe(1);
    for (const invalid of ["0", "5", "2.5", "auto"]) {
      expect(() => localWhisperThreads(invalid, 2)).toThrow("WHISPER_THREADS");
    }
  });

  it("converts milliseconds, sorts, clips malformed bounds, and skips non-speech labels", () => {
    expect(parseWhisperCues(json, 10, 11)).toEqual([
      { startSec: 10.1, endSec: 10.9, text: "First." },
      { startSec: 10.9, endSec: 11, text: "Second." }
    ]);
    expect(() => parseWhisperCues('{"transcription":[{"text":"bad"}]}', 0, 1)).toThrow();
  });

  it("does not return English-only output for explicitly unsupported language", () => {
    const englishOnly = JSON.stringify({ ...JSON.parse(json), model: { multilingual: false } });
    expect(parseWhisperCues(englishOnly, 0, 3, "hi")).toEqual([]);
    expect(parseWhisperCues(englishOnly, 0, 3, "en")).toHaveLength(2);
  });

  it("reports disabled STT and returns no cues when configuration is missing", async () => {
    const report = vi.fn();
    const adapter = await createLocalSpeechToText({ WHISPER_MODEL_PATH: "/missing-model.ggml" }, report);
    expect(report).toHaveBeenCalledWith(expect.stringContaining("unavailable"));
    await expect(adapter.transcribe({ ...params, path: "/not-read.mp4" })).resolves.toEqual([]);
  });

  it.runIf(media)("extracts local 16 kHz mono PCM and parses a fake Whisper executable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-fake-whisper-"));
    try {
      const path = join(dir, "source.mp4");
      const binary = join(dir, "fake-whisper");
      const tempRoot = join(dir, "scratch");
      await mkdir(tempRoot);
      await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=s=128x72:d=5", "-f", "lavfi", "-i", "sine=d=5", "-c:v", "libx264", "-c:a", "aac", path]);
      await writeFile(binary, [
        "#!/bin/sh", "set -eu",
        'while [ "$#" -gt 0 ]; do case "$1" in -f) wav="$2"; shift;; -t) threads="$2"; shift;; --output-file) output="$2"; shift;; esac; shift; done',
        'test "$threads" = 1',
        'test "$(ffprobe -v error -show_entries stream=sample_rate,channels -of csv=p=0 "$wav")" = "16000,1"',
        'cat > "$output.json" <<\'JSON\'', json, "JSON", ""
      ].join("\n"), { mode: 0o700 });
      const adapter = new LocalWhisperAdapter({ binary, model: join(dir, "dummy-model"), tempRoot, threads: 1 });
      await expect(adapter.transcribe({ ...params, path })).resolves.toEqual([
        { startSec: 1.1, endSec: 1.9, text: "First." },
        { startSec: 1.9, endSec: 2.2, text: "Second." }
      ]);
      expect(await readdir(tempRoot)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.runIf(media)("streams a long fixture in bounded chunks, cleans up, and aborts native work", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-long-whisper-"));
    try {
      const path = join(dir, "long.mp4");
      const binary = join(dir, "fake-whisper");
      const tempRoot = join(dir, "scratch");
      await mkdir(tempRoot);
      await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=s=32x32:r=1:d=125",
        "-f", "lavfi", "-i", "sine=sample_rate=16000:d=125", "-c:v", "libx264", "-c:a", "aac", path]);
      await writeFile(binary, [
        "#!/bin/sh", "set -eu",
        'while [ "$#" -gt 0 ]; do case "$1" in -f) wav="$2"; shift;; --output-file) output="$2"; shift;; esac; shift; done',
        'test "$(wc -c < "$wav")" -lt 2200000',
        'echo \'{"transcription":[{"offsets":{"from":4500,"to":5500},"text":"Test speech."}]}\' > "$output.json"'
      ].join("\n"), { mode: 0o700 });
      const adapter = new LocalWhisperAdapter({ binary, model: join(dir, "no-model"), tempRoot });
      const onProgress = vi.fn(async (_fraction: number) => {});
      const request = { ...params, path, timeframeStartSec: 0, timeframeEndSec: 125, onProgress };
      const result = await adapter.transcribe(request);
      expect(result.map((cue) => cue.startSec)).toEqual([4.5, 61.5, 121.5]);
      expect(onProgress.mock.calls.map(([value]) => value)).toEqual([60 / 125, 120 / 125, 1]);
      expect(await readdir(tempRoot)).toEqual([]);

      await writeFile(binary, "#!/bin/sh\nexit 41\n");
      await expect(adapter.transcribe(request)).rejects.toThrow("could not process");
      expect(await readdir(tempRoot)).toEqual([]);

      await writeFile(binary, "#!/bin/sh\nexec /bin/sleep 20\n");
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 400);
      try {
        await expect(adapter.transcribe({ ...request, signal: abort.signal })).rejects.toThrow("cancelled");
      } finally {
        clearTimeout(timer);
      }
      const bounded = new LocalWhisperAdapter({ binary, model: join(dir, "no-model"), tempRoot, timeoutMs: 700 });
      await expect(bounded.transcribe(request)).rejects.toThrow("could not process");
      expect(await readdir(tempRoot)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it.runIf(media)("skips Whisper on silent audio and rejects corrupt source bytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-silent-whisper-"));
    try {
      const silent = join(dir, "silence.mp4");
      await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=s=32x32:r=1:d=5",
        "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=5", "-c:v", "libx264", "-c:a", "aac", silent]);
      const tempRoot = join(dir, "scratch");
      await mkdir(tempRoot);
      const adapter = new LocalWhisperAdapter({ binary: "/usr/bin/false", model: join(dir, "unused"), tempRoot });
      await expect(adapter.transcribe({ ...params, path: silent })).resolves.toEqual([]);
      const corrupt = join(dir, "invalid.mp4");
      await writeFile(corrupt, "not a video");
      await expect(adapter.transcribe({ ...params, path: corrupt })).rejects.toThrow("could not process");
      expect(await readdir(tempRoot)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.runIf(media)("audio_excerpt_restores_source_time", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-excerpt-whisper-"));
    try {
      const path = join(dir, "excerpt.m4a");
      const binary = join(dir, "fake-whisper");
      const tempRoot = join(dir, "scratch");
      await mkdir(tempRoot);
      await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=sample_rate=16000:d=10", "-c:a", "aac", path]);
      await writeFile(binary, [
        "#!/bin/sh", "set -eu",
        'while [ "$#" -gt 0 ]; do case "$1" in -f) wav="$2"; shift;; --output-file) out="$2"; shift;; esac; shift; done',
        'test "$(ffprobe -v error -show_entries stream=sample_rate,channels -of csv=p=0 "$wav")" = "16000,1"',
        `echo '{"transcription":[{"offsets":{"from":5000,"to":6000},"text":"Verified excerpt speech."}]}' > "$out.json"`
      ].join("\n"), { mode: 0o700 });
      const adapter = new LocalWhisperAdapter({ binary, model: "/unused", tempRoot, threads: 1 });
      expect(await adapter.transcribeExcerpt({
        sourceId: "fixture", language: "en", path, inputFormat: "mov", sourceStartSec: 600, sourceEndSec: 610
      })).toEqual([{ startSec: 605, endSec: 606, text: "Verified excerpt speech." }]);
      expect(await readdir(tempRoot)).toEqual([]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it.runIf(real)("recognizes actual timed speech offline on a supplied local video", async () => {
    const path = process.env.VIRALITY_STT_SAMPLE;
    if (!path) throw new Error("Set VIRALITY_STT_SAMPLE to a local MP4.");
    const report = vi.fn();
    const adapter = await createLocalSpeechToText(process.env, report);
    expect(report).toHaveBeenCalledWith("Local speech-to-text enabled.");
    const { stdout } = await exec("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]);
    const duration = Number(stdout.trim());
    expect(duration).toBeGreaterThan(0);
    const cues = await adapter.transcribe({ ...params, path, timeframeStartSec: 0, timeframeEndSec: duration });
    expect(cues.length).toBeGreaterThan(0);
    for (const [i, cue] of cues.entries()) {
      expect(cue.startSec).toBeGreaterThanOrEqual(cues[i - 1]?.startSec ?? 0);
      expect(cue.endSec).toBeGreaterThan(cue.startSec);
      expect(cue.endSec).toBeLessThanOrEqual(duration);
    }
  }, 180_000);
  it.runIf(real)("recognizes actual speech from an audio-only excerpt on the original timeline", async () => {
    const source = process.env.VIRALITY_STT_SAMPLE;
    if (!source) throw new Error("Set VIRALITY_STT_SAMPLE to an authorized local speech fixture.");
    const dir = await mkdtemp(join(tmpdir(), "virality-real-speech-excerpt-"));
    try {
      const path = join(dir, "audio.m4a");
      await exec("ffmpeg", ["-v", "error", "-ss", "12", "-i", source, "-t", "18", "-vn", "-c:a", "aac", "-b:a", "64k", path]);
      const adapter = await createLocalSpeechToText(process.env, vi.fn());
      expect(adapter.transcribeExcerpt).toBeTypeOf("function");
      const cues = await adapter.transcribeExcerpt!({
        sourceId: "real-fixture", language: "en", path, inputFormat: "mov",
        sourceStartSec: 600, sourceEndSec: 618
      });
      expect(cues.length).toBeGreaterThan(0);
      expect(cues.every((cue, index) =>
        cue.startSec >= (cues[index - 1]?.endSec ?? 600) && cue.endSec > cue.startSec && cue.endSec <= 618
      )).toBe(true);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 60_000);

});
