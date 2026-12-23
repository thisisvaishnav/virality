import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { makeNodeYouTubePreview } from "../../src/server/adapters/node-youtube-preview.js";
import { NativeJobLimiter } from "../../src/server/adapters/native-job-limiter.js";

function videoPackets(path: string) {
  const output = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_packets",
    "-show_data_hash", "sha256", "-show_entries", "packet=data_hash", "-of", "json", path]);
  return (JSON.parse(output.toString()) as { packets: { data_hash: string }[] }).packets.map(packet => packet.data_hash);
}

it("remuxes an already prepared exact preview without changing the encoded video packets", async () => {
  const root = await mkdtemp(join(tmpdir(), "preview-remux-"));
  const scratch = join(root, "scratch");
  await mkdir(scratch);
  const path = join(root, "prepared.mkv");
  try {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24",
      "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2", "-c:v", "libx264", "-preset", "ultrafast",
      "-vf", "drawtext=text=Virality Preview:x=12:y=h-th-12:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.65",
      "-threads", "1", "-c:a", "aac", path]);
    const packets = videoPackets(path);
    const preview = makeNodeYouTubePreview({ scratchRoot: scratch, limiter: new NativeJobLimiter(),
      youtubeMoments: async input => {
        expect(input.purpose).toBe("preview");
        return { path, inputFormat: "matroska", sourceTimeAtLocalZeroSec: 5, durationSec: 2, previewPrepared: true,
          dispose: async () => { await rm(path); } };
      } });
    const result = await preview({ sourceId: "source", videoId: "BaW_jenozKc", accountId: "account", workspaceId: "workspace",
      startSec: 5, endSec: 7, language: "auto", signal: new AbortController().signal });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.message);
    const output = join(root, "preview.mp4");
    await writeFile(output, result.mediaBytes);
    expect(packets.length).toBeGreaterThan(0);
    expect(videoPackets(output)).toEqual(packets);
    expect(await readdir(root)).not.toContain("prepared.mkv");
    expect(await readdir(scratch)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
