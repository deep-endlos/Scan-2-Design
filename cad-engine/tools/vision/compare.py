"""Extract each DXF without and with detector hints and print what changed; optionally score against truth.

    python compare.py --model floorplan-dfine-str.onnx [--truth truth.json] [--out results.json] plan1.dxf ...

For each drawing the top suggested plan region is used as if the user had confirmed it, the same
way the development measurements were made. A drawing that needs a different region, or stays at
`review`, is reported as such rather than skipped.

`truth.json` is optional and maps a file name to the counts you checked by hand, for example

    {"plan1.dxf": {"walls": 21, "openings": 9, "rooms": 5}}

Any of the three keys may be left out. The score is the absolute difference in counts, without
and with hints. It does not check where anything is, so read it as a smoke test and look at the
result in the app before trusting it. Keep private drawings and results out of version control.
"""

import argparse
import hashlib
import json
import re
import tempfile
from pathlib import Path

from cad_engine.ingest import read_dxf
from cad_engine.publication_v3 import extract_publication
from cad_engine.vision import detect_hints, parse_hints

KEYS = ("walls", "openings", "rooms")


def request_for(data: bytes) -> dict:
    revision = re.search(rb"\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*(AC\d+)", data)
    return {"schemaVersion": 1, "operation": "extract", "overrides": {}, "context": {
        "projectId": "compare", "sourceId": "compare", "jobId": "compare", "attempt": 1, "baseVersion": None,
        "artifact": {"sourceKind": "dxf", "sha256": hashlib.sha256(data).hexdigest(), "sizeBytes": len(data),
                     "dxfRevision": revision.group(1).decode() if revision else "AC1015"}}}


def counts(publication: dict) -> dict:
    level = (publication.get("draft") or {}).get("level") or {}
    return {key: len(level.get(key) or []) for key in KEYS}


def measure(path: Path, model: Path, threads: int) -> dict:
    data = path.read_bytes()
    request = request_for(data)
    with tempfile.TemporaryDirectory() as folder:
        source = Path(folder) / "source.dxf"
        source.write_bytes(data)
        drawing = read_dxf(source, request)
    first = extract_publication(drawing, request, 0)
    region = ((first.get("reviewEvidence") or first.get("trace") or {}).get("selected") or {}).get("regionWcs") \
        or (first.get("inspection") or {}).get("suggestedRegionWcs")
    if region:
        request = {**request, "overrides": {"regionWcs": region}}
    found = detect_hints(drawing, request, model, threads=threads)
    hints = parse_hints(found)
    plain = extract_publication(drawing, request, 0)
    hinted = extract_publication(drawing, request, 0, hints=hints, vision={
        "modelSha256": found.get("modelSha256", "0" * 64), "hintCount": len(hints)} if hints else None)
    return {
        "region": bool(region),
        "detect": found["status"] + ("" if found["status"] == "ok" else ":" + str(found.get("reason"))),
        "hints": len(hints),
        "plain": {"status": plain["status"], "reasons": plain.get("reasons"), **counts(plain)},
        "hinted": {"status": hinted["status"], "reasons": hinted.get("reasons"), **counts(hinted)},
    }


def error(result: dict, truth: dict) -> int:
    return sum(abs(result[key] - truth[key]) for key in KEYS if key in truth)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("inputs", nargs="+", type=Path)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--truth", type=Path)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--threads", type=int, default=4)
    args = parser.parse_args()

    truth = json.loads(args.truth.read_text()) if args.truth else {}
    results = {}
    print(f"{'drawing':32} {'hints':>5}  {'without (walls/open/rooms)':28} {'with':28} {'miss w/o':>8} {'miss with':>9}")
    for path in args.inputs:
        try:
            result = results[path.name] = measure(path, args.model, args.threads)
        except Exception as exc:  # noqa: BLE001 - one bad drawing must not stop the batch
            results[path.name] = {"error": f"{type(exc).__name__}: {getattr(exc, 'code', exc)}"}
            print(f"{path.name[:32]:32} {results[path.name]['error']}")
            continue

        def cell(row: dict) -> str:
            return f"{row['status'][:6]:6} {row['walls']}/{row['openings']}/{row['rooms']}"

        expected = truth.get(path.name)
        misses = ("-", "-")
        if expected:
            misses = (error(result["plain"], expected), error(result["hinted"], expected))
            result["truth"] = expected
            result["countError"] = {"plain": misses[0], "hinted": misses[1]}
        print(f"{path.name[:32]:32} {result['hints']:>5}  {cell(result['plain']):28} {cell(result['hinted']):28} "
              f"{misses[0]!s:>8} {misses[1]!s:>9}")
    if args.out:
        args.out.write_text(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
