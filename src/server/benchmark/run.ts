import { runBenchmarkSuite } from "./runner.js";

async function main(): Promise<void> {
  const report = await runBenchmarkSuite();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.summary.allPassed) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `Benchmark failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`
  );
  process.exitCode = 1;
});
