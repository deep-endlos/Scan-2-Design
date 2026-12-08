"""Deterministic producer output for downstream CAD V3 contract tests."""

from dataclasses import dataclass, replace

from cad_engine.contracts.records import Bounds, EntityRef, PathRecord
from cad_engine.extraction.classification import RoleDecision
from cad_engine.extraction.model import Axis, XY, geometry_id
from cad_engine.extraction.wall_opening_contract import (
    GeometryIssue, Junction, OpeningAssociations, OpeningAttachment, OpeningHypotheses, OpeningHypothesis, Support,
    Thickness, WallCandidate, WallEnd, WallEvidence, WallGap, frame_for, junction_id, merge_support, metric_axis,
    opening_hypothesis_id, support_for, wall_candidate_id, wall_gap_id,
)
from cad_engine.ingest.normalization import (
    CoordinateTransform, EvidenceRecord, MetricPath, NormalizedEvidence, RegionDecision, SourceIdentity,
)
from cad_engine.ingest.units import UnitDecision

EMPTY = Support((), ())
BOUNDS: Bounds = {"min": {"x": -100, "y": -100}, "max": {"x": 6200, "y": 2300}}


@dataclass(frozen=True)
class Example:
    evidence: NormalizedEvidence
    walls: WallEvidence
    openings: OpeningHypotheses
    associations: OpeningAssociations
    left: WallCandidate
    right: WallCandidate
    incomplete: WallCandidate
    gap: WallGap
    door: OpeningHypothesis
    window: OpeningHypothesis
    attached: OpeningAttachment
    gap_supported: OpeningAttachment


def _record(ref: EntityRef, a: XY, b: XY) -> EvidenceRecord:
    source: PathRecord = {
        "id": geometry_id("entity_fixture_", ref),
        "entityType": "LINE", "ref": ref, "space": {"kind": "model"},
        "authoredLayer": "0", "effectiveLayer": "0", "kind": "path",
        "path": {"closed": False, "pointsWcs": [{"x": x, "y": y} for x, y in (a, b)]},
    }
    return EvidenceRecord(source, None, "unresolved", "no_role_evidence",
                          RoleDecision(None, "unknown", (), "no_role_evidence"),
                          (MetricPath((a, b), False),))


def contract_example() -> Example:
    strokes = {
        "A1": ((0, -100), (3000, -100)), "A2": ((0, 100), (3000, 100)),
        "B1": ((3900, -100), (6000, -100)), "B2": ((3900, 100), (6000, 100)),
        "C1": ((-100, 0), (-100, 2000)), "C2": ((100, 0), (100, 2000)), "D1": ((4500, 600), (5100, 600)),
        "E1": ((1000, -20), (1700, -20)), "E2": ((1000, 20), (1700, 20)),
        "F1": ((3000, 0), (3900, 0)), "F2": ((3000, 0), (3000, 900)),
    }
    rows = {handle: _record({"handle": handle, "insertPath": []}, *points) for handle, points in strokes.items()}
    outer = {"handle": "10", "block": "Outer", "row": 0, "column": 0}
    inner = {"handle": "11", "block": "Partition", "row": 0, "column": 0}
    first = _record({"handle": "A1", "insertPath": [outer, inner]}, *strokes["A1"])
    second = _record({"handle": "A1", "insertPath": [{**outer, "column": 1}, inner]}, *strokes["A1"])
    primary, duplicate = sorted((first, second), key=lambda record: record.id)
    rows["A1"] = replace(primary, duplicate_refs=(duplicate.source["ref"],))
    duplicate = replace(duplicate, disposition="excluded", reason="duplicate_geometry", duplicate_of=primary.id)
    evidence = NormalizedEvidence(
        SourceIdentity("1" * 64, 100, "AC1024", "dxf", None),
        UnitDecision("mm", "high", [], []), CoordinateTransform("mm", 1, (0, 0)), RegionDecision("selected", BOUNDS),
        tuple(sorted((*rows.values(), duplicate), key=lambda record: record.id)), {}, (), (), (),
    )
    frame = frame_for(evidence)
    joint_id = junction_id(frame, (0, 0))

    def make_wall(a: XY, b: XY, *handles: str, joint=None, incomplete=False) -> WallCandidate:
        axis = metric_axis(a, b)
        support = support_for(*(rows[handle] for handle in handles))
        thickness = Thickness(None, "unknown", EMPTY) if incomplete else Thickness(200, "paired_faces", support)
        return WallCandidate(wall_candidate_id(frame, axis), axis, thickness, support,
                             (joint, None), "incomplete" if incomplete else "supported")

    left = make_wall((0, 0), (3000, 0), "A1", "A2", joint=joint_id)
    right = make_wall((3900, 0), (6000, 0), "B1", "B2")
    stem = make_wall((0, 0), (0, 2000), "C1", "C2", joint=joint_id)
    incomplete = make_wall((4500, 600), (5100, 600), "D1", incomplete=True)
    joint = Junction(joint_id, (0, 0), tuple(sorted((WallEnd(left.id, "a"), WallEnd(stem.id, "a")))))
    ends = WallEnd(left.id, "b"), WallEnd(right.id, "a")
    gap = WallGap(wall_gap_id(frame, ends), metric_axis(left.axis.b, right.axis.a), ends,
                  merge_support(left.support, right.support))
    walls = WallEvidence(
        frame, "review_required", tuple(sorted((left, right, stem, incomplete), key=lambda wall: wall.id)),
        (joint,), (gap,), (GeometryIssue("unresolved", "MISSING_WALL_FACE", incomplete.support, (incomplete.id,)),),
    )

    def make_opening(kind, axes: tuple[Axis, ...], *handles: str) -> OpeningHypothesis:
        support = support_for(*(rows[handle] for handle in handles))
        axes = tuple(sorted(axes, key=lambda axis: (axis.a, axis.b)))
        return OpeningHypothesis(opening_hypothesis_id(frame, kind, axes, support), kind, axes, support)

    window_axis = metric_axis((1000, 0), (1700, 0))
    window = make_opening("window", (window_axis,), "E1", "E2")
    door = make_opening("door", (gap.axis, metric_axis((3000, 0), (3000, 900))), "F1", "F2")
    openings = OpeningHypotheses(frame, "ok", tuple(sorted((window, door), key=lambda item: item.id)))
    attached = OpeningAttachment(window.id, "attached", merge_support(window.support, left.support),
                                 selected_axis=window_axis, wall_id=left.id, interval_mm=(1000, 1700))
    gap_supported = OpeningAttachment(door.id, "gap_supported", merge_support(door.support, gap.support),
                                      selected_axis=gap.axis, gap_id=gap.id, reason="CANONICAL_HOST_PENDING")
    associations = OpeningAssociations(
        frame, "review_required", tuple(sorted((attached, gap_supported), key=lambda item: item.hypothesis_id)),
    )
    return Example(evidence, walls, openings, associations, left, right, incomplete, gap, door, window, attached, gap_supported)
