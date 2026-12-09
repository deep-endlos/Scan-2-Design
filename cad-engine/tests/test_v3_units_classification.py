import json
import os
import unittest
from collections import Counter
from dataclasses import asdict
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import ezdxf
from ezdxf.math import Matrix44, Vec3

from cad_engine.contracts.wire import MM_PER_UNIT
from cad_engine.diagnostics import EngineError
from cad_engine.ingest.inspection import inspect_drawing
from cad_engine.ingest.normalization import EvidenceRecord, NormalizedEvidence, normalize_drawing, normalize_dxf
from cad_engine.ingest.reader import read_dxf
from cad_engine.ingest.units import HEADER_UNITS
from test_ingest_fixtures import FIXTURES, request_for

SYNTHETIC = Path(__file__).parent / "fixtures/normalization"
FULL_REGION = {"min": {"x": -100, "y": -100}, "max": {"x": 10000, "y": 5000}}


def add_fixture(model, factor=1.0, rename=None):
    content = json.loads((SYNTHETIC / "evidence-input.json").read_text(encoding="utf-8"))
    handles = {}

    def point(p):
        return tuple(value / factor for value in p)

    for kind, rows in content.items():
        if kind == "units":
            continue
        for row in rows:
            layer = rename.get(row["layer"], row["layer"]) if rename else row["layer"]
            attributes = {"layer": layer}
            if kind == "lines":
                entity = model.add_line(point(row["a"]), point(row["b"]), dxfattribs=attributes)
            elif kind == "arcs":
                entity = model.add_arc(point(row["center"]), row["radius"] / factor, *row["angles"], dxfattribs=attributes)
            else:
                entity = model.add_lwpolyline([point(p) for p in row["points"]], close=True, dxfattribs=attributes)
            handles[row["key"]] = entity.dxf.handle
    return handles


def by_handle(result: NormalizedEvidence) -> dict[str, EvidenceRecord]:
    return {row.source["ref"]["handle"]: row for row in result.records}


class NormalizedEvidenceTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / "synthetic.dxf"

    def read(self, doc, overrides=None, observe=None):
        doc.saveas(self.path)
        request = request_for(self.path, "AC1024", "extract")
        request["overrides"] = overrides or {}
        return normalize_dxf(self.path, request, observe=observe)

    def test_declared_mm_cm_m_inches_and_feet(self):
        for code, unit in HEADER_UNITS.items():
            with self.subTest(unit=unit):
                doc = ezdxf.new("R2010", units=code)
                line = doc.modelspace().add_line((-1, 1), (0, 1), dxfattribs={"layer": "WALL"})
                evidence = self.read(doc)
                self.assertEqual((evidence.unit.unit, evidence.unit.reason), (unit, "declared_unit"))
                row = by_handle(evidence)[line.dxf.handle]
                self.assertEqual(row.paths_mm[0].points_mm, ((0, 0), (MM_PER_UNIT[unit], 0)))
                self.assertEqual(evidence.transform.to_wcs(row.paths_mm[0].points_mm[1]), {"x": 0, "y": 1})

    def test_scale_invariance_for_all_five_unspecified_drawing_scales(self):
        for unit, factor in MM_PER_UNIT.items():
            with self.subTest(unit=unit):
                doc = ezdxf.new("R2010", units=0)
                handles = add_fixture(doc.modelspace(), factor)
                evidence = self.read(doc)
                self.assertEqual(evidence.unit.unit, unit)
                self.assertEqual(evidence.unit.reason, "corroborated_geometry")
                rows = by_handle(evidence)
                end = rows[handles["face-b"]].paths_mm[0].points_mm[-1]
                self.assertAlmostEqual(end[0], 4000)
                self.assertAlmostEqual(end[1], 200)
                arc = rows[handles["swing"]]
                self.assertAlmostEqual(arc.paths_mm[0].points_mm[0][0] - arc.arc_center_mm[0], 800)
                self.assertEqual({obs.family for obs in evidence.unit.observations},
                                 {"door_width", "wall_thickness", "repeated_layout", "extents"})
                self.assertEqual(next(row.count for row in evidence.unit.observations if row.family == "repeated_layout"), 1)

    def test_extents_and_repeated_door_pattern_are_insufficient(self):
        doc = ezdxf.new("R2010", units=0)
        model = doc.modelspace()
        model.add_line((0, 0), (10000, 10000))
        extents_only = self.read(doc)
        self.assertIsNone(extents_only.unit.unit)
        self.assertEqual({row.family for row in extents_only.unit.observations}, {"extents"})
        for x in range(0, 8000, 2000):
            model.add_arc((x, 0), 800, 0, 90, dxfattribs={"layer": "DOOR"})
            model.add_line((x, 0), (x, 800), dxfattribs={"layer": "DOOR"})
        result = self.read(doc)
        self.assertIsNone(result.transform)
        self.assertIn("AMBIGUOUS_UNITS", result.review_reasons)
        self.assertEqual(next(row.count for row in result.unit.observations if row.family == "door_width"), 1)
        self.assertTrue(any("arcCenterWcs" in row.source for row in result.records))
        for row in result.records:
            self.assertEqual((row.paths_mm, row.anchor_mm, row.arc_center_mm), ((), None, None))

    def test_conflicting_door_and_wall_unit_evidence(self):
        doc = ezdxf.new("R2010", units=0)
        model = doc.modelspace()
        model.add_line((0, 0), (4000, 0), dxfattribs={"layer": "WALL"})
        model.add_line((0, 20), (4000, 20), dxfattribs={"layer": "WALL"})
        model.add_line((0, 0), (0, 800), dxfattribs={"layer": "DOOR"})
        model.add_arc((0, 0), 800, 0, 90, dxfattribs={"layer": "DOOR"})
        result = self.read(doc)
        self.assertEqual((result.unit.unit, result.unit.confidence, result.unit.reason),
                         (None, "conflicting", "conflicting_geometry"))
        millimetres = next(candidate for candidate in result.unit.ranked if candidate.unit == "mm")
        self.assertIn("wall_thickness", millimetres.conflicts)
        thickness = next(row for row in result.unit.observations if row.family == "wall_thickness")
        self.assertEqual(thickness.samples[0].lengths_drawing_units, (20.0,))
        self.assertEqual(len(thickness.samples[0].source_refs), 2)

    def test_dimension_geometry_and_override_precedence(self):
        doc = ezdxf.new("R2010", units=0)
        model = doc.modelspace()
        model.add_linear_dim(base=(0, 1), p1=(0, 0), p2=(3, 0), text="3 m").render()
        dimension = self.read(doc)
        self.assertEqual((dimension.unit.unit, dimension.unit.reason), ("m", "explicit_dimension"))
        sample = dimension.unit.observations[0].samples[0]
        self.assertEqual((sample.lengths_drawing_units, sample.displayed_mm), ((3.0,), 3000))
        model.add_linear_dim(base=(0, 2), p1=(0, 0), p2=(3, 0), text="3 mm").render()
        conflict = self.read(doc)
        self.assertEqual((conflict.unit.unit, conflict.unit.reason), (None, "conflicting_metadata"))
        self.assertEqual({candidate.unit for candidate in conflict.unit.ranked if "dimension" in candidate.support}, {"mm", "m"})
        user = self.read(doc, {"unit": "ft"})
        self.assertEqual((user.unit.unit, user.unit.confidence), ("ft", "confirmed"))
        self.assertEqual(user.unit.ranked[0].unit, "ft")
        self.assertIn("dimension", user.unit.ranked[0].conflicts)

    def test_questionable_supported_and_unsupported_headers(self):
        doc = ezdxf.new("R2010", units=5)
        add_fixture(doc.modelspace())
        self.assertEqual(self.read(doc).unit.reason, "metadata_conflicts_with_geometry")
        doc.header["$INSUNITS"] = 7
        self.assertEqual(self.read(doc).unit.reason, "unsupported_header")
        self.assertEqual(self.read(doc, {"unit": "mm"}).unit.reason, "user_override")

    def test_published_multilingual_downstream_fixture(self):
        doc = ezdxf.new("R2010", units=0)
        handles = add_fixture(doc.modelspace())
        expected = json.loads((SYNTHETIC / "evidence-output.json").read_text(encoding="utf-8"))
        evidence = self.read(doc)
        self.assertEqual(evidence.source.sha256, request_for(self.path, "AC1024")["context"]["artifact"]["sha256"])
        self.assertEqual((evidence.unit.unit, evidence.unit.reason, evidence.region.status),
                         (expected["unit"], expected["unitReason"], expected["region"]))
        rows = by_handle(evidence)
        self.assertEqual({key: [rows[handles[key]].disposition, rows[handles[key]].semantic.role] for key in expected["rows"]},
                         expected["rows"])
        short = expected["shortCopyGroup"]
        duplicates = [rows[handles[key]] for key in short["sourceKeysUnordered"]]
        self.assertEqual(sorted(row.disposition for row in duplicates), short["dispositionsUnordered"])
        primary = next(row for row in duplicates if row.disposition == "accepted")
        duplicate = next(row for row in duplicates if row.disposition == "excluded")
        self.assertEqual(duplicate.duplicate_of, primary.id)
        self.assertEqual({ref["handle"] for ref in primary.source_refs}, {handles[key] for key in short["sourceKeysUnordered"]})
        self.assertEqual([list(p) for p in sorted(primary.paths_mm[0].points_mm)], short["pointsMmUnoriented"])
        request = request_for(self.path, "AC1024", "extract")
        drawing = read_dxf(self.path, request)
        self.assertEqual(inspect_drawing(drawing, request)["inspection"]["suggestedUnits"], [{"unit": "mm", "evidence": ["geometry"]}])
        self.assertEqual(evidence.records, normalize_drawing(drawing).records)
        self.assertEqual(evidence.unit.ranked, normalize_dxf(self.path, request).unit.ranked)
        self.assertEqual([row.id for row in evidence.records], sorted(row.id for row in evidence.records))
        drawing["records"]["entities"].reverse()
        reordered = normalize_drawing(drawing)
        self.assertEqual(reordered.records, evidence.records)
        self.assertEqual(reordered.unit, evidence.unit)

    def test_arbitrary_layers_need_corroboration(self):
        doc = ezdxf.new("R2010", units=4)
        handles = add_fixture(doc.modelspace(), rename={"MURO1": "37", "PUERTAS": "A09"})
        model = doc.modelspace()
        isolated_arc = model.add_arc((7500, 1500), 800, 0, 90, dxfattribs={"layer": "87"})
        isolated_faces = [
            model.add_line((100, y), (4000, y), dxfattribs={"layer": "88"}) for y in (5000, 5200)
        ]
        result = self.read(doc)
        rows = by_handle(result)
        for key, role in (("face-a", "wall"), ("face-b", "wall"), ("swing", "door"), ("leaf", "door")):
            row = rows[handles[key]]
            self.assertEqual((row.semantic.role, row.semantic.reason), (role, "corroborated_geometry"))
            self.assertTrue(any(signal.supporting_ids for signal in row.semantic.signals))
        for entity in (isolated_arc, *isolated_faces):
            self.assertEqual(rows[entity.dxf.handle].disposition, "unresolved")

    def test_misleading_names_and_role_overrides(self):
        doc = ezdxf.new("R2010", units=4)
        handles = add_fixture(doc.modelspace(), rename={"PUERTAS": "WALL", "PILARES": "WALL-BEAM"})
        rows = by_handle(self.read(doc))
        self.assertIsNone(rows[handles["swing"]].semantic.role)
        self.assertIn(rows[handles["swing"]].semantic.reason, ("conflicting_roles", "incompatible_shape"))
        self.assertEqual(rows[handles["column"]].disposition, "unresolved")
        self.assertEqual(rows[handles["plumbing"]].disposition, "unresolved")
        self.assertEqual({signal.role for signal in rows[handles["plumbing"]].semantic.signals}, {"wall", "plumbing"})
        rows = by_handle(self.read(doc, {"layerRoles": {"wall-beam": "column", "X42": "wall"}}))
        self.assertEqual(rows[handles["column"]].semantic.confidence, "confirmed")
        self.assertEqual(rows[handles["unknown"]].semantic.role, "wall")
        rows = by_handle(self.read(doc, {"layerRoles": {"fenêtre": "ignore"}}))
        self.assertEqual(rows[handles["window"]].reason, "user_excluded")

    def test_region_dispositions_and_rejected_geometry(self):
        doc = ezdxf.new("R2010", units=4)
        model = doc.modelspace()
        attributes = {"layer": "WALL"}
        crossing = model.add_line((1, 1), (20, 1), dxfattribs=attributes)
        outside = model.add_line((11, 1), (20, 1), dxfattribs=attributes)
        zero = model.add_line((7, 1), (7, 1), dxfattribs=attributes)
        region = {"min": {"x": 0, "y": 0}, "max": {"x": 10, "y": 10}}
        result = self.read(doc, {"regionWcs": region})
        rows = by_handle(result)
        self.assertEqual(result.region.bounds_wcs, region)
        self.assertEqual(rows[crossing.dxf.handle].reason, "region_boundary")
        self.assertEqual(rows[outside.dxf.handle].reason, "outside_region")
        self.assertEqual(rows[zero.dxf.handle].reason, "DEGENERATE_GEOMETRY")
        self.assertEqual(rows[zero.dxf.handle].disposition, "rejected")
        self.assertEqual(len(rows[crossing.dxf.handle].paths_mm[0].points_mm), 2)
        final = result.stages[-1]
        self.assertEqual(final.input_count, final.output_count + final.excluded_count + final.rejected_count + final.unresolved_count)

    def test_nonuniform_nested_block_provenance_and_metric_inverse(self):
        doc = ezdxf.new("R2010", units=4)
        inner = doc.blocks.new("Inner")
        line = inner.add_line((1, 0), (3, 0))
        arc = inner.add_arc((1, 2), 2, 0, 90)
        outer = doc.blocks.new("Outer")
        child = outer.add_blockref("Inner", (10, 0), dxfattribs={"rotation": 90})
        root = doc.modelspace().add_blockref("Outer", (100, 200), dxfattribs={"xscale": 2, "yscale": 3, "layer": "WALL"})
        result = self.read(doc, {"regionWcs": FULL_REGION})
        row = by_handle(result)[line.dxf.handle]
        self.assertEqual([step["handle"] for step in row.source["ref"]["insertPath"]], [root.dxf.handle, child.dxf.handle])
        self.assertEqual(row.details.owner_handle, inner.block_record_handle)
        first, second = result.insert_chain(row.source["ref"])
        self.assertEqual(Matrix44(first).transform(Vec3()), Vec3(100, 200, 0))
        self.assertTrue(Matrix44(second).transform(Vec3(3, 0)).isclose(Vec3(120, 209, 0)))
        for wcs, vertex, mm in zip(row.source["path"]["pointsWcs"], (Vec3(1, 0), Vec3(3, 0)), row.paths_mm[0].points_mm):
            self.assertTrue(Matrix44(second).transform(vertex).isclose(Vec3(wcs["x"], wcs["y"])))
            self.assertEqual(result.transform.to_wcs(mm), wcs)
        arc_row = by_handle(result)[arc.dxf.handle]
        self.assertEqual(arc_row.details.authored_arc.center_ocs, (1.0, 2.0, 0.0))
        self.assertEqual(arc_row.details.authored_arc.extrusion, (0.0, 0.0, 1.0))
        self.assertEqual(arc_row.details.authored_arc.radius, 2)
        self.assertEqual((arc_row.details.authored_arc.start_angle_deg, arc_row.details.authored_arc.end_angle_deg), (0, 90))
        projected_center = arc_row.details.arc_center_wcs
        self.assertAlmostEqual(projected_center["x"], 116)
        self.assertAlmostEqual(projected_center["y"], 203)
        self.assertNotIn("arcCenterWcs", arc_row.source)
        self.assertIsNone(arc_row.arc_center_mm)
        for point, expected in zip((arc_row.paths_mm[0].points_mm[0], arc_row.paths_mm[0].points_mm[-1]),
                                   ((116, 209), (112, 203))):
            recovered = result.transform.to_wcs(point)
            self.assertAlmostEqual(recovered["x"], expected[0])
            self.assertAlmostEqual(recovered["y"], expected[1])

    def test_duplicate_insert_instances_keep_both_source_paths(self):
        doc = ezdxf.new("R2010", units=4)
        block = doc.blocks.new("Partition")
        leaf = block.add_line((0, 0), (500, 0))
        insertions = [doc.modelspace().add_blockref("Partition", (100, 200)) for _ in range(2)]
        result = self.read(doc)
        original, duplicate = result.records
        self.assertLess(original.id, duplicate.id)
        self.assertEqual((original.disposition, duplicate.disposition), ("accepted", "excluded"))
        self.assertEqual(duplicate.duplicate_of, original.id)
        self.assertEqual({ref["handle"] for ref in original.source_refs}, {leaf.dxf.handle})
        self.assertEqual({ref["insertPath"][0]["handle"] for ref in original.source_refs},
                         {insert.dxf.handle for insert in insertions})
        self.assertTrue(all(result.insert_chain(ref)[0] is not None for ref in original.source_refs))

    def test_search_limit_and_failure_diagnostics(self):
        doc = ezdxf.new("R2010", units=0)
        add_fixture(doc.modelspace())
        with patch("cad_engine.ingest.architecture.GEOMETRY_CANDIDATE_LIMIT", 1):
            result = self.read(doc)
        self.assertTrue(result.unit.search_limited)
        self.assertIsNone(result.unit.unit)
        self.assertIn("EVIDENCE_SEARCH_LIMIT", result.review_reasons)
        self.assertLessEqual(next(row.candidate_count for row in result.stages if row.name == "classification"), 1)
        request = request_for(self.path, "AC1024")
        request["context"]["artifact"]["sha256"] = "0" * 64
        observed = []
        with self.assertRaisesRegex(EngineError, "ARTIFACT_MISMATCH"):
            normalize_dxf(self.path, request, observe=observed.append)
        self.assertEqual([(s.name, s.error_code, s.rejected_count) for s in observed], [("read", "ARTIFACT_MISMATCH", 1)])


@unittest.skipUnless(os.getenv("CAD_REQUIRE_DATASETS") == "1", "private datasets are opt-in")
class LocalNormalizationFixtures(unittest.TestCase):
    def test_local_evidence(self):
        fixtures = (
            ("sample_rectangle_centerline_mm.dxf", "AC1024", "mm", "4379b022a0dd9ce3a61e68d5d832f510b381a0c67ddbbd84e04192a3c47b4484"),
            ("sample_house_mm.dxf", "AC1024", "mm", "593dcd633a85fab38684d77cb5be550410a42c213bbbd615637a433d2c5acf7b"),
            ("704.dxf", "AC1014", "in", "ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759"),
            ("Apartment-413201.dxf", "AC1014", "m", "26a237878b7376ac0d0d9c6693b69a3410f7589ccbc61945dcc3cc8f3a8f1414"),
        )
        for name, revision, unit, digest in fixtures:
            with self.subTest(fixture=name):
                path = FIXTURES / name
                request = request_for(path, revision)
                self.assertEqual(request["context"]["artifact"]["sha256"], digest)
                result = normalize_dxf(path, request)
                self.assertEqual(result.unit.unit, unit)
                partition = Counter(row.disposition for row in result.records)
                stage = result.stages[-1]
                self.assertEqual(len(result.records), stage.input_count)
                self.assertEqual((stage.output_count, stage.excluded_count, stage.unresolved_count, stage.rejected_count),
                                 tuple(partition[key] for key in ("accepted", "excluded", "unresolved", "rejected")))
                if name.startswith("Apartment"):
                    self.assertEqual(result.unit.ranked[0].unit, "m")
                    self.assertEqual(result.unit.reason, "corroborated_geometry")
                    families = {row.family: row for row in result.unit.observations}
                    self.assertEqual(families["door_width"].count, 3)
                    self.assertEqual(families["wall_thickness"].supports, ("m",))
                    self.assertNotIn("dimension", families)
                    self.assertEqual(partition, {"accepted": 330, "excluded": 1031, "unresolved": 525, "rejected": 4})
                    roles = Counter(row.semantic.role for row in result.records if row.disposition == "accepted")
                    self.assertEqual(roles, {"wall": 254, "door": 40, "stair": 34, "window": 2})
                    for row in result.records:
                        if row.disposition == "accepted" and row.semantic.role == "wall":
                            self.assertEqual(row.source["kind"], "path")
                            self.assertFalse(row.source["path"]["closed"])
                            self.assertEqual(len(row.source["path"]["pointsWcs"]), 2)
                    self.assertFalse(any(row.disposition == "accepted" for row in result.records
                                         if row.source["effectiveLayer"].casefold() in {"lvtry", "furniture"}))
                if os.getenv("CAD_REPORT_NORMALIZATION") == "1":
                    summary = {
                        "fixture": name, "decision": result.unit.reason, "unit": result.unit.unit,
                        "candidates": [asdict(candidate) for candidate in result.unit.ranked],
                        "observations": [(row.family, row.supports, row.count, row.strong) for row in result.unit.observations],
                        "counts": Counter(f"{row.disposition}:{row.semantic.role}" for row in result.records),
                        "stages": [asdict(stage) for stage in result.stages],
                    }
                    print(json.dumps(summary))

    def test_apartment_metre_override(self):
        path = FIXTURES / "Apartment-413201.dxf"
        request = request_for(path, "AC1014", "extract")
        request["overrides"] = {"unit": "m"}
        result = normalize_dxf(path, request)
        self.assertEqual((result.unit.unit, result.unit.confidence, result.unit.reason),
                         ("m", "confirmed", "user_override"))
        self.assertEqual(result.transform.mm_per_drawing_unit, 1000)
        self.assertEqual(result.region.status, "unresolved")
        self.assertNotIn("AMBIGUOUS_UNITS", result.review_reasons)
        partition = Counter(row.disposition for row in result.records)
        self.assertEqual(partition, {"accepted": 330, "excluded": 1031, "unresolved": 525, "rejected": 4})
        unresolved = Counter(row.reason for row in result.records if row.disposition == "unresolved")
        self.assertEqual(unresolved, {"no_role_evidence": 525})
        all_points, accepted_points = [], []
        for row in result.records:
            if row.source["space"]["kind"] != "model":
                continue
            for path in row.paths_mm:
                all_points.extend(path.points_mm)
                if row.disposition == "accepted":
                    accepted_points.extend(path.points_mm)
        self.assertEqual(tuple(map(min, zip(*all_points))), (0, 0))
        if os.getenv("CAD_REPORT_NORMALIZATION") == "1":
            print(json.dumps({
                "fixture": "Apartment-413201.dxf", "experiment": "explicit_metre_override",
                "transform": asdict(result.transform), "region": asdict(result.region),
                "modelBoundsMm": (tuple(map(min, zip(*all_points))), tuple(map(max, zip(*all_points)))),
                "acceptedBoundsMm": (tuple(map(min, zip(*accepted_points))), tuple(map(max, zip(*accepted_points)))),
                "partition": partition, "unresolved": unresolved, "review": result.review_reasons,
                "stages": [asdict(stage) for stage in result.stages],
            }))
