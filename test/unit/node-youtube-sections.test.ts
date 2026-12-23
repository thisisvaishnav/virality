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

async function rejectDiscovery(f: Awaited<ReturnType<typeof fixture>>, stderr: string) {
  const original = await readFile(f.binary);
  await writeFile(f.binary, `#!${process.execPath}\nconst fs=require('node:fs');fs.appendFileSync(${JSON.stringify(f.calls)},JSON.stringify(process.argv.slice(2))+'\\n');process.stderr.write(${JSON.stringify(stderr)});process.exit(1);\n`, { mode: 0o700 });
  return original;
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

it.each([
  ["The provided YouTube account cookies are no longer valid.", "provider_access_rejected"],
  ["HTTP Error 429: Too Many Requests", "provider_temporary_outage"],
  ["Unable to download webpage: connection refused", "provider_network_failure"],
  ["Video unavailable", "unsupported_video"]
] as const)("preserves the safe discovery category for %s", async (stderr, code) => {
  const f = await fixture();
  await writeFile(f.binary, `#!${process.execPath}\nprocess.stderr.write(${JSON.stringify(stderr + " https://example.test/?token=PRIVATE_TEST_SECRET")});process.exit(1);\n`, { mode: 0o700 });
  const result = await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc");
  expect(result).toMatchObject({ ok: false, code });
  expect(JSON.stringify(result)).not.toContain("PRIVATE_TEST_SECRET");
  expect((await readdir(f.root)).filter(name => name.startsWith("youtube-section-"))).toEqual([]);
});

it("shares discovery across concurrent callers instead of exhausting the provider queue", async () => {
  const f = await fixture();
  const results = await Promise.all(Array.from({ length: 10 }, () => f.provider.inspectUrl("https://youtu.be/BaW_jenozKc")));
  expect(results.every(result => result.ok)).toBe(true);
  expect((await readFile(f.calls, "utf8")).trim().split("\n")).toHaveLength(1);
});

it("suppresses repeated provider access failures for thirty seconds", async () => {
  const f = await fixture();
  await rejectDiscovery(f, "The provided YouTube account cookies are no longer valid.");
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    expect(await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc")).toMatchObject({ ok: false, code: "provider_access_rejected" });
    expect(await f.provider.inspectUrl("https://youtu.be/anDdQrdE7KE")).toMatchObject({ ok: false, code: "provider_access_rejected" });
    now += 29_999;
    await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc");
    expect((await readFile(f.calls, "utf8")).trim().split("\n")).toHaveLength(1);
    now += 1;
    await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc");
    expect((await readFile(f.calls, "utf8")).trim().split("\n")).toHaveLength(2);
  } finally { clock.mockRestore(); }
});

it("recovers immediately when the private session file is replaced", async () => {
  const f = await fixture();
  const original = await rejectDiscovery(f, "The provided YouTube account cookies are no longer valid.");
  expect(await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc")).toMatchObject({ ok: false, code: "provider_access_rejected" });
  await writeFile(f.binary, original);
  expect(await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc")).toMatchObject({ ok: false, code: "provider_access_rejected" });
  await writeFile(f.cookieFile, (await readFile(f.cookieFile, "utf8")) + "# renewed session\n");
  expect(await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc")).toMatchObject({ ok: true });
});

it("does not require session replacement after a transient network failure", async () => {
  const f = await fixture();
  const original = await rejectDiscovery(f, "Unable to download webpage: connection refused");
  expect(await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc")).toMatchObject({ ok: false, code: "provider_network_failure" });
  await writeFile(f.binary, original);
  expect(await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc")).toMatchObject({ ok: true });
});

it.each(["HTTP Error 403: Forbidden", "This video is not available in your country"])(
  "does not pause unrelated sources after %s", async stderr => {
    const f = await fixture();
    const original = await rejectDiscovery(f, stderr);
    expect(await f.provider.inspectUrl("https://youtu.be/anDdQrdE7KE")).toMatchObject({ ok: false, code: "provider_access_rejected" });
    await writeFile(f.binary, original);
    expect(await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc")).toMatchObject({ ok: true });
  }
);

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
  expect(await f.provider.inspectUrl("https://youtu.be/BaW_jenozKc")).toMatchObject({ ok: false });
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

it("prepares a bounded watermarked H.264/AAC preview during section acquisition", async () => {
  const f = await fixture();
  const segment = await f.provider.fetchSection({ videoId: "BaW_jenozKc", startSec: 5, endSec: 7, quality: 480, purpose: "preview" });
  try {
    expect(segment.previewPrepared).toBe(true);
    const calls = (await readFile(f.calls, "utf8")).trim().split("\n").map(line => JSON.parse(line) as string[]);
    const download = calls.find(a => a.includes("--download-sections"))!;
    expect(download[download.indexOf("--downloader") + 1]).toBe("ffmpeg");
    expect(download[download.indexOf("--downloader-args") + 1]).toContain("drawtext=text=Virality Preview");
    expect(download[download.indexOf("--downloader-args") + 1]).toContain("-b:v 700k");
  } finally { await segment.dispose(); }
});

it("overlaps one audio fetch with speech processing and disposes both if speech fails", async () => {
  const f = await fixture();
  const disposed: number[] = [];
  let releaseSpeech!: () => void;
  const speechStarted = new Promise<void>(resolve => { releaseSpeech = resolve; });
  let fetchedNext!: () => void;
  const nextFetched = new Promise<void>(resolve => { fetchedNext = resolve; });
  const provider = new AuthenticatedYouTubeSections({ binary: f.binary, cookieFile: f.cookieFile, tempRoot: f.root,
    speech: { transcribe: async () => [], transcribeExcerpt: async () => {
      releaseSpeech(); await nextFetched; throw new Error("speech failed");
    } } });
  const fetch = vi.spyOn(provider, "fetchSection").mockImplementation(async input => {
    if (input.startSec === 180) { await speechStarted; fetchedNext(); }
    return { path: "/unused", inputFormat: "mov", durationSec: input.endSec - input.startSec,
      sourceTimeAtLocalZeroSec: input.startSec, dispose: async () => { disposed.push(input.startSec); } };
  });
  await expect(provider.transcribe({ sourceId: "source", source: { kind: "youtube", videoId: "BaW_jenozKc", durationSec: 500 },
    language: "auto", windows: [{ startSec: 0, endSec: 500 }] })).rejects.toThrow("speech failed");
  expect(fetch.mock.calls.map(([input]) => input.startSec)).toEqual([0, 180]);
  expect(disposed.sort((a, b) => a - b)).toEqual([0, 180]);
});
