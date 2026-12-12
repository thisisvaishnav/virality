import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { selectSentenceCandidates } from "../../src/server/adapters/sentence-candidates.js";

const cue = z.object({ startSec: z.number(), endSec: z.number(), text: z.string() });
const transcript = z.object({ cues: z.array(cue) });
const samplePath = "test/unit/fixtures/space-exercise-transcript.json";
const read = (path: string) => transcript.parse(JSON.parse(readFileSync(path, "utf8")));
const original = [
  { startSec: 10, endSec: 18, text: "Why do most Shorts fail in the first three seconds?" },
  { startSec: 18, endSec: 28, text: "Show the result first, then explain exactly how viewers can repeat it." },
  { startSec: 29, endSec: 46, text: "The next example walks through a different decision." }
];
const defaults = {
  cues: [...original].reverse().concat(original[0]!),
  timeframeStartSec: 10, timeframeEndSec: 46, durationMinSec: 15, durationMaxSec: 30,
  firstCueMayStartSentence: true
};
const sample = { ...defaults, cues: read(samplePath).cues, timeframeStartSec: 0, timeframeEndSec: 473.091, durationMaxSec: 60 };
const inputs: Array<[string, typeof defaults]> = [
  ["existing-fixture", defaults],
  ["window-trimmed", { ...defaults, timeframeStartSec: 11, timeframeEndSec: 35 }],
  ["no-first-boundary", { ...defaults, timeframeEndSec: 28, firstCueMayStartSentence: false }],
  ["shorter-than-selection", { ...defaults, durationMinSec: 19, durationMaxSec: 25 }],
  ["empty", { ...defaults, cues: [] }],
  ["unfinished", { ...defaults, cues: [{ startSec: 10, endSec: 46, text: "unfinished speech" }] }],
  ["long-gap", { ...defaults, cues: [{ startSec: 10, endSec: 14, text: "First part." }, { startSec: 28, endSec: 34, text: "Different part." }] }],
  ["unicode-space", { ...defaults, cues: original.map((c) => ({ ...c, text: c.text.replaceAll(" ", "\u{FEFF}") })) }],
  ["space-exercise", sample]
];
if (process.env.VIRALITY_BENCH_MOMENT_CUES) {
  inputs.push(["nasa-whisper", { ...sample, cues: read(process.env.VIRALITY_BENCH_MOMENT_CUES).cues }]);
}
const binary = resolve(process.env.VIRALITY_RUST_RENDERER ?? "engine/rust-clip/target/release/virality-rust-clip");
console.log(JSON.stringify(inputs.map(([name, config]) => {
  const node = selectSentenceCandidates(config);
  const rust: unknown = JSON.parse(execFileSync(binary, ["moments"], { input: JSON.stringify(config), encoding: "utf8", timeout: 10_000 }));
  assert.deepEqual(rust, node, name);
  return { name, cues: config.cues.length, candidates: node.length, ranges: node.map((m) => [m.startSec, m.endSec, m.overallScore]) };
}), null, 2));
