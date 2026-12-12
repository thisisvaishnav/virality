import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { cpus, loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { z } from "zod";
import { NodeClipRenderAdapter } from "../../src/server/adapters/node-clip-render.js";
import type { RenderClipInput } from "../../src/server/adapters/ports.js";
import { createSyntheticMediaFixture } from "./media-fixture.js";

const exec = promisify(execFile);
const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const rustResponse = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), encode_ms: z.number(), probe_ms: z.number() }),
  z.object({ status: z.literal("error"), message: z.string() })
]);
const mediaProbe = z.object({
  format: z.object({ duration: z.string().transform(Number) }),
  streams: z.array(z.object({ codec_type: z.string(), codec_name: z.string(), width: z.number().optional(), height: z.number().optional() })).default([])
});
const whisperDoc = z.object({ transcription: z.array(z.object({
  offsets: z.object({ from: z.number(), to: z.number() }), text: z.string()
})) });

interface Fixture {
  name: string;
  source: string;
  inputFormat: "mov" | "matroska";
  sourceDurationSec: number;
  job: RenderClipInput;
}

type Side = "node" | "rust";
interface Run {
  side: Side;
  ms: number;
  output: string;
  vtt: Uint8Array;
  bytesHash: string;
  encodeMs?: number;
  probeMs?: number;
}

class RustWorker {
  private readonly process: ChildProcessWithoutNullStreams;
  private readonly lines: AsyncIterator<string>;
  constructor(binary: string) {
    this.process = spawn(binary, ["render-worker"], { stdio: "pipe" });
    this.process.stderr.resume();
    const output = createInterface({ input: this.process.stdout });
    this.process.once("error", () => output.close());
    this.lines = output[Symbol.asyncIterator]();
  }
  async render(payload: unknown) {
    await new Promise<void>((resolveWrite, rejectWrite) => this.process.stdin.write(JSON.stringify(payload) + "\n", (error) => {
      if (error) rejectWrite(error);
      else resolveWrite();
    }));
    const result = await this.lines.next();
    assert.ok(!result.done, "Rust exited without a result");
    const reply = rustResponse.parse(JSON.parse(result.value));
    assert.ok(reply.status === "ok", reply.status === "error" ? reply.message : undefined);
    return reply;
  }
  close() { this.process.stdin.end(); }
}

async function inspect(file: string) {
  const { stdout } = await exec("ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", "-show_entries",
    "format=duration:stream=codec_type,codec_name,width,height", "-of", "json", file
  ], { timeout: 15_000 });
  return mediaProbe.parse(JSON.parse(stdout));
}

async function decoded(file: string) {
  const info = await inspect(file);
  const { stdout } = await exec("ffmpeg", [
    "-v", "error", "-nostdin", "-xerror", "-err_detect", "explode", "-protocol_whitelist", "file",
    "-threads", "2", "-i", file, "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "rawvideo",
    "-threads:v", "1", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-f", "streamhash", "-"
  ], { timeout: 45_000 });
  return { info, hashes: stdout.trim().split("\n") };
}

function base(job: Partial<RenderClipInput>): RenderClipInput {
  return {
    clipId: "benchmark-clip", sourceId: "local-source", title: "Benchmark clip",
    startSec: 2, endSec: 8, aspectRatio: "9:16", resolution: "720p", cropOffsetX: 0, watermarked: false,
    captionCues: [{ startSec: 1.75, endSec: 5.25, text: "A deterministic caption <&>." }],
    ...job
  };
}

async function cases(root: string): Promise<Fixture[]> {
  const fixtures: Fixture[] = [{
    name: "synthetic-6s-720p-watermark",
    source: await createSyntheticMediaFixture(root), inputFormat: "mov", sourceDurationSec: 10,
    job: base({ watermarked: true, startSec: 2.125, endSec: 8.125, cropOffsetX: 17 })
  }];
  const speech = process.env.VIRALITY_BENCH_SPEECH;
  const json = process.env.VIRALITY_BENCH_CUES;
  if (speech && json) {
    const source = resolve(speech);
    const input = whisperDoc.parse(JSON.parse(await readFile(json, "utf8")));
    const captionCues = input.transcription.map(({ offsets, text }) => ({
      startSec: offsets.from / 1000, endSec: offsets.to / 1000, text
    })).filter((cue) => cue.endSec > 27.48 && cue.startSec < 55.72);
    assert.ok(captionCues.length > 1, "The real sample must have multiple speech cues");
    fixtures.push({
      name: "nasa-speech-28.24s-720p", source, inputFormat: "mov",
      sourceDurationSec: (await inspect(source)).format.duration,
      job: base({ startSec: 27.48, endSec: 55.72, captionCues })
    });
    fixtures.push({
      name: "nasa-speech-15s-1080p", source, inputFormat: "mov",
      sourceDurationSec: fixtures[1]!.sourceDurationSec,
      job: base({ startSec: 29.125, endSec: 44.125, resolution: "1080p", captionCues })
    });
  }
  return fixtures;
}

const ms = (runs: Run[], side: Side) => runs.filter((entry) => entry.side === side).map((entry) => entry.ms);
function stats(values: number[]) {
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = (sorted[middle]! + sorted[Math.floor((sorted.length - 1) / 2)]!) / 2;
  return { n: values.length, medianMs: median, minMs: sorted[0], maxMs: sorted.at(-1) };
}

async function runFixture(worker: RustWorker, root: string, fixture: Fixture, repetitions: number) {
  const adapter = new NodeClipRenderAdapter({
    resolveSource: async () => ({
      path: fixture.source, durationSec: fixture.sourceDurationSec, inputFormat: fixture.inputFormat
    })
  });
  const render = async (side: Side, slot: string): Promise<Run> => {
    const output = join(root, [fixture.name, slot, side].join("-") + ".mp4");
    const vttPath = output.replace(/\.mp4$/u, ".vtt");
    const started = performance.now();
    let stages: { encode_ms: number; probe_ms: number } | undefined;
    if (side === "node") {
      const result = await adapter.renderClip(fixture.job);
      assert.ok(result.ok, result.ok ? undefined : result.reason);
      await writeFile(output, result.mediaBytes, { flag: "wx" });
      await writeFile(vttPath, result.vttContent, { flag: "wx" });
    } else {
      stages = await worker.render({ ...fixture.job, source: fixture.source, output,
        inputFormat: fixture.inputFormat, sourceDurationSec: fixture.sourceDurationSec });
    }
    const elapsed = performance.now() - started;
    return { side, ms: elapsed, output, vtt: await readFile(vttPath), bytesHash: digest(await readFile(output)),
      encodeMs: stages?.encode_ms, probeMs: stages?.probe_ms };
  };
  const warmNode = await render("node", "warm");
  const warmRust = await render("rust", "warm");
  const expected = await decoded(warmNode.output);
  assert.deepEqual(await decoded(warmRust.output), expected, fixture.name + ": decoded parity");
  assert.deepEqual(warmRust.vtt, warmNode.vtt, fixture.name + ": VTT parity");
  const hasHash = (stream: number) => expected.hashes.some((row) =>
    new RegExp("^" + stream + ",(?:(?:[va],SHA256=)|(?:\\s*\\d+,\\s*))[a-f0-9]{64}$", "u").test(row)
  );
  assert.ok(hasHash(0) && hasHash(1), "Expected SHA-256 for both decoded tracks.");
  const expectedDuration = fixture.job.endSec - fixture.job.startSec;
  assert.ok(Math.abs(expectedDuration - expected.info.format.duration) <= 0.25);
  const width = fixture.job.resolution === "720p" ? 720 : 1080;
  const video = expected.info.streams.find((track) => track.codec_type === "video");
  assert.deepEqual([video?.width, video?.height, video?.codec_name], [width, width * 16 / 9, "h264"]);
  const runs: Run[] = [];
  let exactFiles = 0;
  for (let i = 0; i < repetitions; i += 1) {
    const order: [Side, Side] = i % 2 ? ["rust", "node"] : ["node", "rust"];
    const pair = [];
    for (const side of order) pair.push(await render(side, String(i)));
    assert.deepEqual(pair[0]!.vtt, pair[1]!.vtt, "VTT parity");
    if (pair[0]!.bytesHash === pair[1]!.bytesHash) exactFiles++;
    for (const result of pair) {
      if (result.bytesHash !== warmNode.bytesHash) assert.deepEqual(await decoded(result.output), expected);
      runs.push(result);
    }
  }
  const rust = runs.filter((entry) => entry.side === "rust");
  return {
    fixture: fixture.name, requestedDurationSec: expectedDuration, actualDurationSec: expected.info.format.duration,
    node: stats(ms(runs, "node")), rust: stats(ms(runs, "rust")),
    rustEncode: stats(rust.flatMap((entry) => entry.encodeMs ?? [])),
    rustProbe: stats(rust.flatMap((entry) => entry.probeMs ?? [])),
    exactFiles, decodedParity: repetitions, vttParity: repetitions,
    media: expected.info.streams, decodedHashes: expected.hashes,
    runs: runs.map(({ side, ms: elapsed, encodeMs, probeMs }) => ({ side, ms: elapsed, encodeMs, probeMs }))
  };
}

async function main() {
  const binary = resolve(process.env.VIRALITY_RUST_RENDERER ?? "engine/rust-clip/target/release/virality-rust-clip");
  const repetitions = Number(process.env.VIRALITY_BENCH_PAIRS ?? 5);
  assert.ok(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 30);
  const root = await mkdtemp(join(tmpdir(), "virality-rust-bench-"));
  const worker = new RustWorker(binary);
  try {
    const results: unknown[] = [];
    for (const fixture of await cases(root)) {
      const result = await runFixture(worker, root, fixture, repetitions);
      results.push(result);
      console.error("Verified " + fixture.name + " (" + repetitions + " pairs)");
    }
    const ffmpeg = (await exec("ffmpeg", ["-version"])).stdout.split("\n")[0];
    console.log(JSON.stringify({ nodeVersion: process.version, ffmpeg, hostCpu: cpus()[0]?.model,
      logicalCpus: cpus().length, loadAverage: loadavg(), repetitions, results }, null, 2));
  } finally {
    worker.close();
    await rm(root, { recursive: true, force: true });
  }
}

void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
