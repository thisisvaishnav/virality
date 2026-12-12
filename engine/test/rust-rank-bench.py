"""Compare warmed selector compute. Run from the repository root."""
import json
import statistics
import subprocess
import sys
from pathlib import Path

payload = Path(sys.argv[1]).read_bytes()
commands = {
    "typescript": ["pnpm", "exec", "tsx", "engine/test/rust-rank-bench.ts", "100"],
    "rust": ["engine/rust-clip/target/release/rank-bench", "100"],
}
result = {name: [] for name in commands}
expected_count = None

for index in range(7):
    order = list(commands) if index % 2 == 0 else list(reversed(commands))
    for name in order:
        raw = subprocess.check_output(commands[name], input=payload).decode().split()
        value, count = float(raw[0]), int(raw[1])
        assert count > 0 and count % 100 == 0, raw
        if expected_count is None:
            expected_count = count
        assert expected_count == count, raw
        result[name].append(value)

print(json.dumps({
    "pairs": 7,
    "batchCalls": 100,
    "warmupCalls": 30,
    "elapsedUnit": "milliseconds per selection",
    "verifiedOutputCountPerBatch": expected_count,
    "data": {name: {"median": statistics.median(values), "min": min(values), "max": max(values), "samples": values}
             for name, values in result.items()},
}, indent=2))
