"""Run fresh-process inspection timings on the exact local datasets (Linux)."""

import argparse
import json
from math import ceil
from pathlib import Path
from statistics import median
import subprocess
import sys
import tempfile
from time import perf_counter

from test_ingest_fixtures import FIXTURES, request_for

CHILD = """
import resource
import sys
from cad_engine.cli import main
status = main(sys.argv[1:])
print(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
raise SystemExit(status)
"""


def measure(source: Path, revision: str, runs: int) -> dict:
    request = request_for(source, revision)
    durations = []
    memory = []
    with tempfile.TemporaryDirectory() as scratch:
        path = Path(scratch)
        request_path, output = path / "request.json", path / "result.json"
        request_path.write_text(json.dumps(request), encoding="utf-8")
        command = [sys.executable, "-c", CHILD, "inspect", str(source), "--request", str(request_path), "--output", str(output)]
        for _ in range(runs):
            start = perf_counter()
            result = subprocess.run(command, check=True, capture_output=True, timeout=30)
            durations.append((perf_counter() - start) * 1000)
            memory.append(int(result.stdout) / 1024)  # Linux reports KiB.
            reply = json.loads(output.read_bytes())
            if result.stderr or reply["status"] != "ok":
                raise RuntimeError("Inspection benchmark did not complete cleanly.")
            size = output.stat().st_size
            output.unlink()
    return {
        "fixture": source.name, "runs": runs, "medianMs": round(median(durations), 1),
        "p95Ms": round(sorted(durations)[ceil(0.95 * runs) - 1], 1),
        "medianPeakMiB": round(median(memory), 1), "maxPeakMiB": round(max(memory), 1),
        "replyBytes": size,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=int, default=7)
    args = parser.parse_args()
    if args.runs < 1 or sys.platform != "linux":
        parser.error("Run with a positive sample count on Linux.")
    fixtures = (("sample_rectangle_centerline_mm.dxf", "AC1024"), ("sample_house_mm.dxf", "AC1024"), ("704.dxf", "AC1014"))
    print(json.dumps([measure(FIXTURES / file, revision, args.runs) for file, revision in fixtures], indent=2))


if __name__ == "__main__":
    main()
