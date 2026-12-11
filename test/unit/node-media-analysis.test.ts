import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NodeMediaAnalysisAdapter, NoopSpeechToTextAdapter } from "../../src/server/adapters/node-media-analysis.js";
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
  it("uses source and cached cues, maps scores and never calls STT or network", async () => {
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
      expect(result.candidates).toHaveLength(1);
      const [clip] = result.candidates;
      expect(clip).toMatchObject({ startSec: 2, endSec: 8, transcriptExcerpt: cue.text });
      for (const score of [clip!.hookScore, clip!.retentionScore, clip!.emotionScore, clip!.clarityScore, clip!.trendScore]) {
        expect(score).toBeGreaterThanOrEqual(0);
        expect(score).toBeLessThanOrEqual(100);
      }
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
