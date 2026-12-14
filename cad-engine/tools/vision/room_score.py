"""Score the first selected floor against dimensions in supplied ASCII DXFs.

Usage with cad-engine/src on PYTHONPATH:
python cad-engine/tools/vision/room_score.py /path/to/development/*.dxf

No detector, remote requests, writes or source identifiers in the output.
"""
from collections import Counter
from pathlib import Path
import random
import sys

from shapely import Point, Polygon

from cad_engine.ingest import read_dxf
from cad_engine.extraction.integration_v3 import qualify_drawing
from cad_engine.extraction.sized_rooms import dimensions, matches
from compare import request_for


def measure(path):
    request = request_for(path.read_bytes())
    drawing = read_dxf(path, request)
    run = qualify_drawing(drawing, request)
    if run.review == ("AMBIGUOUS_REGION",) and run.suggested_region:
        request["overrides"]["regionWcs"] = run.suggested_region
        run = qualify_drawing(drawing, request)
    evidence = run.evidence
    labels = [(row, size) for row in evidence.records if row.source["kind"] == "text"
              and row.source["space"]["kind"] == "model" and row.anchor_mm
              and (size := dimensions(row.source["text"]))]
    rooms = run.document["levels"][0]["rooms"] if run.document else []
    shapes = [Polygon([(p["x"], p["y"]) for p in room["polygon"]],
                      [[(p["x"], p["y"]) for p in hole] for hole in room.get("holes", [])])
              for room in rooms]
    transform = evidence.transform
    return [(size, Point(*(v * transform.mm_per_drawing_unit
                           for v in transform.to_wcs(row.anchor_mm).values()))) for row, size in labels], shapes


def score(rows, sizes):
    total = drawings = 0
    for labels, shapes in rows:
        used = set()
        for _, anchor in labels:
            size = next(sizes)
            hits = [i for i, shape in enumerate(shapes) if i not in used
                    and shape.distance(anchor) <= 75 and matches(shape, size)]
            if len(hits) == 1:
                used.add(hits[0])
        total += len(used)
        drawings += bool(used)
    return total, drawings


def main(paths):
    rows, errors = [], Counter()
    for path in sorted(paths):
        try:
            rows.append(measure(path))
        except Exception as exc:
            errors[type(exc).__name__] += 1
    sizes = [size for labels, _ in rows for size, _ in labels]
    print("Completed", len(rows), "errors", dict(errors), "labels", len(sizes))
    print("Matched rooms and drawings", score(rows, iter(sizes)))
    random.Random(42).shuffle(sizes)
    print("Shuffled sizes on fixed output", score(rows, iter(sizes)))
    return int(bool(errors))


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("Supply explicit DXF paths.")
    sys.exit(main(map(Path, sys.argv[1:])))
