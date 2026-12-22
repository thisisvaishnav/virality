import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { createSyntheticMediaFixture } from "./native-media-fixture.js";

/** Replace only the external provider process; all storage/probing/rendering stays real. */
export async function createYouTubeCliFixture(root: string, durationSec = 10) {
  const original = await createSyntheticMediaFixture(root, durationSec);
  const video = join(root, "video.mp4");
  const audio = join(root, "audio.m4a");
  const exec = promisify(execFile);
  await exec("ffmpeg", ["-v", "error", "-i", original, "-map", "0:v:0", "-c", "copy", video]);
  await exec("ffmpeg", ["-v", "error", "-i", original, "-map", "0:a:0", "-c", "copy", audio]);
  const statePath = join(root, "provider-state.json");
  const callsPath = join(root, "provider-calls.jsonl");
  const binary = join(root, "yt-dlp-fixture");
  const metadata = { id: "BaW_jenozKc", title: "YouTube import fixture", duration: durationSec,
    thumbnail: "https://i.ytimg.com/vi/BaW_jenozKc/hqdefault.jpg", availability: "public", live_status: "not_live",
    requested_formats: [
      { format_id: "137", ext: "mp4", vcodec: "avc1", acodec: "none", width: 320, height: 180 },
      { format_id: "140", ext: "m4a", vcodec: "none", acodec: "mp4a" }
    ] };
  const setState = (state: Record<string, unknown> = {}) => writeFile(statePath, JSON.stringify({ metadata, ...state }));
  await setState();
  await writeFile(binary, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify(args) + "\\n");
const state = JSON.parse(fs.readFileSync(${JSON.stringify(statePath)}, "utf8"));
if (args.includes("--version")) { console.log("2026.12.21"); }
else if (state.error) { console.error(state.error); process.exit(1); }
else if (args.includes("--print")) {
 const { requested_formats, unusedData, ...metadata } = state.metadata;
 console.log(JSON.stringify(metadata)); console.log(requested_formats ? JSON.stringify(requested_formats) : "NA");
}
else if (args.includes("--dump-single-json")) { console.log(JSON.stringify(state.metadata)); }
else if (state.slow) { process.stdout.write(Buffer.alloc(64)); setInterval(() => process.stdout.write(Buffer.alloc(64)), 50); }
else if (state.oversize) { process.stdout.write(Buffer.alloc(state.oversize)); }
else { fs.createReadStream(args[args.indexOf("--format") + 1] === "140" ? ${JSON.stringify(audio)} : ${JSON.stringify(video)}).pipe(process.stdout); }
`, { mode: 0o700 });
  return { binary, metadata, setState, callsPath, original, video, audio };
}
