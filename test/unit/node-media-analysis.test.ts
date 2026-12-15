import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NodeMediaAnalysisAdapter, NoopSpeechToTextAdapter } from "../../src/server/adapters/node-media-analysis.js";
import * as sourceMedia from "../../src/server/adapters/node-source-media.js";
import { loadYouTubeTranscript } from "../../src/server/services/youtube-transcript.js";
import type { TranscriptionScoringInput } from "../../src/server/adapters/ports.js";

const exec = promisify(execFile);
const input: TranscriptionScoringInput = {
  sourceId: "fixture", youtubeVideoId: null, title: "Synthetic video",
  timeframeStartSec: 2, timeframeEndSec: 8, clipType: "viral_clips", qualityMode: "balanced",
  language: "en", durationMode: "custom", durationMinSec: 5, durationMaxSec: 6
};
let dir: string;
let video: string;
async function fixture(audio: string, name: string) {
  const path = join(dir, name);
  await exec("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin",
    "-f", "lavfi", "-i", "color=black:s=128x128:r=12:d=10",
    "-f", "lavfi", "-i", audio, "-threads", "1", "-c:v", "mpeg4", "-c:a", "aac", "-t", "10", path]);
  return path;
}
const source = () => ({ path: video, durationSec: 10, inputFormat: "mov" as const });
const hasMediaBinaries = ["ffmpeg", "ffprobe"].every((command) => spawnSync(command, ["-version"]).status === 0);
describe.runIf(hasMediaBinaries || process.env.VIRALITY_REAL_MEDIA_TESTS === "1")("offline Node media analysis", () => {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "virality-media-analysis-"));
    video = await fixture("aevalsrc=if(between(t\\,2\\,8)\\,0.5*sin(2*PI*440*t)\\,0):s=8000:d=10", "tone.mp4");
  }, 15_000);
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  it("uses source and cached cues, never calls STT or network for cached speech", async () => {
    const fetch = vi.spyOn(global, "fetch").mockRejectedValue(new Error("Unexpected external request"));
    const transcribe = vi.fn(async () => { throw new Error("Unexpected transcription"); });
    const cue = { startSec: 0, endSec: 9, text: "Why does this work? Here are three practical improvements." };
    const resolveSource = vi.fn(async () => ({ ...source(), cues: [cue] }));
    try {
      const result = await new NodeMediaAnalysisAdapter({ resolveSource, speechToText: { transcribe } }).analyze({
        ...input, accountId: "account", workspaceId: "workspace", cachedCues: [cue]
      });
      expect(resolveSource).toHaveBeenCalledWith({ sourceId: "fixture", accountId: "account", workspaceId: "workspace" });
      expect(result.cues).toEqual([{ ...cue, startSec: 2, endSec: 8 }]);
      expect(result.candidates).toEqual([]); // The cached speech lies below the 15-second floor.
      expect(transcribe).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });
  it("uses local measured audio with honest copy and no fabricated transcript", async () => {
    const adapter = new NodeMediaAnalysisAdapter({ resolveSource: async () => source(), speechToText: new NoopSpeechToTextAdapter() });
    const result = await adapter.analyze({ ...input, timeframeStartSec: 1, timeframeEndSec: 9 });
    expect(result.cues).toEqual([]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({ transcriptExcerpt: "", isWeakerCandidate: true });
    expect(result.candidates[0]!.startSec).toBeCloseTo(2, 1);
    expect(result.candidates[0]!.endSec).toBeCloseTo(8, 1);
    expect(await adapter.analyze({ ...input, timeframeEndSec: 3 })).toEqual({ cues: [], candidates: [] });
  });
  it("accepts injected offline transcription, retains empty output for silence", async () => {
    const silent = await fixture("anullsrc=r=8000:cl=mono:d=10", "silent.mp4");
    const resolver = async () => ({ ...source(), path: silent });
    const transcribe = vi.fn(async () => [{ startSec: 1, endSec: 9, text: "Known offline test cue." }]);
    const result = await new NodeMediaAnalysisAdapter({ resolveSource: resolver, speechToText: { transcribe } }).analyze(input);
    expect(result.cues).toEqual([{ startSec: 2, endSec: 8, text: "Known offline test cue." }]);
    expect(transcribe).toHaveBeenCalledOnce();
    expect(await new NodeMediaAnalysisAdapter({ resolveSource: resolver }).analyze(input)).toEqual({ cues: [], candidates: [] });
  });
});

describe("authorized YouTube transcript scoring", () => {
  const remote = { kind: "youtube", videoId: "dQw4w9WgXcQ", durationSec: 1800 } as const;
  const window = { startSec: 600, endSec: 660 };
  const remoteInput = { ...input, youtubeVideoId: remote.videoId, timeframeStartSec: window.startSec,
    timeframeEndSec: window.endSec, durationMinSec: 15, durationMaxSec: 30 };
  const cues = [
    { startSec: 597, endSec: 605, text: "A complete sentence crossing the requested start." },
    { startSec: 612, endSec: 619, text: "The problem was we couldn't fit a full video on disk." },
    { startSec: 619, endSec: 630, text: "Instead, we fetched only the selected segment, which cut transfer by 90%." }
  ];
  const coveredInterval = { startSec: 597, endSec: 660, cues };

  for (const origin of ["cache", "captions"] as const) {
    it(origin === "cache" ? "cached_analysis_needs_no_video" : "captions_skip_transcription", async () => {
      const resolveSource = vi.fn(async () => { throw new Error("Unexpected file lookup or probe"); });
      const transcribe = vi.fn(async () => { throw new Error("Unexpected audio download or transcription"); });
      const getCaptions = vi.fn(async () => ({ language: "en", intervals: [coveredInterval] }));
      const network = vi.spyOn(global, "fetch").mockRejectedValue(new Error("Unexpected media download"));
      const adapter = new NodeMediaAnalysisAdapter({ resolveSource, speechToText: { transcribe } });
      const load = (cachedIntervals: unknown[]) => loadYouTubeTranscript({
        window, source: remote, language: "en", captions: { getCaptions }, cachedIntervals
      });
      try {
        const cached = origin === "cache" ? [coveredInterval] : [];
        const transcript = await load(cached);
        expect(transcript.missingIntervals).toEqual([]);
        const score = (captionCues: typeof cues) => adapter.analyze({
          ...remoteInput, youtubeTranscript: { durationSec: remote.durationSec, cues: captionCues }
        });
        const first = await score(transcript.cues);
        expect(first.cues).toEqual([{ ...cues[0], startSec: 600 }, ...cues.slice(1)]);
        expect(first.candidates.map(({ startSec, endSec }) => [startSec, endSec])).toEqual([[612, 630]]);
        expect(await score((await load([...cached, ...transcript.additions])).cues)).toEqual(first);
        expect(getCaptions).toHaveBeenCalledTimes(origin === "cache" ? 0 : 1);
        expect(resolveSource).not.toHaveBeenCalled();
        expect(transcribe).not.toHaveBeenCalled();
        expect(network).not.toHaveBeenCalled();
      } finally { network.mockRestore(); }
    });
  }

  it("preserves silence and combines only verified intervals, not the gaps between isolated cues", async () => {
    const getCaptions = vi.fn(async () => ({
      language: "en", intervals: [{ startSec: 620, endSec: 630, cues: [] }]
    }));
    const transcript = await loadYouTubeTranscript({
      window, source: remote, language: "en", captions: { getCaptions },
      cachedIntervals: [
        { startSec: 600, endSec: 610, cues: [] },
        { startSec: 645, endSec: 660, cues: [] },
        { startSec: 610, endSec: 645, cues: [{ startSec: 1, endSec: 5, text: "Invalid cache row" }] }
      ]
    });
    expect(transcript.additions).toEqual([{ startSec: 620, endSec: 630, cues: [] }]);
    expect(transcript.missingIntervals).toEqual([{ startSec: 610, endSec: 620 }, { startSec: 630, endSec: 645 }]);
    expect(transcript.cues).toEqual([]);
  });
});

it("trims Whisper overlap against captions without offsetting a source-time cue twice", async () => {
  const transcribeMissing = vi.fn(async () => [{
    startSec: 600, endSec: 610,
    cues: [{ startSec: 607, endSec: 610, text: "Whisper before the seam." }]
  }]);
  const transcript = await loadYouTubeTranscript({
    window: { startSec: 600, endSec: 630 }, language: "en",
    source: { kind: "youtube", videoId: "dQw4w9WgXcQ", durationSec: 1200 },
    cachedIntervals: [{
      startSec: 610, endSec: 630, cues: [{ startSec: 609, endSec: 615, text: "Preserved provider caption." }]
    }],
    captions: { getCaptions: async () => null }, transcribeMissing
  });
  expect(transcribeMissing).toHaveBeenCalledExactlyOnceWith([{ startSec: 600, endSec: 610 }]);
  expect(transcript.missingIntervals).toEqual([]);
  expect(transcript.cues).toEqual([
    { startSec: 607, endSec: 609, text: "Whisper before the seam." },
    { startSec: 609, endSec: 615, text: "Preserved provider caption." }
  ]);
});

describe("bounded speech-only YouTube excerpts", () => {
  it.runIf(hasMediaBinaries)("audio_excerpt_restores_source_time", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-youtube-audio-test-"));
    try {
      const path = join(dir, "track.m4a");
      await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=d=10", "-c:a", "aac", path]);
      const bytes = await readFile(path);
      const openAudio = vi.fn(async () => ({
        body: new Blob([new Uint8Array(bytes)]).stream(), startSec: 600, endSec: 610
      }));
      const provider = {
        listAudio: vi.fn(async () => [
          { id: "combined", kind: "video", container: "m4a", bitrateKbps: 64, seekable: true },
          { id: "high", kind: "audio", container: "m4a", bitrateKbps: 128, seekable: true },
          { id: "speech", kind: "audio", container: "m4a", bitrateKbps: 64, seekable: true }
        ]),
        openAudio
      };
      const transcribeExcerpt = vi.fn(async ({ sourceStartSec }: { sourceStartSec: number }) =>
        [{ startSec: sourceStartSec + 5, endSec: sourceStartSec + 6, text: "Five seconds in." }]);
      const adapter = new sourceMedia.NodeYouTubeAudioAdapter(provider, { transcribeExcerpt }, { tempRoot: dir });
      const result = await adapter.transcribe({
        source: { kind: "youtube", videoId: "dQw4w9WgXcQ", durationSec: 2000 }, sourceId: "fixture",
        language: "en", windows: [{ startSec: 600, endSec: 610 }]
      });
      expect(result).toEqual([{ startSec: 600, endSec: 610, cues: [{ startSec: 605, endSec: 606, text: "Five seconds in." }] }]);
      expect(openAudio).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ representationId: "speech", startSec: 600, endSec: 610 }));
      expect(await readdir(dir)).toEqual(["track.m4a"]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  it.runIf(hasMediaBinaries)("aborts a partial stream and deletes the unfinished audio file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-audio-abort-"));
    const controller = new AbortController();
    let streamStarted!: () => void;
    const begun = new Promise<void>(resolve => { streamStarted = resolve; });
    const cancel = vi.fn();
    const transcribeExcerpt = vi.fn(async () => []);
    try {
      const adapter = new sourceMedia.NodeYouTubeAudioAdapter({
        listAudio: async () => [{ id: "speech", kind: "audio", container: "m4a", bitrateKbps: 64, seekable: true }],
        openAudio: async () => ({
          startSec: 600, endSec: 610,
          body: new ReadableStream<Uint8Array>({
            pull(stream) {
              stream.enqueue(new Uint8Array([1, 2, 3]));
              streamStarted();
              return new Promise(() => {});
            },
            cancel
          })
        })
      }, { transcribeExcerpt }, { tempRoot: dir });
      const work = adapter.transcribe({
        source: { kind: "youtube", videoId: "dQw4w9WgXcQ", durationSec: 1200 },
        sourceId: "fixture", language: "en", windows: [{ startSec: 600, endSec: 610 }], signal: controller.signal
      });
      const rejects = expect(work).rejects.toThrow(/aborted/i);
      await begun;
      controller.abort();
      await rejects;
      expect(cancel).toHaveBeenCalledOnce();
      expect(transcribeExcerpt).not.toHaveBeenCalled();
      expect(await readdir(dir)).toEqual([]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it.runIf(hasMediaBinaries)("rejects video hidden behind an audio label before transcription and cleans up", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virality-audio-video-test-"));
    const transcribeExcerpt = vi.fn(async () => []);
    try {
      const path = join(dir, "video.mp4");
      await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=s=32x32:d=2", "-f", "lavfi", "-i", "sine=d=2", "-c:v", "libx264", "-c:a", "aac", path]);
      const bytes = await readFile(path);
      const adapter = new sourceMedia.NodeYouTubeAudioAdapter({
        listAudio: async () => [{ id: "bad", kind: "audio", container: "m4a", bitrateKbps: 64, seekable: true }],
        openAudio: async () => ({ body: new Blob([new Uint8Array(bytes)]).stream(), startSec: 3, endSec: 5 })
      }, { transcribeExcerpt }, { tempRoot: dir });
      await expect(adapter.transcribe({
        source: { kind: "youtube", videoId: "dQw4w9WgXcQ", durationSec: 10 },
        sourceId: "fixture", language: "en", windows: [{ startSec: 3, endSec: 5 }]
      })).rejects.toThrow("audio-only excerpt");
      expect(transcribeExcerpt).not.toHaveBeenCalled();
      expect(await readdir(dir)).toEqual(["video.mp4"]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

});
