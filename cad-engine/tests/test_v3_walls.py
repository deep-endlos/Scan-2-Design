"""CAD V3 wall reconstruction against authored synthetic geometry."""

from dataclasses import replace
from math import cos, radians, sin
from pathlib import Path
from random import Random
import tempfile
import unittest

import ezdxf

from cad_engine.contracts.records import PathRecord
from cad_engine.diagnostics import EngineError
from cad_engine.extraction.classification import RoleDecision
from cad_engine.extraction.model import Budget
from cad_engine.extraction.wall_opening_contract import validate_wall_evidence
from cad_engine.extraction.walls import reconstruct_walls
from cad_engine.ingest.normalization import EvidenceRecord, MetricPath, RegionDecision, normalize_dxf
from fixtures.extraction.wall_opening_mocks import contract_example
from test_ingest_fixtures import request_for


def stroke(handle, *points, layer="arbitrary-7", closed=False, role="wall", reason="user_role",
           disposition="accepted", chain=(), kind="LINE"):
    source: PathRecord = {
        "id": handle, "entityType": kind, "ref": {"handle": handle, "insertPath": list(chain)},
        "space": {"kind": "model"}, "kind": "path", "authoredLayer": layer, "effectiveLayer": layer,
        "path": {"closed": closed, "pointsWcs": [{"x": x, "y": y} for x, y in points]},
    }
    return EvidenceRecord(source, None, disposition, reason, RoleDecision(role, "confirmed", (), reason),
                          (MetricPath(points, closed),))


def center(handle, *points, **kwargs):
    return stroke(handle, *points, layer="arbitrary-centerline", **kwargs)


def unknown(handle, *points, **kwargs):
    return stroke(handle, *points, role=None, reason="no_role_evidence", disposition="unresolved", **kwargs)


def face_pair(handle, start, end, y, width=200):
    return (stroke(handle + "a", (start, y - width / 2), (end, y - width / 2)),
            stroke(handle + "b", (start, y + width / 2), (end, y + width / 2)))


def footprint(handle, start, end, width):
    return stroke(handle, (start, -width / 2), (end, -width / 2), (end, width / 2), (start, width / 2),
                  closed=True, kind="LWPOLYLINE")


class WallReconstructionTests(unittest.TestCase):
    def setUp(self):
        self.template = contract_example().evidence

    def result(self, *records, **kwargs):
        evidence = replace(self.template, records=records, **kwargs)
        return self.checked(evidence)

    def checked(self, evidence):
        result = reconstruct_walls(evidence, Budget())
        validate_wall_evidence(evidence, result, Budget())
        return result

    def test_explicit_closed_centerline_rectangle(self):
        result = self.result(center("1", (0, 0), (3600, 0), (3600, 2700), (0, 2700),
                                    closed=True, kind="LWPOLYLINE"))
        self.assertEqual(result.decision, "ok")
        self.assertEqual((len(result.walls), len(result.junctions), len(result.gaps)), (4, 4, 0))
        self.assertTrue(all(w.thickness.basis == "nominal" and w.host_eligible for w in result.walls))
        self.assertEqual({j.position_mm for j in result.junctions}, {(0, 0), (3600, 0), (3600, 2700), (0, 2700)})

    def test_single_stroke_outline_requires_interpretation_review(self):
        result = self.result(stroke("1", (0, 0), (3600, 0), (3600, 2700), (0, 2700),
                                    closed=True, kind="LWPOLYLINE"))
        self.assertEqual((len(result.walls), len(result.junctions)), (4, 4))
        self.assertEqual({issue.code for issue in result.issues}, {"CENTERLINE_INTERPRETATION_UNCONFIRMED"})
        self.assertEqual(result.decision, "review_required")

    def test_fragmented_parallel_faces_and_excluded_decoration_on_arbitrary_layers(self):
        result = self.result(
            stroke("1", (0, 0), (3900, 0)),
            stroke("2", (0, 200), (1800, 200)),
            stroke("3", (1806, 200), (3900, 200)),
            stroke("4", (0, 85), (3900, 85), role="furniture", disposition="excluded"),
            stroke("5", (0, 150), (3900, 150), role="plumbing", disposition="excluded"),
        )
        self.assertEqual(len(result.walls), 1)
        wall, = result.walls
        self.assertEqual((wall.axis.a, wall.axis.b), ((0, 100), (3900, 100)))
        self.assertEqual((wall.thickness.value_mm, wall.thickness.basis), (200, "paired_faces"))
        self.assertEqual(wall.support.record_ids, ("1", "2", "3"))

    def test_distinct_thickness_steps_and_footprint(self):
        result = self.result(footprint("1", 0, 2400, 130), footprint("2", 2400, 4600, 260))
        self.assertEqual(len(result.walls), 2)
        self.assertEqual(sorted(w.thickness.value_mm for w in result.walls), [130, 260])
        self.assertTrue(all(w.thickness.basis == "footprint" for w in result.walls))
        self.assertEqual(len(result.junctions), 1)

    def test_partial_overlap_preserves_unknown_face_tail(self):
        result = self.result(stroke("1", (0, 0), (4000, 0)), stroke("2", (1000, 200), (2800, 200)))
        self.assertEqual(len(result.walls), 3)
        measured, = [w for w in result.walls if w.host_eligible]
        self.assertEqual((measured.axis.a, measured.axis.b), ((1000, 100), (2800, 100)))
        self.assertEqual({(w.axis.a, w.axis.b) for w in result.walls if not w.host_eligible},
                         {((0, 0), (1000, 0)), ((2800, 0), (4000, 0))})
        self.assertEqual([i.code for i in result.issues], ["MISSING_WALL_FACE"] * 2)

    def test_reversed_duplicates_and_noisy_near_collinear_overlap(self):
        rows = (center("1", (0, 0), (2100, 0)), center("2", (2100, 0), (0, 0)),
                center("3", (1300, 4), (3400, 5)))
        result = self.result(*rows)
        wall, = result.walls
        self.assertLessEqual(abs(wall.axis.b[1]), 10)
        self.assertAlmostEqual(wall.axis.b[0], 3400, delta=0.01)
        self.assertEqual(wall.support.record_ids, ("1", "2", "3"))
        self.assertEqual(result, self.result(*reversed(rows)))

    def test_t_l_and_crossing_junctions(self):
        result = self.result(
            center("1", (0, 0), (6000, 0)),
            center("2", (0, 0), (0, 2100)),
            center("3", (1500, 7), (1500, 2100)),
            center("4", (4100, -1500), (4100, 2100)),
        )
        self.assertEqual(len(result.walls), 7)
        self.assertEqual({joint.position_mm: len(joint.incidents) for joint in result.junctions},
                         {(0, 0): 2, (1500, 0): 3, (4100, 0): 4})

    def test_paired_wall_faces_meet_transverse_centerline_at_measured_wall(self):
        result = self.result(*face_pair("h", 0, 4000, 0), center("t", (2000, 100), (2000, 1800)))
        self.assertEqual(len(result.walls), 3)
        self.assertEqual([(j.position_mm, len(j.incidents)) for j in result.junctions], [((2000, 0), 3)])

    def test_rotated_and_mirrored_fragments_are_fitted_in_local_coordinates(self):
        angle = radians(33)
        rows = []
        for hand, translation in ((1, 0), (-1, 9000)):
            for row in face_pair(str(hand), 0, 2400, 0, 180):
                points = tuple((translation + hand * (x * cos(angle) - y * sin(angle)),
                                x * sin(angle) + y * cos(angle)) for x, y in row.paths_mm[0].points_mm)
                rows.append(replace(row, paths_mm=(MetricPath(points, False),)))
        result = self.result(*rows)
        self.assertEqual(len(result.walls), 2)
        for wall in result.walls:
            self.assertAlmostEqual(wall.axis.length, 2400, places=5)
            self.assertAlmostEqual(wall.thickness.value_mm, 180, places=5)
        self.assertTrue(all(abs(wall.axis.direction[1]) > 0.5 for wall in result.walls))

    def test_gap_terminals_are_observed_and_unexplained_gap_is_retained(self):
        rows = (*face_pair("a", 0, 2000, 0), *face_pair("b", 2900, 4400, 0), *face_pair("c", 6900, 8400, 0))
        result = self.result(*rows)
        self.assertEqual(len(result.walls), 3)
        self.assertEqual(sorted(gap.axis.length for gap in result.gaps), [900, 2500])
        unexplained, = result.issues
        self.assertEqual(unexplained.code, "UNEXPLAINED_WALL_GAP")
        self.assertEqual(unexplained.candidate_ids, (next(gap.id for gap in result.gaps if gap.axis.length == 2500),))

    def test_transverse_wall_inside_gap_blocks_aperture_hypothesis(self):
        result = self.result(center("l", (0, 0), (2000, 0)), center("r", (2900, 0), (4400, 0)),
                             center("stem", (2500, -1200), (2500, 1200)))
        self.assertEqual(len(result.walls), 3)
        self.assertEqual(result.gaps, ())

    def test_transverse_junction_at_gap_endpoint_preserves_aperture_hypothesis(self):
        result = self.result(center("l", (0, 0), (2000, 0)), center("r", (2900, 0), (4400, 0)),
                             center("stem", (2900, 0), (2900, 1200)))
        gap, = result.gaps
        self.assertEqual((gap.axis.a, gap.axis.b), ((2000, 0), (2900, 0)))
        right, = [wall for wall in result.walls if wall.id == gap.ends[1].wall_id]
        self.assertIsNotNone(right.junction_ids[0])

    def test_conflicting_footprints_preserve_competing_thickness_on_one_axis(self):
        result = self.result(footprint("1", 0, 3200, 110), footprint("2", 0, 3200, 210))
        wall, = result.walls
        self.assertFalse(wall.host_eligible)
        self.assertEqual({wall.thickness.value_mm, wall.competing_thicknesses[0].value_mm}, {110, 210})
        self.assertEqual([i.code for i in result.issues], ["CONFLICTING_WALL_THICKNESS"])

    def test_competing_adjacent_face_pairings_keep_both_interpretations(self):
        result = self.result(*(stroke(str(i), (0, y), (2800, y)) for i, y in enumerate((0, 130, 330))))
        self.assertEqual(len(result.walls), 2)
        self.assertTrue(all(not wall.host_eligible for wall in result.walls))
        self.assertEqual({wall.thickness.value_mm for wall in result.walls}, {130, 200})
        self.assertEqual({issue.code for issue in result.issues}, {"COMPETING_FACE_PAIRS"})

    def test_promotes_only_with_independent_face_and_transverse_wall(self):
        face = stroke("face", (0, -100), (2400, -100))
        witness = center("witness", (0, -1400), (0, 800))
        candidate = unknown("possible", (0, 100), (2400, 100))
        result = self.result(face, witness, candidate)
        promoted, = result.promotions
        self.assertEqual(promoted.record_id, "possible")
        self.assertEqual(promoted.support.record_ids, ("face", "possible", "witness"))
        self.assertEqual(self.result(face, candidate).promotions, ())
        rival = unknown("rival", (0, -240), (2400, -240))
        self.assertEqual(self.result(face, witness, candidate, rival).promotions, ())
        self.assertEqual(self.result(face, witness, replace(candidate, disposition="excluded")).promotions, ())
        self.assertEqual(self.result(face, witness, replace(candidate, reason="region_boundary")).promotions, ())

    def test_repeated_nested_motif_cannot_vote_for_promotion(self):
        def instance(handle):
            return ({"handle": handle, "block": "repeat", "column": 0, "row": 0},)
        result = self.result(stroke("1", (0, 0), (2400, 0), chain=instance("R1")),
                             unknown("2", (0, 200), (2400, 200), chain=instance("R2")),
                             center("3", (0, -1500), (0, 1500)))
        self.assertEqual(result.promotions, ())

    def test_unadmitted_straight_wall_hypotheses_keep_review_evidence(self):
        result = self.result(unknown("1", (0, 0), (2500, 0)), unknown("2", (0, 180), (2500, 180)))
        self.assertEqual((result.decision, result.walls, result.promotions), ("review_required", (), ()))
        issue, = result.issues
        self.assertEqual((issue.code, issue.support.record_ids), ("MISSING_WALL_ROLE_EVIDENCE", ("1", "2")))

    def test_nested_insert_duplicates_preserve_all_authored_refs(self):
        example = contract_example().evidence
        rows = tuple(replace(row, disposition="accepted", semantic=RoleDecision("wall", "confirmed", (), "user_role"))
                     if row.source["ref"]["handle"] in ("A1", "A2") and row.duplicate_of is None else row
                     for row in example.records if row.source["ref"]["handle"] in ("A1", "A2"))
        result = self.result(*rows)
        wall, = result.walls
        self.assertEqual(len(wall.support.record_ids), 2)
        refs = [ref for ref in wall.support.source_refs if ref["handle"] == "A1"]
        self.assertEqual({ref["insertPath"][0]["column"] for ref in refs}, {0, 1})
        self.assertTrue(all(len(ref["insertPath"]) == 2 for ref in refs))

    def test_missing_scale_and_unresolved_region(self):
        region = RegionDecision("unresolved", None)
        rows = face_pair("r", 0, 2500, 0)
        result = self.result(*rows, transform=None, unit=replace(self.template.unit, unit=None), region=region)
        self.assertFalse(result.walls)
        self.assertEqual({i.code for i in result.issues}, {"AMBIGUOUS_UNITS", "AMBIGUOUS_REGION"})
        provisional = self.result(*rows, region=region)
        self.assertEqual(len(provisional.walls), 1)
        self.assertEqual(provisional.decision, "review_required")
        self.assertEqual([i.code for i in provisional.issues], ["AMBIGUOUS_REGION"])

    def test_spatial_budget_exhaustion_is_controlled(self):
        rows = tuple(stroke(str(i), (0, i * 60), (3000, i * 60)) for i in range(18))
        with self.assertRaisesRegex(EngineError, "LIMIT_EXCEEDED"):
            reconstruct_walls(replace(self.template, records=rows), Budget(110))

    def test_dense_curves_report_provenance_and_never_become_a_chord(self):
        arc_points = tuple((2000 * cos(radians(i)), 2000 * sin(radians(i))) for i in range(0, 91, 9))
        result = self.result(stroke("arc", *arc_points, kind="ARC"),
                             center("poly", *arc_points, kind="LWPOLYLINE"),
                             stroke("tiny", (0, 0), (0, 3)))
        self.assertEqual(result.walls, ())
        self.assertEqual({(i.code, i.support.record_ids[0]) for i in result.issues},
                         {("UNSUPPORTED_CURVED_WALL", "arc"), ("UNSUPPORTED_CURVED_WALL", "poly"),
                          ("UNSUPPORTED_WALL_GEOMETRY", "tiny")})

    def test_read_nested_nonuniform_curve_and_straight_footprint(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "synthetic.dxf"
            doc = ezdxf.new("R2010", units=4)
            doc.layers.new("WALL")
            inner = doc.blocks.new("inner")
            inner.add_arc((0, 0), 1000, 0, 90, dxfattribs={"layer": "WALL"})
            inner.add_lwpolyline([(0, 0), (1800, 0), (1800, 200), (0, 200)], close=True,
                                 dxfattribs={"layer": "WALL"})
            outer = doc.blocks.new("outer")
            outer.add_blockref("inner", (0, 0), dxfattribs={"xscale": -2, "yscale": 1.5})
            doc.modelspace().add_blockref("outer", (6000, 500), dxfattribs={"rotation": 36})
            doc.saveas(path)
            evidence = normalize_dxf(path, request_for(path, "AC1024"))
        result = self.checked(evidence)
        wall, = result.walls
        self.assertAlmostEqual(wall.axis.length, 3600, places=5)
        self.assertAlmostEqual(wall.thickness.value_mm, 300, places=5)
        self.assertEqual(len(wall.support.source_refs[0]["insertPath"]), 2)
        issue, = [issue for issue in result.issues if issue.code == "UNSUPPORTED_CURVED_WALL"]
        self.assertEqual(len(issue.support.source_refs[0]["insertPath"]), 2)

    def test_full_result_determinism_under_input_permutation(self):
        rows = [*face_pair("a", 0, 2100, 0), *face_pair("b", 3000, 5200, 0),
                center("c", (1000, -1300), (1000, 1400)), footprint("d", 6000, 8000, 260)]
        expected = self.result(*rows)
        shuffle = Random(42)
        for _ in range(5):
            shuffle.shuffle(rows)
            self.assertEqual(expected, self.result(*rows))
