import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

interface GateStep {
  readonly label: string;
  readonly cmd: string;
  readonly args: readonly string[];
}

const STEPS: readonly GateStep[] = [
  {
    label: "TypeScript Strict Check (--noUnusedLocals --noUnusedParameters)",
    cmd: "npx",
    args: ["tsc", "--noEmit", "--noUnusedLocals", "--noUnusedParameters"],
  },
  {
    label: "Structural Invariants Check",
    cmd: "node",
    args: ["--experimental-strip-types", "verification/check-invariants.ts"],
  },
  {
    label: "Automated Unit & Real-FFmpeg Test Suite",
    cmd: "pnpm",
    args: ["test"],
  },
  {
    label: "Isolated HTTP + FFmpeg Smoke Verification",
    cmd: "node",
    args: ["--experimental-strip-types", "verification/smoke-server.ts"],
  },
];

function runCommand(step: GateStep): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    const start = performance.now();
    process.stdout.write(`\n=== ${step.label} ===\n`);
    const child = spawn(step.cmd, [...step.args], {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
    child.on("error", rejectPromise);
    child.on("exit", (code) => {
      const elapsedSec = ((performance.now() - start) / 1000).toFixed(2);
      const exitCode = code ?? 1;
      process.stdout.write(`--- ${step.label}: exit ${exitCode} (${elapsedSec}s) ---\n`);
      resolvePromise(exitCode);
    });
  });
}

async function main(): Promise<void> {
  for (const step of STEPS) {
    const code = await runCommand(step);
    if (code !== 0) {
      process.exitCode = code;
      return;
    }
  }
  process.stdout.write("\nAll verification gates passed.\n");
}

main().catch((err) => {
  process.stderr.write(`Verification runner failed: ${String(err)}\n`);
  process.exitCode = 1;
});
