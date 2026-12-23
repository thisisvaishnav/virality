import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { NativeJobLimiter } from "../../src/server/adapters/native-job-limiter.js";
import type { YouTubeRenderSegment } from "../../src/server/adapters/ports.js";

const { commands } = vi.hoisted(() => ({ commands: [] as { binary: string; args: string[] }[] }));
vi.mock("../../src/server/adapters/native-render-files.js", () => ({
  createRenderScratch: async (root: string) => ({ path: root, dispose: async () => {} }),
  runLockedMediaCommand: async (binary: string, args: string[]) => {
    commands.push({ binary, args });
    if (binary === "ffmpeg") await writeFile(args.at(-1)!, new Uint8Array([1, 2, 3]));
    return { stdout: binary === "ffprobe" ? "2.0\n" : "", stderr: "" };
  }
}));
import { makeNodeStoredMomentPreview, makeNodeYouTubePreview } from "../../src/server/adapters/node-youtube-preview.js";

const roots: string[] = [];
afterEach(async () => {
  commands.splice(0);
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function options() {
  const scratchRoot = await mkdtemp(join(tmpdir(), "moment-preview-command-"));
  roots.push(scratchRoot);
  return { scratchRoot, limiter: new NativeJobLimiter() };
}
const request = { accountId: "account", workspaceId: "workspace", sourceId: "source", videoId: "BaW_jenozKc",
  language: "auto", startSec: 5, endSec: 7, signal: new AbortController().signal };

it.each([true, false])("uses a single preview conversion and stream-copies prepared media (%s)", async prepared => {
  const dispose = vi.fn(async () => {});
  const youtubeMoments = vi.fn(async (): Promise<YouTubeRenderSegment> => ({ path: "/unused.mkv", inputFormat: "matroska",
    sourceTimeAtLocalZeroSec: prepared ? 5 : 4, durationSec: prepared ? 2 : 4,
    ...(prepared ? { previewPrepared: true } : {}), dispose }));
  const preview = makeNodeYouTubePreview({ ...await options(), youtubeMoments });
  expect(await preview(request)).toMatchObject({ ok: true });
  expect(youtubeMoments).toHaveBeenCalledWith(expect.objectContaining({ purpose: "preview", desiredResolution: 480 }));
  const conversion = commands.filter(command => command.binary === "ffmpeg");
  expect(conversion).toHaveLength(1);
  expect(conversion[0]!.args).toContain(prepared ? "copy" : "libx264");
  expect(conversion[0]!.args.includes("-vf")).toBe(!prepared);
  expect(dispose).toHaveBeenCalledOnce();
});

it("seeks and downscales a stored original without fetching or changing that original", async () => {
  const resolveSource = vi.fn(async () => ({ path: "/private-original.mp4", durationSec: 90, inputFormat: "mov" as const }));
  const preview = makeNodeStoredMomentPreview({ ...await options(), resolveSource });
  expect(await preview(request)).toMatchObject({ ok: true });
  const conversion = commands.find(command => command.binary === "ffmpeg")!;
  expect(conversion.args[conversion.args.indexOf("-ss") + 1]).toBe("5");
  expect(conversion.args[conversion.args.indexOf("-vf") + 1]).toContain("scale=");
  expect(conversion.args[conversion.args.indexOf("-vf") + 1]).toContain("drawtext=text=Virality Preview");
  expect(conversion.args).toContain("0:a:0?");
  expect(resolveSource).toHaveBeenCalledOnce();
});
