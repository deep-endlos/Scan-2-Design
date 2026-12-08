import copy
import hashlib
import json
import math
import os
import subprocess
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path
from unittest.mock import patch

from shapely import Polygon

from cad_engine.contracts.wire import MM_PER_UNIT
from cad_engine.extraction import extract_drawing
from cad_engine.extraction.classification import classify
from cad_engine.extraction.model import Budget, Diagnostics, ref_key
from cad_engine.extraction.walls import infer_wall_runs

ROOT = Path(__file__).resolve().parents[2]
MOCKS = Path(__file__).parent / "fixtures" / "extraction"
REFERENCES = ROOT / "backend" / "test" / "cad" / "fixtures"
DATASETS = ROOT / "datasets" / "cad"


def load(path):
    return json.loads(path.read_bytes())


def xy(p):
    return p["x"], p["y"]


def point(x, y):
    return {"x": x, "y": y}


def line(handle, a, b, layer="WALLS", **overrides):
    return shape(handle, (a, b), layer, entityType="LINE", closed=False, **overrides)


def shape(handle, path, layer, *, entityType="LWPOLYLINE", closed=True, **overrides):
    return {
        "id": handle, "entityType": entityType, "space": {"kind": "model"}, "kind": "path",
        "ref": {"handle": handle, "insertPath": []}, "authoredLayer": layer, "effectiveLayer": layer,
        "path": {"pointsWcs": [point(*p) for p in path], "closed": closed}, **overrides,
    }


def rectangle(x0=0, y0=0, x1=6000, y1=4000):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def arc(handle, center, a, b, layer="DOORS"):
    return shape(handle, (a, b), layer, entityType="ARC", closed=False, arcCenterWcs=point(*center))


def request(digest="0" * 64, size=100, revision="AC1024", overrides=None):
    return {
        "schemaVersion": 1, "operation": "extract", "overrides": overrides or {},
        "context": {"projectId": "test-project", "sourceId": "test-source", "jobId": "test-job", "attempt": 1,
                    "baseVersion": None, "artifact": {"sourceKind": "dxf", "sha256": digest,
                                                       "sizeBytes": size, "dxfRevision": revision}},
    }


def mock_extract(entities, *, unit="mm", overrides=None, bounds=None, editable_draft=False):
    drawing = {"diagnostics": [], "records": {"schemaVersion": 1, "coordinateSystem": "wcs_drawing_units",
               "modelBoundsWcs": bounds, "insunits": None, "entities": entities}}
    inspection = {"modelBoundsWcs": bounds, "suggestedRegionWcs": None, "suggestedWallMode": None,
                  "layers": [], "suggestedUnits": [{"unit": unit, "evidence": ["header"]}] if unit else []}
    inspected = {"status": "ok", "inspection": inspection, "diagnostics": []} if unit else {
        "status": "review_required", "inspection": inspection, "diagnostics": [], "reasons": ["AMBIGUOUS_UNITS"],
    }
    with patch("cad_engine.extraction.inspect_drawing", return_value=inspected):
        return extract_drawing(drawing, request(overrides=overrides), editable_draft=editable_draft)


def assert_fixture(test, candidate, name):
    reference = load(REFERENCES / f"{name}.json")
    tolerances = reference["tolerances"]
    test.assertEqual(candidate["status"], "ok", candidate.get("reasons"))
    test.assertEqual(candidate["registration"]["measurement"], {"unit": "mm", "mmPerDrawingUnit": 1})
    level, = candidate["document"]["levels"]
    test.assertIsNone(level["ceilingHeightMm"])
    nodes = {node["id"]: xy(node) for node in level["nodes"]}
    wall_by_id = {wall["id"]: wall for wall in level["walls"]}
    test.assertEqual(len(nodes), len(level["nodes"]))
    test.assertEqual(len(wall_by_id), len(reference["walls"]))
    matched, expected_degree = {}, Counter()
    for expected in reference["walls"]:
        a, b = sorted([xy(expected["a"]), xy(expected["b"])])
        expected_degree.update([a, b])
        matches = [wall for wall in level["walls"]
                   if math.dist(a, nodes[wall["startNodeId"]]) <= tolerances["wallEndpointMm"]
                   and math.dist(b, nodes[wall["endNodeId"]]) <= tolerances["wallEndpointMm"]]
        wall, = matches
        test.assertNotIn(expected["id"], matched.values())
        test.assertLessEqual(abs(wall["thicknessMm"] - expected["thicknessMm"]), tolerances["thicknessMm"])
        matched[wall["id"]] = expected["id"]
    actual_degree = Counter(wall[end] for wall in level["walls"] for end in ("startNodeId", "endNodeId"))
    test.assertEqual(sum(count >= 3 for count in actual_degree.values()), sum(count >= 3 for count in expected_degree.values()))
    for node_id, degree in actual_degree.items():
        if degree >= 3:
            test.assertTrue(any(count == degree and math.dist(nodes[node_id], p) <= tolerances["wallEndpointMm"]
                                for p, count in expected_degree.items()))

    test.assertEqual(len(level["openings"]), len(reference["openings"]))
    unused = reference["openings"].copy()
    for aperture in level["openings"]:
        wall = wall_by_id[aperture["wallId"]]
        a, b = nodes[wall["startNodeId"]], nodes[wall["endNodeId"]]
        length = math.dist(a, b)
        stations = aperture["offsetMm"], aperture["offsetMm"] + aperture["widthMm"]
        positions = [tuple(p + (q - p) * s / length for p, q in zip(a, b)) for s in stations]
        matches = [want for want in unused if want["kind"] == aperture["kind"]
                   and want["wallId"] == matched[wall["id"]]
                   and all(math.dist(p, q) <= tolerances["apertureEndpointMm"]
                           for p, q in zip(positions, sorted([xy(want["a"]), xy(want["b"])])))]
        test.assertEqual(len(matches), 1)
        unused.remove(matches[0])

    test.assertEqual(len(level["structural"]), len(reference["structural"]))
    unused = reference["structural"].copy()
    for structure in level["structural"]:
        geometry = structure["geometry"]
        matches = [want for want in unused if structure["kind"] == want["kind"]
                   and math.dist(xy(geometry["center"]), xy(want["center"])) <= tolerances["structuralCenterMm"]
                   and all(abs(p - q) <= tolerances["structuralDimensionMm"]
                           for p, q in zip(sorted([geometry["widthMm"], geometry["depthMm"]]),
                                           sorted([want["widthMm"], want["depthMm"]])))]
        test.assertEqual(len(matches), 1)
        test.assertEqual(structure["status"], "suggested")
        unused.remove(matches[0])

    test.assertEqual(len(level["rooms"]), len(reference["rooms"]))
    unused = reference["rooms"].copy()
    for room in level["rooms"]:
        found = Polygon([xy(p) for p in room["polygon"]], [[xy(p) for p in ring] for ring in room.get("holes", [])])
        test.assertTrue(found.is_valid and found.exterior.is_ccw)
        for want in unused:
            expected = Polygon([xy(p) for p in want["polygon"]], [[xy(p) for p in ring] for ring in want.get("holes", [])])
            if found.intersection(expected).area / found.union(expected).area >= tolerances["roomIou"]:
                test.assertEqual(room["label"], want.get("label", ""))
                test.assertEqual(room["type"], want.get("type"))
                unused.remove(want)
                break
        else:
            test.fail("Room geometry missed the independent tolerance")
    return level


class ExtractionMocks(unittest.TestCase):
    def test_independent_fixtures_and_order_stability(self):
        for name in ("sample_rectangle_centerline_mm", "sample_house_mm"):
            with self.subTest(name=name):
                records = load(MOCKS / f"{name}.json")
                result = mock_extract(records["entities"], bounds=records["modelBoundsWcs"])
                level = assert_fixture(self, result, name)
                self.assertEqual(result, mock_extract(records["entities"][::-1], bounds=records["modelBoundsWcs"]))
                if "rectangle" in name:
                    self.assertTrue(all(wall["thicknessMm"] == 150 for wall in level["walls"]))
                else:
                    self.assertEqual(Counter(aperture["kind"] for aperture in level["openings"]), {"door": 5, "window": 7})

    def test_missing_units_and_partial_layer_mapping(self):
        shell = shape("A", rectangle(), "UNCLASSIFIED")
        missing = mock_extract([shell], unit=None)
        self.assertEqual(missing["reasons"], ["AMBIGUOUS_UNITS"])
        self.assertNotIn("document", missing)
        selected = mock_extract([shell], unit=None, overrides={"unit": "mm", "layerRoles": {"unclassified": "wall"}})
        self.assertEqual(selected["status"], "ok")

    def test_select_one_region_and_keep_decoration_out_of_topology(self):
        first = shape("A", rectangle(), "WALLS")
        distant = shape("B", rectangle(30_000, 0, 36_000, 4000), "WALLS")
        paper = shape("C", rectangle(), "WALLS", space={"kind": "paper", "layout": "Sheet"})
        unknown = shape("D", rectangle(), "WALLS", space={"kind": "unknown"})
        sheet = shape("E", rectangle(-50, -50, 6050, 4050), "TITLE-WALL")
        viewport = shape("F", rectangle(50, 50, 5950, 3950), "WALLS", entityType="VIEWPORT")
        furniture = shape("10", rectangle(200, 200, 1500, 900), "WALLS",
                          ref={"handle": "10", "insertPath": [{"handle": "11", "block": "Furniture", "row": 0, "column": 0}]})
        records = [first, distant, paper, unknown, sheet, viewport, furniture]
        review = mock_extract(records)
        self.assertEqual(review["reasons"], ["AMBIGUOUS_REGION"])
        self.assertNotIn("document", review)
        chosen = mock_extract(records, overrides={"regionWcs": {"min": point(-100, -100), "max": point(6100, 4100)}})
        self.assertEqual(chosen["status"], "ok")
        self.assertEqual({wall["source"]["ref"] for wall in chosen["document"]["levels"][0]["walls"]}, {"A"})

    def test_mixed_footprints_centerlines_cross_and_verified_jamb_gap(self):
        records = [shape("A", rectangle(0, -100, 1000, 100), "WALLS"),
                   shape("B", rectangle(1900, -100, 6000, 100), "WALLS"),
                   line("C", (0, 0), (0, 4000), "WALL-CENTERLINE"),
                   line("D", (6000, 0), (6000, 4000), "WALL-CENTERLINE"),
                   line("E", (0, 4000), (6000, 4000), "WALL-CENTERLINE"),
                   line("F", (3000, 75), (3000, 4075), "WALL-CENTERLINE"),
                   line("10", (0, 2000), (6000, 2000), "WALL-CENTERLINE")]
        result = mock_extract(records)
        self.assertEqual(result["status"], "ok", result)
        level = result["document"]["levels"][0]
        self.assertEqual(len(level["rooms"]), 4)
        self.assertEqual(len(level["walls"]), 12)
        gap, = level["openings"]
        self.assertEqual((gap["kind"], gap["offsetMm"], gap["widthMm"]), ("opening", 1000, 900))
        uncapped = [line("A1", (0, -100), (1000, -100)), line("A2", (0, 100), (1000, 100)),
                    line("A3", (1900, -100), (6000, -100)), line("A4", (1900, 100), (6000, 100)), *records[2:]]
        undecided = mock_extract(uncapped)
        self.assertEqual(undecided["status"], "review_required")
        self.assertIn("INCOMPLETE_TOPOLOGY", undecided["reasons"])

    def test_competing_face_pairs_and_office_scale_regression(self):
        handles = ("7336F6", "7336EB")
        entities = [line(handles[0], (0, 0), (0, 960)), line(handles[1], (369, 0), (369, 960)),
                    line("A", (9, 0), (9, 960)), line("B", (360, 0), (360, 960))]
        drawing = {"entities": entities}
        diagnostics = Diagnostics([])
        features, _ = classify(drawing, "in", {}, diagnostics)
        left, right = [feature for feature in features if feature.ref["handle"] in handles]
        self.assertAlmostEqual(abs(left.points[0][0] - right.points[0][0]), 9372.6)
        runs, mode = infer_wall_runs(features, "double_line", Budget(), diagnostics)
        self.assertEqual(mode, "double_line")
        self.assertEqual(len(runs), 2)
        for run in runs:
            self.assertAlmostEqual(run.thickness, 228.6)
            self.assertFalse(set(handles) <= {ref_key(ref) for ref in run.refs})

        diagnostics = Diagnostics([])
        equal_faces, _ = classify({"entities": [line(hex(i)[2:], (x, 0), (x, 5000))
                                     for i, x in enumerate((0, 150, 300))]}, "mm", {}, diagnostics)
        runs, _ = infer_wall_runs(equal_faces, None, Budget(), diagnostics)
        self.assertEqual(runs, [])
        self.assertEqual({ref["handle"] for row in diagnostics.result() for ref in row["examples"]}, {"0", "1", "2"})

    def test_rotated_mirrored_geometry_and_semantic_exclusions(self):
        records = load(MOCKS / "sample_house_mm.json")["entities"]
        cosine, sine = math.cos(0.32), math.sin(0.32)

        def transform(p):
            x, y = xy(p)
            return point(-5000 - cosine * x - sine * y, 2000 - sine * x + cosine * y)

        for record in records:
            if record["kind"] == "text":
                record["anchorWcs"] = transform(record["anchorWcs"])
            else:
                record["path"]["pointsWcs"] = [transform(p) for p in record["path"]["pointsWcs"]]
                if "arcCenterWcs" in record:
                    record["arcCenterWcs"] = transform(record["arcCenterWcs"])
        text = copy.deepcopy(records[-1])
        text.update(id="AC", text="KITCHEN", authoredLayer="A-DIMS", effectiveLayer="A-DIMS")
        text["ref"]["handle"] = "AC"
        result = mock_extract([*records, text])
        self.assertEqual(result["status"], "ok", result.get("diagnostics"))
        level = result["document"]["levels"][0]
        self.assertEqual(Counter(aperture["kind"] for aperture in level["openings"]), {"door": 5, "window": 7})
        self.assertEqual({room["type"] for room in level["rooms"]}, {"living", "bedroom", "bathroom", "kitchen"})

    def test_interrupted_face_and_double_door_leaves(self):
        records = [line("A", (0, -100), (6000, -100)), line("B", (0, 100), (1200, 100)),
                   line("C", (3000, 100), (6000, 100)),
                   line("D", (0, 0), (0, 4000), "WALL-CENTERLINE"),
                   line("E", (6000, 0), (6000, 4000), "WALL-CENTERLINE"),
                   line("F", (0, 4000), (6000, 4000), "WALL-CENTERLINE"),
                   arc("10", (1200, 0), (2100, 0), (1200, 900)),
                   arc("11", (3000, 0), (2100, 0), (3000, 900))]
        result = mock_extract(records)
        self.assertEqual(result["status"], "ok", result.get("diagnostics"))
        level = result["document"]["levels"][0]
        self.assertEqual(len(level["walls"]), 4)
        opening, = level["openings"]
        self.assertEqual((opening["swing"], opening["offsetMm"], opening["widthMm"]), ("double", 1200, 1800))

    def test_window_block_geometry_and_ambiguous_junction_door(self):
        shell = shape("A", rectangle(), "WALLS")
        records = [shell, line("B", (0, 2000), (6000, 2000)), line("C", (3000, 0), (3000, 4000)),
                   arc("D", (3000, 2000), (3900, 2000), (3000, 2900))]
        window = shape("E", rectangle(1300, -35, 2500, 35), "WALLS",
                       ref={"handle": "E", "insertPath": [{"handle": "F", "block": "A-Window-12", "row": 0, "column": 0}]})
        result = mock_extract([*records, window])
        self.assertEqual(result["status"], "ok", result.get("diagnostics"))
        opening, = result["document"]["levels"][0]["openings"]
        self.assertEqual((opening["kind"], opening["offsetMm"], opening["widthMm"]), ("window", 1300, 1200))
        self.assertTrue(any(row["code"] == "AMBIGUOUS_OPENING" and "D" in {ref["handle"] for ref in row["examples"]}
                            for row in result["diagnostics"]))

    def test_canonical_holes_and_deliberate_interior_wall_end(self):
        shell = shape("A", rectangle(), "WALLS")
        inner = shape("B", rectangle(3000, 1400, 4700, 3000), "WALLS")
        stub = line("C", (0, 1900), (1500, 1900))
        result = mock_extract([shell, inner, stub])
        self.assertEqual(result["status"], "ok", result.get("diagnostics"))
        exterior, interior = sorted(result["document"]["levels"][0]["rooms"], key=lambda room: -room["areaSqMm"])
        self.assertEqual(len(exterior["holes"]), 1)
        self.assertNotIn("holes", interior)
        footprint = Polygon([xy(p) for p in exterior["polygon"]], [[xy(p) for p in ring] for ring in exterior["holes"]])
        self.assertTrue(footprint.is_valid)
        self.assertAlmostEqual(footprint.area, (6000 - 150) * (4000 - 150) - (1700 + 150) * (1600 + 150) - (1500 - 75) * 150)

    def test_collapse_hatch_outline_preserve_neighbors_and_exclude_remote(self):
        shell = shape("A", rectangle(), "WALLS")
        a = shape("B", rectangle(500, 500, 800, 800), "COLUMNS")
        b = shape("C", rectangle(825, 500, 1125, 800), "COLUMNS")
        duplicate = {key: value for key, value in a.items() if key != "path"}
        duplicate.update(id="D", kind="hatch", entityType="HATCH", rings=[a["path"]], ref={"handle": "D", "insertPath": []})
        remote = shape("E", rectangle(8050, 500, 8350, 800), "COLUMNS")
        beam = rectangle(1500, 1400, 3900, 1660)
        outline = [line(handle, p, q, "BEAMS") for handle, (p, q) in
                   zip(("10", "11", "12", "13"), zip(beam, beam[1:] + beam[:1]))]
        structures = mock_extract([shell, a, b, duplicate, remote, *outline])["document"]["levels"][0]["structural"]
        self.assertEqual(Counter(structure["kind"] for structure in structures), {"column": 2, "beam": 1})
        self.assertTrue(any("B+D" in structure["reason"] for structure in structures))
        self.assertEqual({structure["status"] for structure in structures}, {"suggested"})


    def test_structural_boundary_closes_interrupted_wall_and_dissolves_overlaps(self):
        records = [
            line("A", (0, 0), (6000, 0)),
            line("B", (6000, 0), (6000, 4000)),
            line("C", (6000, 4000), (3000, 4000)),
            line("D", (2400, 4000), (0, 4000)),
            line("E", (0, 4000), (0, 0)),
            line("F", (2000, 0), (6000, 0)),
            line("10", (0, 0), (6000, 0)),
            shape("11", rectangle(2400, 3800, 3000, 4200), "COLUMNS"),
            shape("12", rectangle(7020, 3950, 7620, 4450), "COLUMNS"),
        ]
        result = mock_extract(records)
        level, = result["document"]["levels"]
        room, = level["rooms"]
        self.assertAlmostEqual(room["areaSqMm"], 6000 * 4000 - 600 * 200)
        column, = level["structural"]
        self.assertEqual(column["geometry"]["center"], point(2700, 4000))
        self.assertFalse(any("11" in wall["source"]["ref"].split("+") for wall in level["walls"]))
        self.assertEqual(mock_extract(records[::-1]), result)

        rcc = shape("11", rectangle(2400, 3800, 3000, 4200), "S-RCC")
        result = mock_extract([*records[:7], rcc])
        self.assertEqual(len(result["document"]["levels"][0]["rooms"]), 1)

    def test_glazing_closes_room_and_does_not_bridge_large_gaps(self):
        records = [
            line("A", (0, 0), (6000, 0)),
            line("B", (6000, 0), (6000, 4000)),
            line("C", (0, 4000), (0, 0)),
            line("D", (0, 4000), (6000, 4000), "GLAZING"),
        ]
        level, = mock_extract(records)["document"]["levels"]
        self.assertEqual(len(level["walls"]), 3)
        self.assertEqual(level["rooms"][0]["areaSqMm"], 24_000_000)
        short_gap = [*records[:3], line("D", (0, 4000), (5995, 4000), "GLAZING")]
        self.assertEqual(len(mock_extract(short_gap)["document"]["levels"][0]["rooms"]), 1)
        long_gap = [*records[:3], line("D", (0, 4000), (5900, 4000), "GLAZING")]
        self.assertIn("INCOMPLETE_TOPOLOGY", mock_extract(long_gap)["reasons"])

    def test_open_layout_can_return_editable_walls_without_a_selected_region(self):
        records = [line("A", (0, 0), (6000, 0)), line("B", (6000, 0), (6000, 4000)),
                   line("C", (0, 0), (0, 4000))]
        self.assertEqual(mock_extract(records)["reasons"], ["INCOMPLETE_TOPOLOGY"])
        candidate = mock_extract(records, editable_draft=True)
        level, = candidate["document"]["levels"]
        self.assertEqual(len(level["walls"]), 3)
        self.assertEqual(level["rooms"], [])
        self.assertIsNone(level["ceilingHeightMm"])
        self.assertTrue(any(row["code"] == "INCOMPLETE_TOPOLOGY" for row in candidate["diagnostics"]))


@unittest.skipUnless(os.environ.get("CAD_EXTRACTION_REAL") == "1", "Set CAD_EXTRACTION_REAL=1 with the local datasets")
class RealIngestion(unittest.TestCase):
    def run_cli(self, name, *, revision="AC1024", operation="extract", overrides=None, editable_draft=False):
        source = DATASETS / f"{name}.dxf"
        data = source.read_bytes()
        control = request(hashlib.sha256(data).hexdigest(), len(data), revision, overrides)
        if operation == "inspect":
            control["operation"] = "inspect"
            control.pop("overrides")
        with tempfile.TemporaryDirectory() as scratch:
            input_json, output_json = Path(scratch) / "request.json", Path(scratch) / "output.json"
            input_json.write_text(json.dumps(control), encoding="utf-8")
            result = subprocess.run([sys.executable, "-m", "cad_engine", operation, str(source),
                                     "--request", str(input_json), "--output", str(output_json),
                                     *(["--editable-draft"] if editable_draft else [])],
                                    capture_output=True, timeout=45)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout, b"")
            verified = load(output_json)
        self.assertEqual(verified["context"], control["context"])
        return verified

    def test_real_rectangle_and_house(self):
        for name in ("sample_rectangle_centerline_mm", "sample_house_mm"):
            with self.subTest(name=name):
                output = self.run_cli(name)
                self.assertEqual(output["registration"]["dxfSha256"], load(REFERENCES / f"{name}.json")["sha256"])
                assert_fixture(self, output, name)

    def test_office_dimensional_evidence_and_exclusions(self):
        from cad_engine.ingest import read_dxf

        inspection = self.run_cli("704", revision="AC1014", operation="inspect")
        self.assertEqual(inspection["inspection"]["suggestedUnits"], [{"unit": "in", "evidence": ["dimension"]}])
        output = self.run_cli("704", revision="AC1014")
        self.assertEqual(output["status"], "ok")
        self.assertEqual(output["registration"]["measurement"], {"unit": "in", "mmPerDrawingUnit": 25.4})
        self.assertEqual(output["registration"]["dxfSha256"],
                         "ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759")
        self.assertTrue(any(row["code"] == "INCOMPLETE_TOPOLOGY" for row in output["diagnostics"]))

        drawing = read_dxf(DATASETS / "704.dxf", {"schemaVersion": 1, "operation": "extract", "overrides": {},
                                                  "context": output["context"]})
        diagnostics = Diagnostics(drawing["diagnostics"])
        all_features, _ = classify(drawing["records"], "in", {}, diagnostics)
        false_handles = {"7336F6", "7336EB"}
        false_faces = [feature for feature in all_features if feature.ref["handle"] in false_handles]
        self.assertEqual(len(false_faces), 2)
        self.assertAlmostEqual(abs(false_faces[0].points[0][0] - false_faces[1].points[0][0]), 369 * MM_PER_UNIT["in"])
        level, = output["document"]["levels"]
        wall_refs = [set(wall["source"]["ref"].split("+")) for wall in level["walls"]]
        self.assertTrue(wall_refs)
        self.assertFalse(any(false_handles <= refs for refs in wall_refs))
        self.assertFalse({"7CAA0F", "7CAABD"} & set().union(*wall_refs))
        structures = level["structural"]
        self.assertTrue(structures)
        self.assertTrue(all(structure["status"] == "suggested" for structure in structures))
        self.assertTrue(all(all(ref not in structure["reason"] for ref in ("7CAAC4", "7CAABE", "8B304B"))
                            for structure in structures))
        self.assertEqual(len(structures), len({(structure["kind"], xy(structure["geometry"]["center"])) for structure in structures}))
        self.assertEqual(Counter(item["kind"] for item in level["openings"]), {"door": 2, "window": 1})
        self.assertIn("TOILET", {room["label"] for room in level["rooms"]})
        office, = [room for room in level["rooms"] if room["label"] == "OFFICE"]
        self.assertTrue(Polygon([xy(p) for p in office["polygon"]]).is_valid)
        self.assertIsNone(level["ceilingHeightMm"])
        # Compare with the diagnostic source-line experiment using a range rather than an architectural golden.
        self.assertAlmostEqual(office["areaSqMm"] / 1e6, 245.764, delta=1)

    def test_office_returns_an_editable_candidate_only_on_explicit_request(self):
        overrides = {"regionWcs": {"min": point(-15949.54, 13325.82), "max": point(-15816.98, 14437.88)}}
        strict = self.run_cli("704", revision="AC1014", overrides=overrides)
        self.assertEqual(strict["status"], "review_required")
        self.assertIn("INCOMPLETE_TOPOLOGY", strict["reasons"])
        self.assertNotIn("document", strict)
        draft = self.run_cli("704", revision="AC1014", overrides=overrides, editable_draft=True)
        self.assertEqual(draft["status"], "ok")
        self.assertEqual(draft["registration"]["dxfSha256"], strict["context"]["artifact"]["sha256"])
        self.assertEqual(draft["registration"]["measurement"], {"unit": "in", "mmPerDrawingUnit": 25.4})
        level, = draft["document"]["levels"]
        self.assertTrue(level["walls"])
        self.assertIsNone(level["ceilingHeightMm"])
