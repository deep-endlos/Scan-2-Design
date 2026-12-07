import hashlib
import json
import os
from pathlib import Path
import subprocess
import unittest

from cad_engine.geometry import wcs_to_mm
from cad_engine.ingest import read_dxf
from cad_engine.ingest.inspection import inspect_drawing
from cad_engine.ingest.metadata import drawing_metadata
from cad_engine.ingest.units import resolve_units

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "datasets/cad"
NODE = os.getenv("CAD_TEST_NODE", "node")


def request_for(path, revision, operation="inspect"):
    data = path.read_bytes()
    request = {"schemaVersion": 1, "operation": operation, "context": {
        "projectId": "fixture", "sourceId": "fixture-source", "jobId": "fixture-job", "attempt": 1, "baseVersion": None,
        "artifact": {"sourceKind": "dxf", "sha256": hashlib.sha256(data).hexdigest(), "sizeBytes": len(data), "dxfRevision": revision},
    }}
    if operation == "extract":
        request["overrides"] = {}
    return request


RAW_INVENTORY = """
import {readFileSync} from 'node:fs';
import {scanDxf, value, histogram} from './backend/test/cad/raw-dxf.mjs';
const raw = scanDxf(readFileSync(process.argv[1]));
const grouped = Object.groupBy(raw.entities, raw.space);
const types = Object.fromEntries(Object.entries(grouped).map(([k, v]) => [k, histogram(v, e => e.type)]));
const layers = Object.fromEntries(Object.entries(grouped).map(([k, v]) => [k, histogram(v, e => value(e, 8))]));
const layerCount = raw.layerCount;
console.log(JSON.stringify({types, layers, layerCount}));
"""


class ExactFixtureTests(unittest.TestCase):
    def read_fixture(self, name, revision, digest):
        path = FIXTURES / name
        if not path.exists() and not os.getenv("CAD_REQUIRE_DATASETS"):
            self.skipTest("Exact local CAD fixture is absent")
        request = request_for(path, revision)
        self.assertEqual(request["context"]["artifact"]["sha256"], digest)
        drawing = read_dxf(path, request)
        metadata = drawing_metadata(drawing)
        self.assertIsNotNone(metadata)
        raw = subprocess.run([NODE, "--input-type=module", "-e", RAW_INVENTORY, str(path)], cwd=ROOT,
                             check=False, capture_output=True, timeout=20)
        self.assertEqual(raw.returncode, 0, raw.stderr.decode(errors="replace"))
        inventory = json.loads(raw.stdout)
        self.assertEqual(metadata.top_level_types, inventory["types"])
        self.assertEqual(len(metadata.layer_styles), inventory["layerCount"])
        for field, raw_counts in inventory["layers"].items():
            count_key = {"model": "modelEntityCount", "paper": "paperEntityCount"}[field]
            self.assertEqual({layer["name"]: layer[count_key] for layer in metadata.layers if layer[count_key]}, raw_counts)
        return drawing, metadata, request

    def check_synthetic(self, name, expected_total):
        reference = json.loads((ROOT / "backend/test/cad/fixtures" / f"{name}.json").read_text(encoding="utf-8"))
        drawing, meta, request = self.read_fixture(f"{name}.dxf", "AC1024", reference["sha256"])
        entities = drawing["records"]["entities"]
        self.assertEqual(len(entities), expected_total)
        self.assertEqual(drawing["diagnostics"], [])
        self.assertEqual(meta.decoded_revision, "AC1024")
        self.assertEqual(inspect_drawing(drawing, request)["inspection"]["suggestedUnits"], [{"unit": "mm", "evidence": ["header"]}])
        self.assertEqual({e["ref"]["handle"] for e in entities if e["kind"] in ("path", "hatch")}, set(reference["source"]["geometryHandles"]))
        self.assertEqual(
            {e["ref"]["handle"]: e["text"] for e in entities if e["kind"] == "text"},
            {label["handle"]: label["text"] for label in reference["source"].get("annotations", [])},
        )
        return drawing

    def test_rectangle_matches_raw_inventory_and_bounds(self):
        drawing = self.check_synthetic("sample_rectangle_centerline_mm", 4)
        bounds = drawing["records"]["modelBoundsWcs"]
        self.assertEqual((bounds["max"]["x"] - bounds["min"]["x"], bounds["max"]["y"] - bounds["min"]["y"]), (6000, 4000))

    def test_house_keeps_labels_and_arc_geometry(self):
        drawing = self.check_synthetic("sample_house_mm", 70)
        self.assertEqual(len([e for e in drawing["records"]["entities"] if "arcCenterWcs" in e]), 5)

    def test_office_keeps_r14_identity_paper_ownership_and_measured_inches(self):
        drawing, meta, request = self.read_fixture("704.dxf", "AC1014", "ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759")
        self.assertEqual((meta.original_revision, meta.decoded_revision), ("AC1014", "AC1015"))
        self.assertIsNone(drawing["records"]["insunits"])
        self.assertEqual((meta.length_format, meta.measurement_system), (4, 0))
        self.assertEqual((sum(meta.top_level_types["model"].values()), sum(meta.top_level_types["paper"].values())), (373, 286))
        wall = next(layer for layer in meta.layers if layer["name"] == "WALL")
        self.assertEqual((wall["modelEntityCount"], wall["paperEntityCount"]), (46, 24))
        by_handle = {e["ref"]["handle"]: e for e in drawing["records"]["entities"]}
        long = by_handle["7A93E4"]
        self.assertAlmostEqual(long["measuredDrawingUnits"], 87)
        self.assertEqual(long["displayedText"], "7'-3\"")
        self.assertEqual(meta.entities[long["id"]].graphics_block, "*D2956")
        self.assertEqual(by_handle["7A9450"]["measuredDrawingUnits"], 9)
        self.assertEqual(by_handle["7A9450"]["displayedText"], '9"')
        arc = next(e for e in drawing["records"]["entities"] if e["ref"]["handle"] == "83868D" and
                   [step["handle"] for step in e["ref"]["insertPath"]] == ["83B139", "838626"])
        self.assertAlmostEqual(arc["path"]["pointsWcs"][0]["x"], -15549.0882, places=3)
        self.assertAlmostEqual(arc["path"]["pointsWcs"][0]["y"], 14403.8588, places=3)
        units = resolve_units(drawing)
        self.assertEqual((units.unit, units.confidence), ("in", "high"))
        self.assertEqual(inspect_drawing(drawing, request)["inspection"]["suggestedUnits"], [{"unit": "in", "evidence": ["dimension"]}])
        a = by_handle["7336F6"]["path"]["pointsWcs"][0]["x"]
        b = by_handle["7336EB"]["path"]["pointsWcs"][0]["x"]
        self.assertAlmostEqual(abs(a - b), 369)
        self.assertAlmostEqual(wcs_to_mm({"x": abs(a - b), "y": 0}, units.unit)["x"], 9372.6)
        self.assertEqual(len(drawing["records"]["entities"]), len({e["id"] for e in drawing["records"]["entities"]}))
