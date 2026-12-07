"""Linux evidence harness for public upstream examples and generated round trips."""

import argparse
import hashlib
import json
import math
import re
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

import ezdxf
from ezdxf.path import from_hatch

ROOT = Path("/opt/sd-dwg")
REVISIONS = {"r14": "r14", "2000": "r2000", "2007": "r2007", "2018": "r2018"}
LOCAL_DATASETS = {
    "rectangle": "sample_rectangle_centerline_mm.dxf",
    "house": "sample_house_mm.dxf",
    "office": "704.dxf",
}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def generated_reference(path):
    doc = ezdxf.new("R2000")
    doc.units = 4
    walls = [(0, 0), (6000, 0), (6000, 4000), (0, 4000)]
    for layer in ("A-WALL", "A-ANNO", "A-PATTERN", "A-NEST"):
        doc.layers.new(layer)
    model = doc.modelspace()
    for a, b in zip(walls, walls[1:] + walls[:1]):
        model.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    model.add_text("Café 1/2", dxfattribs={"insert": (1250, 1500), "height": 180, "layer": "A-ANNO"})
    model.add_mtext("Detail \\S1/2;", dxfattribs={"insert": (1350, 1800), "char_height": 180, "layer": "A-ANNO"})
    dim = model.add_linear_dim(
        base=(0, -250), p1=(0, 0), p2=(6000, 0), dxfattribs={"layer": "A-ANNO"}
    )
    dim.render()
    hatch = model.add_hatch(dxfattribs={"layer": "A-PATTERN"})
    hatch.paths.add_polyline_path([(10, 20), (60, 20), (60, 120), (10, 120)], is_closed=True)
    hatch.paths.add_polyline_path([(20, 30), (30, 30), (30, 60), (20, 60)], is_closed=True)
    inner = doc.blocks.new("INNER")
    inner.add_line((10, 20), (310, 220))
    outer = doc.blocks.new("OUTER")
    outer.add_blockref("INNER", (15, 75), dxfattribs={"rotation": 35, "xscale": -2})
    model.add_blockref("OUTER", (321, 234), dxfattribs={"rotation": 87, "layer": "A-NEST"})
    doc.layout().add_line((5, 5), (9, 12), dxfattribs={"layer": "A-ANNO"})
    doc.saveas(path)


def vec(values):
    return tuple(round(value, 5) for value in values)


def nested_lines(insert, depth=0):
    if depth > 8:
        raise ValueError("nested test control exceeds depth")
    for entity in insert.virtual_entities():
        if entity.dxftype() == "INSERT":
            yield from nested_lines(entity, depth + 1)
        elif entity.dxftype() == "LINE":
            yield vec(entity.dxf.start), vec(entity.dxf.end)


def describe(doc):
    counts = {feature: Counter() for feature in (
        "geometry", "layers", "layouts", "blocks", "text", "dimensions", "hatches", "nestedLines",
    )}
    counts["layers"].update((layer.dxf.name, layer.dxf.color) for layer in doc.layers)
    for block in doc.blocks:
        counts["blocks"][(block.name, block.block.dxf.flags, vec(block.block.dxf.base_point))] += 1
    for layout in doc.layouts:
        for entity in layout:
            kind = entity.dxftype()
            owner = (layout.name, entity.dxf.get("layer", "0"))
            counts["layouts"][(layout.name, kind)] += 1
            if kind == "LINE":
                counts["geometry"][(owner, vec(entity.dxf.start), vec(entity.dxf.end))] += 1
            elif kind == "LWPOLYLINE":
                counts["geometry"][(owner, entity.closed, tuple(vec(p) for p in entity.get_points()))] += 1
            elif kind in {"ARC", "CIRCLE"}:
                counts["geometry"][(owner, kind, vec(entity.dxf.center), round(entity.dxf.radius, 5),
                                    entity.dxf.get("start_angle") if kind == "ARC" else None,
                                    entity.dxf.get("end_angle") if kind == "ARC" else None)] += 1
            elif kind in {"TEXT", "MTEXT"}:
                counts["text"][(owner, entity.dxf.text, vec(entity.dxf.insert))] += 1
            elif kind == "DIMENSION":
                measurement = entity.get_measurement()
                counts["dimensions"][(owner, str(measurement), entity.dxf.get("text", ""),
                                       vec(entity.dxf.defpoint))] += 1
            elif kind == "HATCH":
                points = tuple(tuple(vec(point) for point in ring.flattening(0.01)) for ring in from_hatch(entity))
                counts["hatches"][(owner, points)] += 1
            elif kind == "INSERT":
                counts["nestedLines"].update((owner, line) for line in nested_lines(entity))
    return counts


def measure(stage, work):
    run = subprocess.run([ROOT / "bin/measure", stage], cwd=work, capture_output=True,
                         check=True, timeout=50)
    report = json.loads(run.stdout)
    report["diagnosticLines"] = sum(
        not line.startswith((b"Reading DWG file ", b"Writing DXF file ", b'{"revision": '))
        for line in run.stderr.splitlines()
    )
    return report


def header_revision(path):
    with path.open("rb") as stream:
        prefix = stream.read(64 * 1024)
    match = re.search(rb"\$ACADVER\s+1\s+(AC[0-9]{4})\b", prefix)
    if not match:
        raise ValueError("missing DXF header revision")
    return match.group(1).decode("ascii")


def point_xy(point):
    return round(point["x"], 4), round(point["y"], 4)


def ring_signature(ring):
    points = [point_xy(point) for point in ring]
    start = points.index(min(points))
    return tuple(points[start:] + points[:start])


def geometry_signature(level):
    nodes = {node["id"]: point_xy(node) for node in level["nodes"]}
    wall_axes = {wall["id"]: (nodes[wall["startNodeId"]], nodes[wall["endNodeId"]]) for wall in level["walls"]}
    walls = sorted((tuple(sorted(wall_axes[wall["id"]])), round(wall["thicknessMm"], 4))
                   for wall in level["walls"])
    openings = []
    for opening in level["openings"]:
        a, b = wall_axes[opening["wallId"]]
        offset, width = opening["offsetMm"], opening["widthMm"]
        length = math.dist(a, b)
        aperture = [vec((a[0] + (b[0] - a[0]) * distance / length,
                        a[1] + (b[1] - a[1]) * distance / length))
                    for distance in (offset, offset + width)]
        openings.append((opening["kind"], tuple(sorted(aperture)), tuple(sorted((a, b))),
                         opening["heightMm"], opening["sillHeightMm"]))
    rooms = sorted((room["label"], room["type"] or "", round(room["areaSqMm"], 4),
                    ring_signature(room["polygon"]),
                    sorted(ring_signature(hole) for hole in room.get("holes", [])))
                   for room in level["rooms"])
    structures = sorted(json.dumps([element["kind"], element["geometry"], element["elevation"]], sort_keys=True)
                        for element in level["structural"])
    return [walls, sorted(openings), rooms, structures]


def extraction_summary(path, work, original=None, original_revision=None):
    artifact = {"sourceKind": "dwg" if original else "dxf", "sizeBytes": path.stat().st_size,
                "sha256": digest(path), "dxfRevision": header_revision(path)}
    if original:
        artifact["conversion"] = {"provider": "libredwg", "providerVersion": "0.15",
                                  "originalSha256": digest(original), "originalRevision": original_revision}
    request = {"schemaVersion": 1, "operation": "extract", "overrides": {},
               "context": {"projectId": "qualification", "sourceId": "fixture", "jobId": "measurement",
                           "attempt": 1, "baseVersion": None, "artifact": artifact}}
    staged = work / "extract-input.dxf"
    req = work / "extract-request.json"
    result = work / "extract-result.json"
    shutil.copyfile(path, staged)
    req.write_text(json.dumps(request))
    try:
        run = subprocess.run([sys.executable, "-m", "cad_engine", "extract", staged,
                              "--request", req, "--output", result], capture_output=True, timeout=45)
        if not result.exists():
            return {"exit": run.returncode}
        data = json.loads(result.read_bytes())
        summary = {"status": data["status"], "exit": run.returncode}
        if "error" in data:
            summary["error"] = data["error"].get("code")
        if "reasons" in data:
            summary["reasons"] = data["reasons"]
        if "document" in data:
            level = data["document"]["levels"][0]
            # IDs and source refs can legitimately change across serialization.
            geometry = geometry_signature(level)
            summary["counts"] = [len(feature) for feature in geometry]
            summary["geometrySha256"] = hashlib.sha256(
                json.dumps(geometry).encode()
            ).hexdigest()
        return summary
    except subprocess.TimeoutExpired:
        return {"status": "timeout"}
    finally:
        for item in (staged, req, result):
            item.unlink(missing_ok=True)


def evaluate(kind, reference, original, work, engine=False):
    work.mkdir()
    copy = work / "original.dwg"
    output = work / "derived.dxf"
    shutil.copyfile(original, copy)
    output.touch()
    conversion = measure("convert", work)
    verification = measure("verify", work)
    with copy.open("rb") as stream:
        original_revision = stream.read(6).decode("ascii")
    report = {"fixture": original.name, "origin": kind, "originalSha256": digest(original),
              "originalRevision": original_revision,
              "derivedSha256": digest(output), "derivedBytes": output.stat().st_size,
              "referenceSha256": digest(reference), "conversion": conversion, "verification": verification}
    try:
        before = ezdxf.readfile(reference)
        after = ezdxf.readfile(output)
        report["units"] = [before.units, after.units]
        report["derivedRevision"] = after.dxfversion
        audit = ezdxf.readfile(output).audit()
        report["audit"] = {"errors": dict(Counter(int(e.code) for e in audit.errors)),
                           "fixes": dict(Counter(int(e.code) for e in audit.fixes))}
        first, second = describe(before), describe(after)
        report["features"] = {
            name: {"expected": sum(counts.values()), "actual": sum(second[name].values()),
                   "missing": sum((counts - second[name]).values()),
                   "extra": sum((second[name] - counts).values())}
            for name, counts in first.items()
        }
    except (ezdxf.DXFError, OSError, ValueError, TypeError, AttributeError, IndexError, KeyError) as error:
        report["comparisonError"] = type(error).__name__
    if engine:
        reference_extract = extraction_summary(reference, work)
        derived_extract = (extraction_summary(output, work, original, original_revision)
                           if verification["exit"] == 0 and conversion["exit"] == 0
                           and conversion["diagnosticLines"] == 0 else None)
        report["extraction"] = {"reference": reference_extract, "verifiedDerivative": derived_extract,
                                "matches": reference_extract == derived_extract}
    return report


def round_trip(label, name, revision, reference, work, engine=False):
    original = work / f"{label}_{name}.dwg"
    write = subprocess.run([ROOT / "bin/dxf2dwg", "--as", revision, "-o", original, reference],
                           capture_output=True, check=False, timeout=45)
    if write.returncode or not original.exists():
        return {"fixture": original.name, "origin": "generated-round-trip", "writerExit": write.returncode}
    report = evaluate("generated-round-trip", reference, original, work / f"round-trip-{label}-{name}", engine)
    report["writerDiagnosticLines"] = sum(
        not line.startswith((b"Reading DXF file ", b"Writing DWG file "))
        for line in write.stderr.splitlines()
    )
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sources = parser.add_mutually_exclusive_group()
    sources.add_argument("--datasets", type=Path, help="offline local CAD datasets directory")
    sources.add_argument("--pair", type=Path, nargs=2, metavar=("DWG", "DXF"),
                         help="operator-supplied source-equivalent drawings")
    parser.add_argument("--engine", action="store_true", help="run assembled CAD V2 CLI from PYTHONPATH")
    arguments = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        temp = Path(temp)
        if arguments.pair:
            original, reference = arguments.pair
            report = evaluate("operator-supplied-pair", reference, original, temp / "pair", arguments.engine)
            print(json.dumps(report), flush=True)
        elif arguments.datasets:
            for label, filename in LOCAL_DATASETS.items():
                for name, revision in REVISIONS.items():
                    report = round_trip(label, name, revision, arguments.datasets / filename, temp, arguments.engine)
                    print(json.dumps(report), flush=True)
        else:
            generated = temp / "reference.dxf"
            generated_reference(generated)
            for name, revision in REVISIONS.items():
                public = ROOT / "fixtures" / f"example_{name}"
                print(json.dumps(evaluate("upstream-example-pair-provenance-unconfirmed",
                                          public.with_suffix(".dxf"), public.with_suffix(".dwg"),
                                          temp / ("upstream-" + name), arguments.engine)), flush=True)
                print(json.dumps(round_trip("generated", name, revision, generated, temp, arguments.engine)), flush=True)


if __name__ == "__main__":
    main()
