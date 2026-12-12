import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { NodeMediaAnalysisAdapter, type SpeechToTextPort } from "../../src/server/adapters/node-media-analysis.js";
import { makeNodeSourceResolver } from "../../src/server/adapters/node-source-resolver.js";
import type { FileSourceMediaStorage } from "../../src/server/adapters/node-source-media.js";
import type { RenderPort } from "../../src/server/adapters/ports.js";
import type { PgSql } from "../../src/server/db/pg-client.js";

const words = z.string();
const position = z.number().finite();
const candidate = z.object({
  startSec: position, endSec: position, suggestedStartSec: position.nullable(), suggestedEndSec: position.nullable(),
  autoFixed: z.boolean(), fixConfidence: z.enum(["high", "low", "none"]), fixNote: words.nullable(),
  summary: words, oneLineReason: words, weakTraitWarning: words.nullable(), overallScore: position,
  strengthLabel: z.enum(["strong", "medium", "weak"]), hookScore: position, retentionScore: position,
  emotionScore: position, clarityScore: position, trendScore: position, isWeakerCandidate: z.boolean(),
  transcriptExcerpt: words
});
const ok = z.object({ status: z.literal("ok") });

function invoke(binary: string, mode: "moments" | "render-worker", payload: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [mode], { shell: false, stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let bytes = 0;
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("Rust worker timed out")); }, 132_000);
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 512 * 1024) child.kill("SIGKILL");
      else chunks.push(chunk);
    });
    child.stdin.on("error", reject);
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) { reject(new Error("Rust worker exited unsuccessfully")); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(payload) + "\n");
  });
}

export function makeRustBenchPorts(pg: PgSql, storage: FileSourceMediaStorage, speechToText: SpeechToTextPort, binary: string) {
  const resolveSource = makeNodeSourceResolver(pg, storage);
  const transcriptionScoring = new NodeMediaAnalysisAdapter({
    resolveSource, speechToText,
    async selectCandidates(input) {
      return z.array(candidate).max(20).parse(await invoke(binary, "moments", input));
    }
  });
  const render: RenderPort = {
    async renderClip(input) {
      const source = await resolveSource(input);
      const temp = await mkdtemp(join(tmpdir(), "virality-rust-app-bench-"));
      try {
        const output = join(temp, "clip.mp4");
        assert.ok(ok.safeParse(await invoke(binary, "render-worker", {
          ...input, source: source.path, sourceDurationSec: source.durationSec, inputFormat: source.inputFormat, output
        })).success, "Rust failed to export the app's clip");
        const [mediaBytes, vttContent] = await Promise.all([readFile(output), readFile(join(temp, "clip.vtt"), "utf8")]);
        return { ok: true, mediaBytes, vttContent };
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    }
  };
  return { transcriptionScoring, render };
}
