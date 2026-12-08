from dataclasses import replace
from unittest import TestCase

from cad_engine.diagnostics import EngineError
from cad_engine.extraction.model import Axis, Budget
from cad_engine.extraction.wall_opening_contract import (
    GeometryIssue, MeasuredElevation, OpeningAssociations, OpeningAttachment, OpeningHypotheses,
    OpeningHypothesis, Promotion, Support, Thickness, UnknownElevation, UserConfirmedElevation, WallEnd, WallEvidence,
    clearance_mm, frame_for, gap_hypothesis_id, junction_id, merge_support, metric_axis, opening_hypothesis_id,
    region_identity, support_for, validate_association_inputs, validate_axis, validate_elevation,
    validate_opening_associations, validate_opening_hypotheses, validate_wall_evidence, wall_candidate_id, wall_gap_id,
)
from cad_engine.ingest.normalization import RegionDecision
from fixtures.extraction.wall_opening_mocks import EMPTY, contract_example


class WallOpeningContractTests(TestCase):
    def setUp(self):
        self.example = contract_example()

    def check_associations(self, *, evidence=None, walls=None, openings=None, result=None, budget=None):
        example = self.example
        validate_opening_associations(
            evidence or example.evidence, walls or example.walls, openings or example.openings,
            result or example.associations, budget or Budget(),
        )

    def test_continuous_wall_and_attached_window(self):
        example = self.example
        validate_association_inputs(example.evidence, example.walls, example.openings, Budget())
        self.check_associations()
        self.assertTrue(example.left.host_eligible)
        self.assertEqual(example.attached.selected_axis, example.window.axes[0])
        self.assertEqual(example.attached.interval_mm, (1000, 1700))

    def test_fragmented_walls_and_selected_door_axis(self):
        example = self.example
        self.check_associations()
        self.assertEqual(example.gap_supported.selected_axis, example.gap.axis)
        self.assertEqual(example.gap_supported.gap_id, example.gap.id)
        self.assertIsNone(example.gap_supported.wall_id)
        self.assertEqual(len(example.door.axes), 2)
        self.assertNotIn(example.gap.axis, tuple(wall.axis for wall in example.walls.walls))
        for axis in (metric_axis((3000, 0), (3000, 800)), next(axis for axis in example.door.axes if axis != example.gap.axis)):
            altered = replace(example.gap_supported, selected_axis=axis)
            with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
                self.check_associations(result=replace(example.associations, attachments=(example.attached, altered)))

    def test_attached_station_interval_and_candidate_references(self):
        example = self.example
        for bad in (
            replace(example.attached, interval_mm=(-1, 1500)),
            replace(example.attached, interval_mm=(0, 100)),
            replace(example.attached, interval_mm=(3000, 4000)),
            replace(example.attached, hypothesis_id="absent"),
        ):
            with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
                self.check_associations(result=replace(example.associations, attachments=(bad, example.gap_supported)))
        for bad_rows in ((example.attached,), (example.attached, example.attached)):
            with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
                self.check_associations(result=replace(example.associations, attachments=bad_rows))

    def test_unexplained_gap_retains_a_resolvable_generic_hypothesis(self):
        example = self.example
        frame = example.walls.frame
        hypothesis = OpeningHypothesis(gap_hypothesis_id(frame, example.gap.id), "opening", (example.gap.axis,),
                                       example.gap.support, gap_id=example.gap.id)
        pending = OpeningAttachment(hypothesis.id, "unresolved", hypothesis.support, reason="UNEXPLAINED_GAP")
        openings = OpeningHypotheses(frame, "ok")
        result = OpeningAssociations(frame, "review_required", (pending,), gap_hypotheses=(hypothesis,))
        self.check_associations(openings=openings, result=result)
        self.assertEqual(result.attachments[0].hypothesis_id, result.gap_hypotheses[0].id)
        for invalid in (
            replace(result, gap_hypotheses=()),
            replace(result, gap_hypotheses=(replace(hypothesis, kind="door"),)),
            replace(result, attachments=(replace(pending, state="gap_supported", gap_id=example.gap.id,
                                                  selected_axis=example.gap.axis),)),
        ):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
                self.check_associations(openings=openings, result=invalid)

    def test_incomplete_wall_cannot_host(self):
        example = self.example
        self.assertFalse(example.incomplete.host_eligible)
        attachment = replace(example.attached, wall_id=example.incomplete.id, interval_mm=(10, 500),
                             support=merge_support(example.window.support, example.incomplete.support))
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            self.check_associations(result=replace(example.associations, attachments=(attachment, example.gap_supported)))
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            validate_wall_evidence(example.evidence, replace(example.walls, issues=()), Budget())

    def test_nominal_thickness_permits_provisional_plan_hosting(self):
        example = self.example
        nominal = replace(example.left, thickness=Thickness(150, "nominal", EMPTY))
        walls = replace(example.walls, walls=tuple(nominal if row.id == nominal.id else row for row in example.walls.walls))
        self.check_associations(walls=walls)
        self.assertTrue(nominal.host_eligible)
        self.assertEqual(nominal.thickness.basis, "nominal")

    def test_competing_thicknesses_require_review_and_prevent_hosting(self):
        example = self.example
        disputed = replace(example.left, competing_thicknesses=(Thickness(220, "paired_faces", example.left.support),))
        walls = replace(
            example.walls, walls=tuple(disputed if row.id == disputed.id else row for row in example.walls.walls),
            issues=(*example.walls.issues, GeometryIssue("unresolved", "COMPETING_THICKNESS", disputed.support, (disputed.id,))),
        )
        validate_wall_evidence(example.evidence, walls, Budget())
        self.assertFalse(disputed.host_eligible)
        self.assertEqual(tuple(item.value_mm for item in (disputed.thickness, *disputed.competing_thicknesses)), (200, 220))
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            self.check_associations(walls=walls)

    def test_multiple_plausible_hosts_remain_unresolved_in_either_order(self):
        example = self.example
        other = metric_axis((0, 80), (3000, 80))
        rival = replace(example.left, id=wall_candidate_id(example.walls.frame, other), axis=other, junction_ids=(None, None))
        walls = replace(example.walls, walls=(*example.walls.walls, rival))
        hosts = example.left.id, rival.id
        for ordering in (hosts, hosts[::-1]):
            pending = OpeningAttachment(example.window.id, "unresolved", example.attached.support,
                                        reason="AMBIGUOUS_HOST", competing_host_ids=ordering)
            self.check_associations(walls=walls, result=replace(example.associations, attachments=(pending, example.gap_supported)))
        selected = replace(example.attached, competing_host_ids=hosts)
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            self.check_associations(walls=walls, result=replace(example.associations, attachments=(selected, example.gap_supported)))

    def test_unsupported_rows_keep_provenance_and_reason(self):
        example = self.example
        unsupported = OpeningAttachment(example.window.id, "unsupported", example.window.support, reason="UNSUPPORTED_CURVE")
        self.check_associations(result=replace(example.associations, attachments=(unsupported, example.gap_supported)))
        for invalid in (replace(unsupported, reason=None), replace(unsupported, support=EMPTY)):
            with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
                self.check_associations(result=replace(example.associations, attachments=(invalid, example.gap_supported)))
        orphan = GeometryIssue("unsupported", "UNSUPPORTED_CURVE", example.window.support, ("absent",))
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            self.check_associations(result=replace(example.associations, issues=(orphan,)))

    def test_missing_scale_retains_artifact_and_review_only(self):
        evidence = self.example.evidence
        evidence = replace(evidence, transform=None, unit=replace(evidence.unit, unit=None))
        frame = frame_for(evidence)
        review = (GeometryIssue("unresolved", "AMBIGUOUS_UNITS", EMPTY),)
        walls = WallEvidence(frame, "review_required", issues=review)
        openings = OpeningHypotheses(frame, "review_required", issues=review)
        result = OpeningAssociations(frame, "review_required", issues=review)
        validate_association_inputs(evidence, walls, openings, Budget())
        self.check_associations(evidence=evidence, walls=walls, openings=openings, result=result)
        self.assertEqual(frame.source, self.example.evidence.source)
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            self.check_associations(evidence=evidence, walls=walls, openings=openings,
                                    result=replace(result, attachments=(self.example.attached,)))

    def test_unresolved_region_retains_metric_hypothesis_and_blocks_attachment(self):
        example = self.example
        evidence = replace(example.evidence, region=RegionDecision("unresolved", None))
        frame = frame_for(evidence)
        review = (GeometryIssue("unresolved", "AMBIGUOUS_REGION", EMPTY),)
        wall = replace(example.left, id=wall_candidate_id(frame, example.left.axis), junction_ids=(None, None))
        window = replace(example.window, id=opening_hypothesis_id(frame, "window", example.window.axes, example.window.support))
        walls = WallEvidence(frame, "review_required", (wall,), issues=review)
        openings = OpeningHypotheses(frame, "review_required", (window,), review)
        unresolved = OpeningAttachment(window.id, "unresolved", window.support, reason="AMBIGUOUS_REGION")
        result = OpeningAssociations(frame, "review_required", (unresolved,), review)
        self.check_associations(evidence=evidence, walls=walls, openings=openings, result=result)
        attached = replace(example.attached, hypothesis_id=window.id, wall_id=wall.id)
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            self.check_associations(evidence=evidence, walls=walls, openings=openings, result=replace(result, attachments=(attached,)))

    def test_incompatible_frames_fail_before_association(self):
        example = self.example
        frame = example.openings.frame
        other_source = replace(frame, source=replace(frame.source, sha256="2" * 64))
        with self.assertRaisesRegex(EngineError, "ARTIFACT_MISMATCH"):
            validate_association_inputs(example.evidence, example.walls, replace(example.openings, frame=other_source), Budget())
        for different in (
            replace(frame, transform=replace(frame.transform, unit="cm", mm_per_drawing_unit=10)),
            replace(frame, transform=replace(frame.transform, mm_per_drawing_unit=2)),
            replace(frame, transform=replace(frame.transform, origin_wcs=(1, 0))),
            replace(frame, region=RegionDecision("unresolved", None)),
        ):
            with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
                validate_association_inputs(example.evidence, example.walls, replace(example.openings, frame=different), Budget())

    def test_invalid_junction_references_are_rejected_in_both_directions(self):
        example = self.example
        joint = example.walls.junctions[0]
        bad_incidents = replace(joint, incidents=(WallEnd(example.left.id, "b"), *joint.incidents[1:]))
        no_backlink = replace(example.left, junction_ids=(None, None))
        for bad in (
            replace(example.walls, junctions=()),
            replace(example.walls, junctions=(bad_incidents,)),
            replace(example.walls, walls=tuple(no_backlink if row.id == no_backlink.id else row for row in example.walls.walls)),
        ):
            with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
                validate_wall_evidence(example.evidence, bad, Budget())

    def test_invalid_gap_references_and_geometry_are_rejected(self):
        example = self.example
        gap = example.gap
        ends = WallEnd("absent", "b"), gap.ends[1]
        for bad_gap in (
            replace(gap, ends=ends, id=wall_gap_id(example.walls.frame, ends)),
            replace(gap, ends=gap.ends[::-1]),
            replace(gap, axis=metric_axis((3001, 0), gap.axis.b)),
        ):
            with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
                validate_wall_evidence(example.evidence, replace(example.walls, gaps=(bad_gap,)), Budget())
        broken = replace(example.gap_supported, gap_id="absent")
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            self.check_associations(result=replace(example.associations, attachments=(example.attached, broken)))

    def test_ids_include_complete_frame_and_are_permutation_invariant(self):
        example = self.example
        frame, axis = example.walls.frame, example.left.axis
        window, door = example.window, example.door
        varied = (
            replace(frame, source=replace(frame.source, sha256="2" * 64)),
            replace(frame, transform=replace(frame.transform, unit="cm")),
            replace(frame, transform=replace(frame.transform, mm_per_drawing_unit=1.0000001)),
            replace(frame, transform=replace(frame.transform, origin_wcs=(0.0000001, 0))),
            replace(frame, region=RegionDecision("unresolved", None)),
        )
        self.assertEqual(len({wall_candidate_id(value, axis) for value in (frame, *varied)}), 6)
        self.assertEqual(wall_candidate_id(frame, Axis(axis.b, axis.a)), example.left.id)
        self.assertEqual(junction_id(frame, (-0.0, 0)), example.walls.junctions[0].id)
        self.assertEqual(wall_gap_id(frame, example.gap.ends[::-1]), example.gap.id)
        self.assertEqual(opening_hypothesis_id(frame, door.kind, door.axes[::-1], door.support), door.id)
        self.assertNotEqual(region_identity(frame.region), region_identity(varied[-1].region))
        evidence = replace(example.evidence, records=example.evidence.records[::-1])
        walls = replace(example.walls, walls=example.walls.walls[::-1])
        self.check_associations(evidence=evidence, walls=walls,
                                openings=replace(example.openings, candidates=(window, replace(door, axes=door.axes[::-1]))))

    def test_quantization_collisions_and_duplicate_ids_fail(self):
        example = self.example
        wall = example.incomplete
        nearby = metric_axis((4500, 600.0000001), (5100, 600))
        self.assertNotEqual(nearby, wall.axis)
        self.assertEqual(wall_candidate_id(example.walls.frame, nearby), wall.id)
        for duplicate in (wall, replace(wall, axis=nearby)):
            with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
                validate_wall_evidence(example.evidence, replace(example.walls, walls=(*example.walls.walls, duplicate)), Budget())
        axis = example.window.axes[0]
        almost = metric_axis(axis.a, (axis.b[0], 0.0000001))
        axes = axis, almost
        window = replace(example.window, axes=axes,
                         id=opening_hypothesis_id(example.openings.frame, "window", axes, example.window.support))
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            validate_opening_hypotheses(example.evidence, replace(example.openings, candidates=(window,)), Budget())

    def test_finite_nondegenerate_axes_and_order(self):
        for a, b in (((0, 0), (0, 0)), ((0, 0), (float("nan"), 0)), ((0, 0), (float("inf"), 0))):
            with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
                metric_axis(a, b)
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            validate_axis(Axis((1, 0), (0, 0)))
        validate_axis(metric_axis((0.001, 0), (0, 0)))

    def test_duplicate_and_nested_insert_provenance_survives_combination(self):
        example = self.example
        self.check_associations()
        refs = [ref for ref in example.attached.support.source_refs if ref["handle"] == "A1"]
        self.assertEqual({tuple(step["handle"] for step in ref["insertPath"]) for ref in refs}, {("10", "11")})
        self.assertEqual({ref["insertPath"][0]["column"] for ref in refs}, {0, 1})
        self.assertEqual(example.left.support, support_for(*(row for row in example.evidence.records
                                                            if row.id in example.left.support.record_ids)))
        shortened = Support(example.attached.support.record_ids, example.attached.support.source_refs[:-1])
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            self.check_associations(result=replace(example.associations,
                                                  attachments=(replace(example.attached, support=shortened), example.gap_supported)))
        promoted = Promotion(example.left.support.record_ids[0], "wall", example.left.support)
        validate_wall_evidence(example.evidence, replace(example.walls, promotions=(promoted,)), Budget())
        duplicate = next(row for row in example.evidence.records if row.duplicate_of)
        invalid = Promotion(duplicate.id, "wall", support_for(duplicate))
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            validate_wall_evidence(example.evidence, replace(example.walls, promotions=(invalid,)), Budget())

    def test_budget_is_shared_across_stages_and_exhaustion_is_terminal(self):
        example = self.example
        measuring_budget = Budget()
        validate_wall_evidence(example.evidence, example.walls, measuring_budget)
        budget = Budget(Budget().remaining - measuring_budget.remaining)
        validate_wall_evidence(example.evidence, example.walls, budget)
        self.assertEqual(budget.remaining, 0)
        with self.assertRaisesRegex(EngineError, "LIMIT_EXCEEDED"):
            validate_opening_hypotheses(example.evidence, example.openings, budget)
        with self.assertRaisesRegex(EngineError, "LIMIT_EXCEEDED"):
            self.check_associations(budget=Budget(0))

    def test_elevation_states_and_common_datum(self):
        refs = self.example.window.support.source_refs
        measured = MeasuredElevation("level_0", 0, 2100, refs)
        confirmed = UserConfirmedElevation("level_0", 2350, 2600, "confirmation_123", refs)
        unknown = UnknownElevation("source_is_planar", refs)
        self.assertEqual((measured.status, confirmed.status, unknown.status), ("measured", "user_confirmed", "unknown"))
        budget = Budget()
        self.assertEqual(clearance_mm(measured, confirmed, budget), 250)
        self.assertEqual(clearance_mm(measured, replace(confirmed, bottom_mm=2000), budget), -100)
        self.assertIsNone(clearance_mm(measured, unknown, budget))
        self.assertIsNone(clearance_mm(measured, replace(confirmed, datum="another_level"), budget))
        with self.assertRaisesRegex(EngineError, "LIMIT_EXCEEDED"):
            clearance_mm(measured, confirmed, Budget(len(refs)))

    def test_invalid_elevation_values_and_evidence(self):
        refs = self.example.window.support.source_refs
        for value in (
            MeasuredElevation("level_0", 2200, 2100, refs),
            MeasuredElevation("level_0", 2100, 2100, refs),
            MeasuredElevation("level_0", 0, float("inf"), refs),
            MeasuredElevation("level_0", float("nan"), 2100, refs),
            MeasuredElevation("level_0", 0, 2100, ()),
            MeasuredElevation("", 0, 2100, refs),
            UserConfirmedElevation("level_0", 0, 2100, "", refs),
        ):
            with self.subTest(value=value), self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
                validate_elevation(value, Budget())
