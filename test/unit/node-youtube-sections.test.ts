import { loadYouTubeTranscript } from "../../src/server/services/youtube-transcript.js";
import { execFileSync } from "node:child_process";
import { AuthenticatedYouTubeSections } from "../../src/server/adapters/node-youtube-sections.js";
import { chmod, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { createYouTubeSectionsFixture } from "../helpers/youtube-sections-fixture.js";
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const f = await createYouTubeSectionsFixture(); roots.push(f.root); return f;
}

it("acquires only an exact bounded section with isolated cookies, then removes scratch", async () => {
  const f = await fixture();
  const segment = await f.provider.fetchSection({ videoId: "BaW_jenozKc", startSec: 5, endSec: 10, quality: 1080, signal: new AbortController().signal });
  expect(segment.sourceTimeAtLocalZeroSec).toBe(5);
  expect(segment.durationSec).toBeCloseTo(5, 0);
  const calls = (await readFile(f.calls, "utf8")).trim().split("\n").map(line => JSON.parse(line) as string[]);
  const download = calls.find(a => a.includes("--download-sections"))!;
  expect(download[download.indexOf("--download-sections") + 1]).toBe("*5-10");
  expect(download).toContain("--force-keyframes-at-cuts");
  expect(download).toContain("--proxy");
  expect(download).toContain("!is_live & !has_drm & availability=public");
  expect(download[download.indexOf("--cookies") + 1]).not.toBe(f.cookieFile);
  expect(await readFile(f.cookieFile, "utf8")).toContain("PRIVATE_TEST_SESSION");
  await segment.dispose();
  expect((await readdir(f.root)).filter(n => n.startsWith("youtube-section-"))).toEqual([]);
});
it("rejects arbitrary URLs, excessive windows and pre-aborted requests before contacting the provider", async () => {
  const f = await fixture();
  for (const input of [{ videoId: "https://localhost/" }, { endSec: 100 }, { signal: AbortSignal.abort() }]) {
    await expect(f.provider.fetchSection({ videoId: "BaW_jenozKc", startSec: 0, endSec: 10, quality: 1080, signal: new AbortController().signal, ...input })).rejects.toThrow();
  }
  expect((await readdir(f.root)).includes("calls.jsonl")).toBe(false);
});
it("never accepts a lower-resolution stream as genuine 4K", async () => {
  const f = await fixture();
  await expect(f.provider.fetchSection({ videoId: "BaW_jenozKc", startSec: 5, endSec: 10, quality: 2160, signal: new AbortController().signal })).rejects.toThrow(/4K/);
  expect((await readdir(f.root)).filter(n => n.startsWith("youtube-section-"))).toEqual([]);
});
it("validates public source metadata and reports the actual 4K capability", async () => {
  const f = await fixture();
  expect(await f.provider.inspectUrl("http://localhost/")).toMatchObject({ ok: false, code: "invalid_url" });
  expect(await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc")).toMatchObject({ ok: true, videoId: "BaW_jenozKc", durationSec: 30 });
  expect(await f.provider.supports4k("BaW_jenozKc")).toBe(false);
});

it("rejects broad cookie permissions and cookies belonging to other sites", async () => {
  const f = await fixture();
  await chmod(f.cookieFile, 0o644);
  await expect(f.provider.verifySessionFile()).rejects.toThrow(/private/);
  await chmod(f.cookieFile, 0o600);
  await writeFile(f.cookieFile, "# Netscape HTTP Cookie File\n.other.example\tTRUE\t/\tTRUE\t0\tSID\tUNRELATED_PRIVATE_SESSION\n");
  await expect(f.provider.verifySessionFile()).rejects.toThrow(/only YouTube/);
  expect((await readdir(f.root)).includes("calls.jsonl")).toBe(false);
});

it.each([2, 3])("rejects newly private metadata before or after acquisition (%s)", async privateAt => {
  const f = await createYouTubeSectionsFixture(privateAt); roots.push(f.root);
  expect(await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc")).toMatchObject({ ok: true });
  await expect(f.provider.fetchSection({ videoId: "BaW_jenozKc", startSec: 5, endSec: 6, quality: 1080 })).rejects.toThrow();
  expect((await readdir(f.root)).filter(n => n.startsWith("youtube-section-"))).toEqual([]);
  const calls = (await readFile(f.calls, "utf8")).trim().split("\n").map(line => JSON.parse(line) as string[]);
  expect(calls.filter(a => a.includes("--download-sections"))).toHaveLength(privateAt === 2 ? 0 : 1);
});

it("passes the actual audio-only container to transcription", async () => {
  const f = await fixture(); let transcribed = false;
  const provider = new AuthenticatedYouTubeSections({ binary: f.binary, cookieFile: f.cookieFile, tempRoot: f.root,
    speech: { transcribe: async () => [], transcribeExcerpt: async input => {
      execFileSync("ffprobe", ["-v", "error", "-f", input.inputFormat, "-show_entries", "format=duration", input.path]);
      transcribed = true; return [{ startSec: 5, endSec: 6, text: "Actual audio." }];
    } } });
  const result = await provider.transcribe({ sourceId: "source", source: { kind: "youtube", videoId: "BaW_jenozKc", durationSec: 30 }, language: "auto", windows: [{ startSec: 5, endSec: 6 }] });
  expect(transcribed).toBe(true); expect(result[0]?.cues).toHaveLength(1);
  expect((await readdir(f.root)).filter(n => n.startsWith("youtube-section-"))).toEqual([]);
});

it("keeps requested transcript coverage intact across bounded audio chunks", async () => {
  const f = await fixture(); const dispose = vi.fn(async () => {});
  const provider = new AuthenticatedYouTubeSections({ binary: f.binary, cookieFile: f.cookieFile,
    speech: { transcribe: async () => [], transcribeExcerpt: async input => [{ startSec: input.sourceStartSec, endSec: input.sourceEndSec, text: "Speech." }] } });
  const fetch = vi.spyOn(provider, "fetchSection").mockImplementation(async input => ({ path: "/unused", inputFormat: "mov", durationSec: input.endSec - input.startSec, sourceTimeAtLocalZeroSec: input.startSec, dispose }));
  const source = { kind: "youtube" as const, videoId: "BaW_jenozKc", durationSec: 500 };
  const result = await loadYouTubeTranscript({ source, language: "auto", window: { startSec: 5, endSec: 366 }, cachedIntervals: [],
    captions: { getCaptions: async () => null }, transcribeMissing: windows => provider.transcribe({ sourceId: "source", source, language: "auto", windows }) });
  expect(result.missingIntervals).toEqual([]);
  expect(fetch.mock.calls.map(([input]) => [input.startSec, input.endSec])).toEqual([[5, 185], [185, 365], [365, 366]]);
  expect(dispose).toHaveBeenCalledTimes(3);
});
