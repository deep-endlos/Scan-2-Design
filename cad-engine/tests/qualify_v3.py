"""Run the 16 approved development fixtures without publishing or writing CAD data."""

import argparse
import csv
import json
from collections import Counter
from hashlib import sha256
from pathlib import Path
from time import perf_counter

from shapely import Polygon

from cad_engine.diagnostics import EngineError
from cad_engine.extraction.integration_v3 import qualify_drawing
from cad_engine.extraction.structure import opening_beam_overlap
from cad_engine.extraction.wall_opening_contract import UnknownElevation
from cad_engine.extraction.model import Budget
from cad_engine.ingest import read_dxf
from test_ingest_fixtures import request_for
from v3_source_audit import write_source_audit

ORIGINALS = (
    ("rectangle", "sample_rectangle_centerline_mm.dxf", "AC1024", "4379b022a0dd9ce3a61e68d5d832f510b381a0c67ddbbd84e04192a3c47b4484"),
    ("house", "sample_house_mm.dxf", "AC1024", "593dcd633a85fab38684d77cb5be550410a42c213bbbd615637a433d2c5acf7b"),
    ("office-704", "704.dxf", "AC1014", "ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759"),
    ("apartment", "Apartment-413201.dxf", "AC1014", "26a237878b7376ac0d0d9c6693b69a3410f7589ccbc61945dcc3cc8f3a8f1414"),
)


def fixture_specs(path):
    for fixture_id, name, revision, digest in ORIGINALS:
        yield fixture_id, path / name, revision, digest, None, {}
    export = (path / "development-export").resolve()
    with (export / "DEVELOPMENT_EXPORT_MANIFEST.csv").open(encoding="utf-8-sig") as manifest:
        rows = list(csv.DictReader(manifest))
    assert len(rows) == len({r["fixtureId"] for r in rows}) == 12
    for row in rows:
        assert (row["split"], row["sourceKind"]) == ("development", "dxf")
        assert row["exportStatus"] in ("approved_unscored", "diagnostic_only", "supplementary_unscored")
        source = (export / row["sourcePath"]).resolve()
        assert source.is_relative_to(export)
        yield row["fixtureId"], source, row["sourceRevision"], row["sourceSha256"], int(row["sourceSizeBytes"]), {}
    _, name, revision, digest = ORIGINALS[-1]
    yield "apartment-metre-probe", path / name, revision, digest, None, {"unit": "m"}
    yield "apartment-metre-region-probe", path / name, revision, digest, None, {
        "unit": "m", "regionWcs": {"min": {"x": 2930.158, "y": 1891.232}, "max": {"x": 2958.002, "y": 1905.277}},
    }


def control(fixture_id, value):
    fixture_file = dict((row[0], Path(row[1]).stem) for row in ORIGINALS)[fixture_id]
    truth = json.loads(Path(f"backend/test/cad/fixtures/{fixture_file}.json").read_text(encoding="utf-8"))
    level, = value.document["levels"]
    nodes = {p["id"]: (p["x"], p["y"]) for p in level["nodes"]}
    walls = {w["id"]: w for w in level["walls"]}

    def pair(a, b):
        return tuple(sorted((a, b)))

    def points(row):
        return pair(tuple(row["a"].values()), tuple(row["b"].values()))

    measured_walls = {pair(nodes[w["startNodeId"]], nodes[w["endNodeId"]]): w["thicknessMm"] for w in walls.values()}
    assert measured_walls == {points(w): w["thicknessMm"] for w in truth["walls"]}
    predicted = set()
    for opening in level["openings"]:
        wall = walls[opening["wallId"]]
        a, b = nodes[wall["startNodeId"]], nodes[wall["endNodeId"]]
        length = ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) ** 0.5
        lo, hi = opening["offsetMm"], opening["offsetMm"] + opening["widthMm"]
        ends = [tuple(round(p + (q - p) * t / length, 7) for p, q in zip(a, b)) for t in (lo, hi)]
        predicted.add((opening["kind"], pair(*ends), pair(a, b)))
    truth_hosts = {w["id"]: points(w) for w in truth["walls"]}
    assert predicted == {(o["kind"], points(o), truth_hosts[o["wallId"]]) for o in truth["openings"]}

    def polygon(room):
        return Polygon([tuple(p.values()) for p in room["polygon"]],
                       [[tuple(p.values()) for p in ring] for ring in room.get("holes", [])])

    assert len(level["rooms"]) == len(truth["rooms"])
    matched = set()
    for expected in truth["rooms"]:
        reference = polygon(expected)
        matches = [i for i, observed in enumerate(level["rooms"]) if polygon(observed).equals(reference)]
        assert len(matches) == 1 and matches[0] not in matched
        matched.add(matches[0])
        if "label" in expected:
            assert expected["label"] == level["rooms"][matches[0]]["label"]
    metrics = {"exactWalls": len(measured_walls), "exactOpeningsAndHosts": len(predicted), "exactRooms": len(matched)}
    if fixture_id == "house":
        attachment, = [a for a in value.associations.attachments
                       if {"5D", "5E"} <= {r["handle"] for r in a.support.source_refs}]
        assert attachment.hypothesis_id in {o["id"] for o in level["openings"]}
        evidence = UnknownElevation("source_is_planar", attachment.support.source_refs)
        beam, = [s for s in value.structure.candidates if s.kind == "beam"]
        overlap = opening_beam_overlap(attachment.selected_axis, evidence, beam, Budget())
        assert overlap is not None and overlap.clearance_mm is None
        metrics["auditedBeamDoor"] = "hosted, independent XY overlap, clearance unknown"
    return metrics


def run(trial, previews, audit=None):
    fixture_id, path, revision, digest, size, choices = trial
    request = request_for(path, revision, "extract")
    artifact = request["context"]["artifact"]
    assert artifact["sha256"] == digest and (size is None or artifact["sizeBytes"] == size)
    request["overrides"] = choices
    started = perf_counter()
    drawing = read_dxf(path, request)
    read_ms = round((perf_counter() - started) * 1000)
    extracting = perf_counter()
    result = qualify_drawing(drawing, request)
    extract_ms = round((perf_counter() - extracting) * 1000)
    total_ms = round((perf_counter() - started) * 1000)
    evidence = result.evidence
    hosted = {o.id for host in result.hosts for o in host.openings}
    level = result.document["levels"][0] if result.document else None
    kinds = {o.id: o.kind for o in result.openings.candidates}
    outcome = {
        "fixture": fixture_id, "unit": evidence.unit.unit, "unitEvidence": evidence.unit.reason,
        "region": "user" if "regionWcs" in choices else evidence.region.status,
        "regionWcs": evidence.region.bounds_wcs,
        "suggestedRegionWcs": result.suggested_region,
        "choices": list(choices), "candidateWalls": len(result.walls.walls),
        "canonicalWalls": len(result.hosts), "hosted": Counter(kinds[key] for key in hosted),
        "unresolved": Counter(kind for key, kind in kinds.items() if key not in hosted),
        "structure": Counter(s.kind for s in result.structure.candidates),
        "rooms": len(level["rooms"]) if level else 0, "completeTopology": result.topology_complete,
        "editableGeometry": level is not None,
        "sourceVerticalDependencies": {
            "openings": len(hosted),
            "structure": sum(isinstance(s.elevation, UnknownElevation) for s in result.structure.candidates),
        },
        "unexplainedGaps": sum(i.code == "UNEXPLAINED_GAP" for i in result.issues),
        "blocking": result.review, "findings": Counter(i.code for i in result.issues),
        "readMs": read_ms, "extractMs": extract_ms, "engineTotalMs": total_ms, "stages": result.stages,
    }
    if fixture_id in ("rectangle", "house"):
        outcome["control"] = control(fixture_id, result)
    if previews and level:
        (previews / f"{fixture_id}.json").write_text(json.dumps(result.document), encoding="utf-8")
    if audit:
        write_source_audit(audit, fixture_id, drawing, result)
    return outcome


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixtures", type=Path, default=Path("datasets/cad"))
    parser.add_argument("--previews", type=Path)
    parser.add_argument("--audit", type=Path, help="Local private output directory for source evidence and overlays")
    parser.add_argument("--trial", action="append", help="Run only the named trial. Repeat for multiple trials.")
    args = parser.parse_args()
    manifest = args.fixtures / "development-export/DEVELOPMENT_EXPORT_MANIFEST.csv"
    print(json.dumps({"manifestSha256": sha256(manifest.read_bytes()).hexdigest()}), flush=True)
    for output in (args.previews, args.audit):
        if output:
            output.mkdir(parents=True, exist_ok=True)
    trials = list(fixture_specs(args.fixtures))
    if args.trial and (unknown := set(args.trial) - {trial[0] for trial in trials}):
        parser.error(f"Unknown trials: {', '.join(sorted(unknown))}")
    for trial in trials:
        if args.trial and trial[0] not in args.trial:
            continue
        try:
            row = run(trial, args.previews, args.audit)
        except EngineError as error:
            row = {"fixture": trial[0], "error": error.code}
        print(json.dumps(row), flush=True)


if __name__ == "__main__":
    main()
