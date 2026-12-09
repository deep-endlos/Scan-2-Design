from math import cos, radians, sin
import os
import unittest
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory

import ezdxf

from cad_engine.diagnostics import EngineError
from cad_engine.extraction.model import Budget
from cad_engine.extraction.openings import AssociateOpenings, detect_openings
from cad_engine.extraction.structure import extract_structural_evidence, opening_beam_overlap
from cad_engine.extraction.wall_opening_contract import (
    MeasuredElevation, OpeningHypotheses, Thickness, UnknownElevation,
    UserConfirmedElevation, WallCandidate, WallEvidence, frame_for, metric_axis,
    opening_hypothesis_id, support_for, validate_elevation, wall_candidate_id,
)
from cad_engine.ingest.normalization import RegionDecision, normalize_dxf
from fixtures.extraction.wall_opening_mocks import EMPTY, contract_example
from test_ingest_fixtures import FIXTURES, request_for


REGION = {"min": {"x": -6000, "y": -6000}, "max": {"x": 15000, "y": 15000}}


def layer(name):
    return {"layer": name}


def add_swing(model, hinge=(0, 0), radius=900, layer_name="DOOR", reverse=False):
    x, y = hinge
    arc = model.add_arc(hinge, radius, 90 if reverse else 0, 180 if reverse else 90,
                        dxfattribs=layer(layer_name))
    leaf = model.add_line(hinge, (x, y + radius), dxfattribs=layer(layer_name))
    return arc.dxf.handle, leaf.dxf.handle


def box_points(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def handles(candidate):
    return {ref["handle"] for ref in candidate.support.source_refs}


def source_axis(evidence, axis):
    return tuple(tuple(evidence.transform.to_wcs(point).values()) for point in (axis.a, axis.b))


def wall_on(evidence, a, b, *rows):
    axis = metric_axis(evidence.transform.to_mm(dict(zip(("x", "y"), a))),
                       evidence.transform.to_mm(dict(zip(("x", "y"), b))))
    support = support_for(*rows)
    return WallCandidate(wall_candidate_id(frame_for(evidence), axis), axis, Thickness(150, "footprint", support),
                         support, (None, None), "supported")


class PlanEvidenceTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "apertures.dxf"
        self.doc = ezdxf.new("R2010", units=4)
        self.model = self.doc.modelspace()

    def normalize(self, *, selected=True):
        self.doc.saveas(self.path)
        request = request_for(self.path, "AC1024", "extract")
        if selected:
            request["overrides"]["regionWcs"] = REGION
        return normalize_dxf(self.path, request)

    def test_single_swing_has_independent_axes_and_authored_provenance(self):
        arc, leaf = add_swing(self.model)
        evidence = self.normalize()
        result = detect_openings(evidence, Budget())
        self.assertEqual(result.decision, "ok")
        door, = result.candidates
        self.assertEqual((door.kind, handles(door)), ("door", {arc, leaf}))
        self.assertEqual({source_axis(evidence, axis) for axis in door.axes},
                         {((0, 0), (900, 0)), ((0, 0), (0, 900))})

    def test_double_leaf_coalesces_when_radials_meet(self):
        first = add_swing(self.model, (0, 0), 750)
        second = add_swing(self.model, (1500, 0), 750, reverse=True)
        evidence = self.normalize()
        door, = detect_openings(evidence, Budget()).candidates
        aperture, = door.axes
        self.assertEqual((aperture.length, handles(door)), (1500, set(first + second)))

    def test_segmented_swing_needs_independently_authored_leaf(self):
        def curve(x):
            points = [(x + 800 * cos(radians(angle)), 800 * sin(radians(angle))) for angle in range(0, 91, 5)]
            return self.model.add_lwpolyline(points, dxfattribs=layer("DOOR"))

        swing = curve(0)
        isolated = curve(3000)
        leaf = self.model.add_line((0, 0), (800, 0), dxfattribs=layer("DOOR"))
        result = detect_openings(self.normalize(), Budget())
        door, = result.candidates
        self.assertEqual((len(door.axes), handles(door)), (2, {swing.dxf.handle, leaf.dxf.handle}))
        self.assertIn(isolated.dxf.handle, {ref["handle"] for issue in result.issues for ref in issue.support.source_refs})

    def test_sliding_rails_and_two_jamb_threshold(self):
        one = self.model.add_line((0, 0), (900, 0), dxfattribs=layer("SLIDING DOOR"))
        two = self.model.add_line((650, 40), (1600, 40), dxfattribs=layer("SLIDING DOOR"))
        threshold = self.model.add_line((3000, 0), (3800, 0), dxfattribs=layer("DOOR"))
        jambs = [self.model.add_line((x, -50), (x, 50), dxfattribs=layer("DOOR")) for x in (3000, 3800)]
        evidence = self.normalize()
        doors = detect_openings(evidence, Budget()).candidates
        self.assertEqual({door.axes[0].length for door in doors}, {800, 1600})
        self.assertEqual({frozenset(handles(door)) for door in doors}, {
            frozenset(x.dxf.handle for x in (one, two)), frozenset(x.dxf.handle for x in (threshold, *jambs)),
        })

    def test_windows_from_block_outline_and_glazing_have_distinct_ownership(self):
        block = self.doc.blocks.new("Window sash")
        outline = block.add_lwpolyline(box_points(0, -30, 1200, 30), close=True)
        insert = self.model.add_blockref(block.name, (0, 2000), dxfattribs={"rotation": 30})
        glazing = [self.model.add_line((0, y), (1000, y), dxfattribs=layer("GLAZING")) for y in (0, 70)]
        for y in (0, 70):
            self.model.add_line((3000, y), (4000, y), dxfattribs=layer("X7"))
        evidence = self.normalize()
        windows = detect_openings(evidence, Budget()).candidates
        self.assertEqual({window.kind for window in windows}, {"window"})
        self.assertEqual(len(windows), 2)
        block_window = next(w for w in windows if outline.dxf.handle in handles(w))
        self.assertEqual(block_window.support.source_refs[0]["insertPath"][0]["handle"], insert.dxf.handle)
        self.assertAlmostEqual(block_window.axes[0].length, 1200, places=4)
        self.assertIn({g.dxf.handle for g in glazing}, [handles(w) for w in windows])

    def test_anonymous_door_requires_architectural_context_and_can_be_promoted(self):
        arc, leaf = add_swing(self.model, layer_name="X7")
        control = add_swing(self.model, (0, 3000), layer_name="X8")
        wall = self.model.add_line((-500, 0), (1800, 0), dxfattribs=layer("PARTITION"))
        evidence = self.normalize()
        budget = Budget()
        openings = detect_openings(evidence, budget)
        candidate, = openings.candidates
        self.assertTrue({arc, leaf, wall.dxf.handle} <= handles(candidate))
        self.assertTrue(set(control).isdisjoint(handles(candidate)))
        self.assertIn("MISSING_SWING_CORROBORATION", {issue.code for issue in openings.issues})
        witness = next(r for r in evidence.records if r.source["ref"]["handle"] == wall.dxf.handle)
        host = wall_on(evidence, (-500, 0), (1800, 0), witness)
        walls = WallEvidence(frame_for(evidence), "ok", (host,))
        answer = AssociateOpenings(evidence)(walls, openings, budget)
        self.assertEqual(answer.attachments[0].state, "attached")
        promotable = {row.id for row in evidence.records if row.source["ref"]["handle"] in (arc, leaf)
                      and row.disposition == "unresolved"}
        self.assertEqual({row.record_id for row in answer.promotions}, promotable)

    def test_anonymous_window_requires_wall_rails_and_two_caps(self):
        for y in (-60, 0, 60):
            self.model.add_line((0, y), (900, y), dxfattribs=layer("X7"))
        for x in (0, 900):
            self.model.add_line((x, -90), (x, 90), dxfattribs=layer("X7"))
        wall = self.model.add_line((-1000, 115), (2000, 115), dxfattribs=layer("WALL"))
        for y in (2000, 2060, 2120):
            self.model.add_line((0, y), (900, y), dxfattribs=layer("X8"))
        evidence = self.normalize()
        candidate, = detect_openings(evidence, Budget()).candidates
        self.assertEqual((candidate.kind, len(handles(candidate))), ("window", 6))
        self.assertIn(wall.dxf.handle, handles(candidate))
        self.assertEqual(source_axis(evidence, candidate.axes[0]), ((0, 0), (900, 0)))

    def test_furniture_plumbing_decorative_and_unsupported_openings(self):
        for i, name in enumerate(("FURNITURE", "PLUMBING", "SYMBOLS", "DOOR FURNITURE"), start=1):
            add_swing(self.model, (2000 * i, 0), layer_name=name)
            self.model.add_line((2000 * i - 500, 0), (2000 * i + 1400, 0), dxfattribs=layer("WALL"))
        self.model.add_arc((0, 3000), 900, 0, 90, dxfattribs=layer("DOOR"))
        self.model.add_arc((0, 5000), 900, 0, 180, dxfattribs=layer("DOOR"))
        self.model.add_circle((3000, 5000), 650, dxfattribs=layer("WINDOW"))
        result = detect_openings(self.normalize(), Budget())
        self.assertEqual(result.candidates, ())
        self.assertEqual({issue.code for issue in result.issues}, {
            "MISSING_SWING_CORROBORATION", "UNSUPPORTED_SWING_GEOMETRY", "UNSUPPORTED_OPENING_GEOMETRY",
            "CONFLICTING_ROLES",
        })
        self.assertTrue(all(issue.support.source_refs for issue in result.issues))

    def test_rotated_mirrored_and_nonuniform_nested_insert(self):
        inner = self.doc.blocks.new("Swing leaf")
        arc, leaf = add_swing(inner, layer_name="0")
        outer = self.doc.blocks.new("Door assembly")
        nested = outer.add_blockref(inner.name, (0, 0), dxfattribs={"xscale": 1.25, "yscale": 0.8})
        placements = [
            self.model.add_blockref(outer.name, (0, 0), dxfattribs={"rotation": 37}),
            self.model.add_blockref(outer.name, (3000, 3000), dxfattribs={"rotation": 67, "xscale": -1}),
        ]
        evidence = self.normalize()
        result = detect_openings(evidence, Budget())
        self.assertEqual(len(result.candidates), 2)
        for door in result.candidates:
            self.assertEqual(handles(door), {arc, leaf})
            self.assertEqual(sorted(round(axis.length, 4) for axis in door.axes), [720, 1125])
            self.assertTrue(all(len(ref["insertPath"]) == 2 and ref["insertPath"][1]["handle"] == nested.dxf.handle
                                for ref in door.support.source_refs))
        self.assertEqual({door.support.source_refs[0]["insertPath"][0]["handle"] for door in result.candidates},
                         {p.dxf.handle for p in placements})
        self.assertTrue(all(r.arc_center_mm is None for r in evidence.records if r.source["entityType"] == "ARC"))

    def test_fully_distorted_opening_stays_unsupported(self):
        block = self.doc.blocks.new("Door")
        arc, _ = add_swing(block, layer_name="0")
        self.model.add_blockref(block.name, (0, 0), dxfattribs={"yscale": 0.15})
        result = detect_openings(self.normalize(), Budget())
        self.assertEqual(result.candidates, ())
        self.assertIn(arc, {ref["handle"] for issue in result.issues if issue.state == "unsupported"
                            for ref in issue.support.source_refs})

    def test_angled_host_preserves_selected_axis_station(self):
        start = (0, 0)
        axis_end = (3000, 4000)
        witness = self.model.add_line(start, axis_end, dxfattribs=layer("WALL"))
        self.model.add_line((600, 800), (1140, 1520), dxfattribs=layer("WINDOW"))
        self.model.add_line((568, 824), (1108, 1544), dxfattribs=layer("WINDOW"))
        evidence = self.normalize()
        support = next(r for r in evidence.records if r.source["ref"]["handle"] == witness.dxf.handle)
        host = wall_on(evidence, start, axis_end, support)
        budget = Budget()
        openings = detect_openings(evidence, budget)
        result = AssociateOpenings(evidence)(WallEvidence(frame_for(evidence), "ok", (host,)), openings, budget)
        attachment, = result.attachments
        self.assertEqual(attachment.state, "attached")
        self.assertEqual(attachment.wall_id, host.id)
        self.assertAlmostEqual(attachment.interval_mm[0], 1000)
        self.assertAlmostEqual(attachment.interval_mm[1], 1900)

    def test_duplicate_structure_footprints_and_independent_overlapping_roles(self):
        block = self.doc.blocks.new("Column footprint")
        poly = block.add_lwpolyline([(0, 0), (300, 0), (350, 170), (260, 300), (0, 300)], close=True)
        outer = self.doc.blocks.new("Assembly")
        outer.add_blockref(block.name, (0, 0))
        for site in ((0, 0), (0, 0), (1000, 0)):
            self.model.add_blockref(outer.name, site)
        self.model.add_lwpolyline(box_points(-600, 35, 2250, 250), close=True, dxfattribs=layer("BEAM"))
        self.model.add_lwpolyline(box_points(-600, 35, 2250, 250), close=True, dxfattribs=layer("WALL"))
        self.model.add_lwpolyline(box_points(3000, 0, 3400, 400), close=True, dxfattribs=layer("FURNITURE"))
        result = extract_structural_evidence(self.normalize(), Budget())
        self.assertEqual(sorted(candidate.kind for candidate in result.candidates), ["beam", "column", "column"])
        columns = [candidate for candidate in result.candidates if candidate.kind == "column"]
        self.assertTrue(all(len(candidate.outline_mm) == 5 for candidate in columns))
        self.assertEqual(sorted(len(candidate.support.source_refs) for candidate in columns), [1, 2])
        self.assertTrue(all(handles(candidate) == {poly.dxf.handle} for candidate in columns))

    def test_structural_outline_from_open_block_edges(self):
        block = self.doc.blocks.new("Beam assembly footprint")
        points = box_points(0, 0, 4000, 300)
        edges = [block.add_line(a, b) for a, b in zip(points, points[1:] + points[:1])]
        self.model.add_blockref(block.name, (500, 500), dxfattribs={"rotation": 90, "layer": "BEAM"})
        evidence = self.normalize()
        beam, = extract_structural_evidence(evidence, Budget()).candidates
        self.assertEqual(beam.kind, "beam")
        self.assertEqual(handles(beam), {edge.dxf.handle for edge in edges})

    def test_structural_column_outline_from_separate_named_lines(self):
        points = box_points(0, 0, 300, 350)
        edges = [self.model.add_line(a, b, dxfattribs=layer("COLUMN")) for a, b in zip(points, points[1:] + points[:1])]
        column, = extract_structural_evidence(self.normalize(), Budget()).candidates
        self.assertEqual(column.kind, "column")
        self.assertEqual(handles(column), {edge.dxf.handle for edge in edges})

    def test_door_under_beam_keeps_xy_and_clearance_independent(self):
        add_swing(self.model)
        self.model.add_lwpolyline(box_points(-100, -150, 1200, 150), close=True, dxfattribs=layer("BEAM"))
        evidence = self.normalize()
        budget = Budget()
        door, = detect_openings(evidence, budget).candidates
        axis = next(axis for axis in door.axes if abs(axis.direction[0]) > 0.99)
        beam, = extract_structural_evidence(evidence, budget).candidates
        unknown_opening = UnknownElevation("source_is_planar", door.support.source_refs)
        overlap = opening_beam_overlap(axis, unknown_opening, beam, budget)
        self.assertEqual((overlap.beam_id, overlap.clearance_mm), (beam.id, None))
        measured = MeasuredElevation("level-0", 0, 2100, door.support.source_refs)
        confirmed = UserConfirmedElevation("level-0", 2250, 2700, "review-1", beam.support.source_refs)
        validate_elevation(measured, budget)
        validate_elevation(confirmed, budget)
        reviewed_beam = replace(beam, elevation=confirmed)
        self.assertEqual(opening_beam_overlap(axis, measured, reviewed_beam, budget).clearance_mm, 150)
        self.assertIsNone(opening_beam_overlap(axis, replace(measured, datum="level-1"), reviewed_beam, budget).clearance_mm)
        self.assertEqual(opening_beam_overlap(axis, replace(measured, top_mm=2300), reviewed_beam, budget).clearance_mm, -50)
        self.assertEqual(beam.elevation.status, "unknown")

    def test_missing_scale_and_unresolved_region(self):
        add_swing(self.model)
        self.doc.units = 0
        evidence = self.normalize(selected=False)
        budget = Budget()
        openings = detect_openings(evidence, budget)
        structure = extract_structural_evidence(evidence, budget)
        walls = WallEvidence(frame_for(evidence), "review_required", issues=openings.issues)
        result = AssociateOpenings(evidence)(walls, openings, budget)
        for stage in (openings, structure, result):
            self.assertEqual(stage.decision, "review_required")
            self.assertEqual({issue.code for issue in stage.issues}, {"AMBIGUOUS_REGION", "AMBIGUOUS_UNITS"})
        self.assertEqual((openings.candidates, structure.candidates, result.attachments), ((), (), ()))
        self.doc.units = 4
        evidence = self.normalize(selected=False)
        openings = detect_openings(evidence, budget)
        walls = WallEvidence(openings.frame, "review_required",
                             issues=tuple(issue for issue in openings.issues if issue.code == "AMBIGUOUS_REGION"))
        result = AssociateOpenings(evidence)(walls, openings, budget)
        self.assertEqual(len(openings.candidates), 1)
        self.assertEqual(result.attachments[0].reason, "AMBIGUOUS_REGION")

    def test_detection_structure_and_validators_share_request_budget(self):
        add_swing(self.model)
        self.model.add_lwpolyline(box_points(0, 0, 300, 300), close=True, dxfattribs=layer("COLUMN"))
        evidence = self.normalize()
        budget = Budget()
        openings = detect_openings(evidence, budget)
        structures = extract_structural_evidence(evidence, budget)
        shared_cost = Budget().remaining - budget.remaining
        limited = Budget(shared_cost - 1)
        detect_openings(evidence, limited)
        with self.assertRaisesRegex(EngineError, "LIMIT_EXCEEDED"):
            extract_structural_evidence(evidence, limited)
        permuted = replace(evidence, records=evidence.records[::-1])
        self.assertEqual(detect_openings(permuted, Budget()), openings)
        self.assertEqual(extract_structural_evidence(permuted, Budget()), structures)

    @unittest.skipUnless(os.getenv("CAD_REQUIRE_DATASETS") == "1", "local house fixture is opt-in")
    def test_audited_house_middle_west_source_door_and_beam_survive(self):
        path = FIXTURES / "sample_house_mm.dxf"
        request = request_for(path, "AC1024", "extract")
        evidence = normalize_dxf(path, request)
        budget = Budget()
        openings = detect_openings(evidence, budget)
        structure = extract_structural_evidence(evidence, budget)
        door, = [candidate for candidate in openings.candidates if {"5D", "5E"} <= handles(candidate)]
        aperture, = [axis for axis in door.axes if source_axis(evidence, axis) == ((1000, 4000), (1900, 4000))]
        beam, = [candidate for candidate in structure.candidates if candidate.kind == "beam"]
        overlap = opening_beam_overlap(aperture, UnknownElevation("source_is_planar", door.support.source_refs),
                                       beam, budget)
        self.assertIsNotNone(overlap)
        self.assertIsNone(overlap.clearance_mm)


class AssociationTests(unittest.TestCase):
    def setUp(self):
        self.mock = contract_example()
        self.associate = AssociateOpenings(self.mock.evidence)

    def candidate(self, axes, kind="door", support=None):
        support = support or self.mock.door.support
        frame = self.mock.openings.frame
        return replace(self.mock.door, id=opening_hypothesis_id(frame, kind, axes, support),
                       axes=axes, kind=kind, support=support)

    def run_association(self, *candidates, walls=None):
        openings = OpeningHypotheses(self.mock.openings.frame, "ok", candidates)
        return self.associate(walls or self.mock.walls, openings, Budget())

    def test_frozen_mock_continuous_and_gap_door_with_permuted_inputs(self):
        mock = self.mock
        result = self.associate(mock.walls, mock.openings, Budget())
        self.assertEqual(result.attachments, mock.associations.attachments)
        self.assertEqual(result.gap_hypotheses, ())
        changed = replace(mock.walls, walls=mock.walls.walls[::-1])
        openings = replace(mock.openings, candidates=tuple(
            replace(candidate, axes=candidate.axes[::-1]) for candidate in mock.openings.candidates[::-1]
        ))
        evidence = replace(mock.evidence, records=mock.evidence.records[::-1])
        self.assertEqual(AssociateOpenings(evidence)(changed, openings, Budget()), result)

    def test_gap_supported_window_and_gap_only_remains_generic(self):
        candidate = self.candidate((self.mock.gap.axis,), "window", self.mock.window.support)
        result = self.run_association(candidate)
        self.assertEqual(result.attachments[0].state, "gap_supported")
        gap_only = self.run_association()
        gap, = gap_only.gap_hypotheses
        attachment, = gap_only.attachments
        self.assertEqual((gap.kind, gap.gap_id, attachment.hypothesis_id, attachment.state, attachment.reason),
                         ("opening", self.mock.gap.id, gap.id, "unresolved", "UNEXPLAINED_GAP"))

    def test_gap_with_distinct_claimants_stays_under_review(self):
        window = self.candidate((self.mock.gap.axis,), "window", self.mock.window.support)
        result = self.run_association(self.mock.door, window)
        self.assertEqual({attachment.reason for attachment in result.attachments},
                         {"COMPETING_GAP_APERTURES", "UNEXPLAINED_GAP"})
        self.assertTrue(all(attachment.state == "unresolved" for attachment in result.attachments))

    def test_gap_collision_preserves_exact_gap_reference(self):
        gap = self.mock.gap
        right = replace(self.mock.right, axis=metric_axis((3900.0000001, 0), self.mock.right.axis.b))
        walls = tuple(right if wall.id == right.id else wall for wall in self.mock.walls.walls)
        revised_gap = replace(gap, axis=metric_axis(gap.axis.a, right.axis.a))
        known = replace(self.mock.walls, walls=walls, gaps=(revised_gap,))
        window = self.candidate((gap.axis,), "window", self.mock.window.support)
        result = self.run_association(self.mock.door, window, walls=known)
        self.assertEqual(result.gap_hypotheses, ())
        issue, = [issue for issue in result.issues if issue.code == "GAP_AXIS_IDENTITY_COLLISION"]
        self.assertEqual(issue.candidate_ids, (gap.id,))

    def test_competing_hosts_retain_ids_and_source_refs(self):
        left = self.mock.left
        axis = metric_axis((0, 30), (3000, 30))
        peer = replace(left, id=wall_candidate_id(self.mock.walls.frame, axis), axis=axis,
                       junction_ids=(None, None), support=self.mock.right.support, thickness=self.mock.right.thickness)
        walls = replace(self.mock.walls, walls=(*self.mock.walls.walls, peer))
        answer = self.run_association(self.mock.window, walls=walls)
        attachment = next(row for row in answer.attachments if row.hypothesis_id == self.mock.window.id)
        self.assertEqual((attachment.state, attachment.reason), ("unresolved", "COMPETING_HOSTS"))
        self.assertEqual(set(attachment.competing_host_ids), {left.id, peer.id})
        self.assertTrue(set(peer.support.record_ids) <= set(attachment.support.record_ids))

    def test_alternative_axes_on_same_host_remain_ambiguous(self):
        first, = self.mock.window.axes
        second = metric_axis((1100, 0), (1780, 0))
        candidate = self.candidate((first, second), "window")
        result = self.run_association(candidate)
        self.assertIn("COMPETING_APERTURE_AXES", {attachment.reason for attachment in result.attachments})

    def test_invalid_interval_unsupported_width_and_incomplete_wall(self):
        examples = [
            (((2500, 0), (3300, 0)), "INVALID_HOST_INTERVAL"),
            (((4550, 600), (5050, 600)), "NO_ELIGIBLE_HOST"),
            (((500, 0), (600, 0)), "UNSUPPORTED_APERTURE_WIDTH"),
        ]
        for points, expected in examples:
            with self.subTest(expected=expected):
                candidate = self.candidate((metric_axis(*points),))
                result = self.run_association(candidate)
                attachment = next(row for row in result.attachments if row.hypothesis_id == candidate.id)
                self.assertEqual(attachment.reason, expected)
                self.assertIsNone(attachment.interval_mm)

    def test_endpoint_snap_at_junction_and_nominal_host_are_provisional(self):
        left = replace(self.mock.left, thickness=Thickness(150, "nominal", EMPTY))
        walls = replace(self.mock.walls, walls=tuple(left if wall.id == left.id else wall
                                                   for wall in self.mock.walls.walls))
        candidate = self.candidate((metric_axis((-8, 0), (900, 0)),))
        result = self.run_association(candidate, walls=walls)
        fitted = next(row for row in result.attachments if row.hypothesis_id == candidate.id)
        self.assertEqual((fitted.state, fitted.interval_mm, fitted.reason),
                         ("attached", (0, 900), "NOMINAL_HOST_THICKNESS"))
        self.assertEqual(result.promotions, ())

    def test_input_validation_and_budget_fail_closed(self):
        bad = replace(self.mock.walls, issues=())
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            self.associate(bad, self.mock.openings, Budget())
        with self.assertRaisesRegex(EngineError, "LIMIT_EXCEEDED"):
            self.associate(self.mock.walls, self.mock.openings, Budget(1))
