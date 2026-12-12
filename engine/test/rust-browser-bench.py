"""Run alternating browser trials against fresh disposable schemas. Run from repo root."""
import argparse
import json
import os
import statistics
import subprocess
from pathlib import Path

args = argparse.ArgumentParser()
args.add_argument("--pairs", type=int, default=5)
args.add_argument("--output", required=True, type=Path)
options = args.parse_args()
assert 1 <= options.pairs <= 30
binary = Path("engine/rust-clip/target/release/virality-rust-clip").resolve()
assert binary.is_file()
common = dict(os.environ, VIRALITY_BENCH_BROWSER="1", VIRALITY_REAL_MEDIA_TESTS="1", VIRALITY_REAL_STT="1")
assert "TEST_DATABASE_URL" in common, "Point TEST_DATABASE_URL at a disposable local Postgres database."
common.pop("VIRALITY_BENCH_RUST_BINARY", None)
command = ["pnpm", "test:e2e", "--skip-build", "real-speech-upload"]
results = {"node": [], "rust": []}
for index in range(options.pairs):
    for side in (["node", "rust"] if index % 2 == 0 else ["rust", "node"]):
        env = dict(common)
        if side == "rust":
            env["VIRALITY_BENCH_RUST_BINARY"] = str(binary)
        run = subprocess.run(command, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=240)
        print(run.stdout, end="", flush=True)
        run.check_returncode()
        lines = [line.removeprefix("VIRALITY_BENCH ") for line in run.stdout.splitlines()
                 if line.startswith("VIRALITY_BENCH ")]
        assert len(lines) == 1
        result = json.loads(lines[0])
        assert result["side"] == side
        results[side].append(result)
        options.output.write_text(json.dumps(results, indent=2) + "\n")

fields = list(results["node"][0]["durations"])
for side, runs in results.items():
    print(side, json.dumps({
        key: {
            "medianMs": statistics.median(row["durations"][key] for row in runs),
            "minMs": min(row["durations"][key] for row in runs),
            "maxMs": max(row["durations"][key] for row in runs),
        } for key in fields
    }))
