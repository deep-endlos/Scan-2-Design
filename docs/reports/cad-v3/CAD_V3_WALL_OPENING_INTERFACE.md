# CAD V3 wall-to-opening interface proposal

Proposed for coordinator approval. The executable declarations and mocks below define the handoff for Agents 16 and 17. After approval, the agreed declarations can live in `cad_engine.extraction.wall_opening_contract` and the mocks can live in the downstream test fixtures.

The existing extractor demonstrates interval projection, jamb support, spatial budgeting and provenance union. It currently passes `walls.Run` to opening association, inserts bridges into that same run stream, and later splits the runs at junctions. The proposal uses the existing metric `Axis` and `EntityRef` types and gives observed walls and hypotheses about gaps separate records. The generic GEOS operations in `geometry.planar` remain available for the downstream implementations. [Frozen architecture contracts](CAD_V3_CONTRACTS.md) · [Normalized evidence interface](CAD_V3_NORMALIZED_EVIDENCE.md)

## Handoff rules

- Agent 16 produces `WallEvidence` from the existing `NormalizedEvidence`. A wall record is one straight, noded centerline span with finite, distinct endpoints. A supported wall is an eligible plan host when its thickness is positive and its declared evidence basis is known. A nominal thickness can support provisional plan association and retains its nominal basis for later review. Incomplete spans remain visible, and evidence without a usable axis goes into `GeometryIssue` with its source refs.
- Agent 17 detects `OpeningHypotheses` from the same normalized evidence independently of wall reconstruction. Geometry such as a swing and leaf, jamb/threshold strokes, a window block or paired glazing lines can produce a hypothesis. One physical hypothesis carries all applicable alternative aperture axes, for example the two radial axes of an ambiguous swing. When only wall gap evidence exists, a gap can seed a gap-only candidate during association. The gap alone carries no door or window classification.
- Agent 17 uses the `OpeningAssociator` interface for the second step. A supported wall can yield `attached` when one host uniquely passes the association tests, with a finite interval `0 <= start < end <= axis.length`. A verified aperture between fragments can yield `gap_supported`, with a gap ID and no wall ID or host interval. This retains the pair of terminal wall IDs for a coordinated host decision. Agent 17 leaves wall objects and original apertures intact; any later canonical host materialization and junction reindexing require an agreed policy.
- Coordinates are local millimetres from Agent 15 with X right and Y up. Axes start at the lexicographically smaller endpoint, so station offsets increase from `a` toward `b`. Use `CoordinateTransform.to_wcs` for overlay and review. Every metric result carries a common `Frame` with the verified artifact hash and the same unit, origin and WCS region decision. A junction has one position and references each incident wall endpoint; every referenced endpoint and junction must agree. A gap lists its two terminal endpoints in axis order.
- Wall IDs follow `wall_candidate_id`. They are stable for the same verified source, metric frame and unchanged directed span; a split or geometric change produces distinct IDs. Additional witnesses or reordered input preserve the ID. Coincident hypotheses for the same span share one identity and retain competing thickness choices as review evidence. Junction IDs use the same source/frame seed and rounded position, and gap IDs use the same source/frame seed and the ordered terminal references. These are local stage IDs. Opening evidence IDs are source-scoped and keyed by semantic kind, normalized supporting record IDs and ordered geometry alternatives; neither the wall ID nor input position seeds them.
- Emit walls, junctions, gaps and hypotheses in ascending ID order. Order each junction's incidents by wall ID and endpoint, each hypothesis's alternative axes by endpoints, and issues by stable code, evidence IDs and candidate IDs. Merge all contributing refs with `refs_union`, including exact duplicates and nested INSERT paths. Use stable ordering to display tied candidates. Physical ambiguity stays unresolved when multiple plausible distinct hosts survive the same acceptance band.

## Decisions, promotion and errors

1. Form wall and opening candidates from accepted records. An unresolved record with `no_role_evidence` or `uncorroborated_geometry` can enter a separate hypothesis pass. Records with conflicting roles require an explicit resolution. A `region_boundary` item requires a region decision that includes the relevant evidence. Excluded or rejected inputs stay outside promotion, with provenance retained in the normalized stream.
2. Promote only when one interpretation passes the stage's physical checks and has independent support from distinct authored evidence groups. Examples include a face pair with an independently observed return or junction, and a coherent swing/leaf assembly with a unique compatible host or two supported gap terminals. Exact duplicates and repetitions of one motif give one vote. Reversing the input sequence preserves the decision.
3. Record a promotion with original normalized record IDs, the proposed role and the union of source refs for the primary input and its witnesses. Leave the normalized records intact. If multiple interpretations pass or witnesses conflict, emit an unresolved issue with the competing candidate IDs. A downstream stage may promote at most once per record and role in one pass. Repeated evidence from promotion itself gives no new support.
4. A missing metric scale returns `review_required` with `AMBIGUOUS_UNITS` and empty metric candidates. An unresolved region can carry evidence in the common frame and returns `AMBIGUOUS_REGION` before a host can be marked attached. Incomplete walls, ambiguous fit, or insufficient witnesses yield resumable review with available evidence. Unsupported geometry has an explicit issue or association state and a reason. A supported subset may still be usable when an unrelated unsupported element is present.
5. Artifact mismatch raises `EngineError("ARTIFACT_MISMATCH")`. A conflicting unit, origin, region or invalid handoff reference raises `EngineError("INVALID_REQUEST")`. The existing shared candidate budget raises `EngineError("LIMIT_EXCEEDED")` when exhausted. A controlled failure yields no association success. Agent 18 owns translation to the frozen trace and worker outcomes.

## Structural elevation

The local structural handoff distinguishes `measured`, `user_confirmed` and `unknown`. Measured data keeps the source refs for both elevations. User confirmation keeps an explicit confirmation reference and the verified source context for the affected structure. Unknown elevation records the reason and preserves available footprint refs. Elevation values share a declared local vertical datum, and any comparison involving an opening needs the same datum and evidence for the opening top and beam bottom.

A beam and an opening may occupy the same XY footprint and are evaluated independently. Unknown beam elevation leaves clearance unresolved. Existing numeric canonical defaults are provisional visualization inputs. The frozen `VerticalEvidenceV1` currently expresses measured and unknown source evidence. The proposed local `user_confirmed` state requires a coordinator-approved sidecar projection before persistence. Independently measured truth remains required for scoring measured clearance. [Frozen vertical evidence](CAD_V3_CONTRACTS.md#structural-vertical-evidence-blocker)

## Executable declarations and synthetic mocks

This Python block uses modules in the current checkout. It constructs predetermined cases for a continuous host, a possible opening across two fragments, an incomplete non-host, and known versus unknown structural elevation. Agent 17 can substitute the mock wall evidence for the future producer. Agent 16 can maintain the same assertions against the proposed output shapes while developing reconstruction separately.

```python
from dataclasses import dataclass
from math import isfinite
from typing import Literal, Protocol

from cad_engine.contracts.records import EntityRef
from cad_engine.extraction.model import Axis, Budget, XY, geometry_id, ordered_axis, refs_union, rounded
from cad_engine.ingest.normalization import CoordinateTransform, EvidenceRecord, NormalizedEvidence, RegionDecision

Decision = Literal["ok", "review_required"]
Role = Literal["wall", "door", "window"]
OpeningKind = Literal["door", "window", "opening"]


@dataclass(frozen=True)
class Frame:
    source_sha256: str
    transform: CoordinateTransform
    region: RegionDecision


@dataclass(frozen=True)
class Support:
    record_ids: tuple[str, ...]
    source_refs: tuple[EntityRef, ...]


def support_for(*rows: EvidenceRecord) -> Support:
    return Support(tuple(sorted({row.id for row in rows})), refs_union(*(row.source_refs for row in rows)))


@dataclass(frozen=True)
class GeometryIssue:
    state: Literal["unresolved", "unsupported"]
    code: str
    support: Support
    candidate_ids: tuple[str, ...] = ()


@dataclass(frozen=True)
class Promotion:
    record_id: str
    role: Role
    support: Support


@dataclass(frozen=True)
class Thickness:
    value_mm: float | None
    basis: Literal["paired_faces", "footprint", "user_confirmed", "nominal", "unknown"]
    support: Support


@dataclass(frozen=True, order=True)
class WallEnd:
    wall_id: str
    end: Literal["a", "b"]


@dataclass(frozen=True)
class WallCandidate:
    id: str
    axis: Axis
    thickness: Thickness
    support: Support
    junction_ids: tuple[str | None, str | None]
    state: Literal["supported", "incomplete"]

    @property
    def host_eligible(self) -> bool:
        width = self.thickness.value_mm
        return (
            self.state == "supported" and self.thickness.basis != "unknown"
            and width is not None and isfinite(width) and width > 0
        )


def wall_candidate_id(frame: Frame, axis: Axis) -> str:
    a, b = sorted((rounded(axis.a), rounded(axis.b)))
    return geometry_id("wall_candidate_", frame.source_sha256, frame.transform.unit, frame.transform.origin_wcs, a, b)


@dataclass(frozen=True)
class Junction:
    id: str
    position_mm: XY
    incidents: tuple[WallEnd, ...]


@dataclass(frozen=True)
class WallGap:
    id: str
    axis: Axis
    ends: tuple[WallEnd, WallEnd]
    support: Support


@dataclass(frozen=True)
class WallEvidence:
    frame: Frame | None
    decision: Decision
    walls: tuple[WallCandidate, ...] = ()
    junctions: tuple[Junction, ...] = ()
    gaps: tuple[WallGap, ...] = ()
    issues: tuple[GeometryIssue, ...] = ()
    promotions: tuple[Promotion, ...] = ()


@dataclass(frozen=True)
class OpeningHypothesis:
    id: str
    kind: OpeningKind
    axes: tuple[Axis, ...]
    support: Support


@dataclass(frozen=True)
class OpeningHypotheses:
    frame: Frame | None
    decision: Decision
    candidates: tuple[OpeningHypothesis, ...] = ()
    issues: tuple[GeometryIssue, ...] = ()


@dataclass(frozen=True)
class OpeningAttachment:
    hypothesis_id: str
    state: Literal["attached", "gap_supported", "unresolved", "unsupported"]
    support: Support
    wall_id: str | None = None
    gap_id: str | None = None
    interval_mm: tuple[float, float] | None = None
    reason: str | None = None


@dataclass(frozen=True)
class OpeningAssociations:
    frame: Frame | None
    decision: Decision
    attachments: tuple[OpeningAttachment, ...] = ()
    issues: tuple[GeometryIssue, ...] = ()
    promotions: tuple[Promotion, ...] = ()


class WallProducer(Protocol):
    def __call__(self, evidence: NormalizedEvidence, budget: Budget) -> WallEvidence: ...


class OpeningDetector(Protocol):
    def __call__(self, evidence: NormalizedEvidence, budget: Budget) -> OpeningHypotheses: ...


class OpeningAssociator(Protocol):
    def __call__(
        self, walls: WallEvidence, openings: OpeningHypotheses, budget: Budget,
    ) -> OpeningAssociations: ...


@dataclass(frozen=True)
class MeasuredElevation:
    datum: str
    bottom_mm: float
    top_mm: float
    refs: tuple[EntityRef, ...]
    status: Literal["measured"] = "measured"


@dataclass(frozen=True)
class UserConfirmedElevation:
    datum: str
    bottom_mm: float
    top_mm: float
    confirmation_id: str
    refs: tuple[EntityRef, ...]
    status: Literal["user_confirmed"] = "user_confirmed"


@dataclass(frozen=True)
class UnknownElevation:
    reason: Literal["source_is_planar", "no_elevation_data"]
    refs: tuple[EntityRef, ...]
    status: Literal["unknown"] = "unknown"


VerticalEvidence = MeasuredElevation | UserConfirmedElevation | UnknownElevation


def mock_support(*handles: str) -> Support:
    refs: tuple[EntityRef, ...] = tuple({"handle": handle, "insertPath": []} for handle in handles)
    return Support(tuple(f"entity_example_{handle}" for handle in sorted(handles)), refs_union(refs))


def combined(*groups: Support) -> Support:
    return Support(tuple(sorted({key for group in groups for key in group.record_ids})),
                   refs_union(*(group.source_refs for group in groups)))


bounds = {"min": {"x": -100, "y": -100}, "max": {"x": 6100, "y": 2100}}
frame = Frame("0" * 64, CoordinateTransform("mm", 1, (0, 0)), RegionDecision("selected", bounds))
joint = geometry_id("junction_", frame.source_sha256, frame.transform.unit, frame.transform.origin_wcs, (0.0, 0.0))


def mock_wall(a: XY, b: XY, support: Support, *, at_joint=False, incomplete=False) -> WallCandidate:
    axis = ordered_axis(a, b)
    thickness = Thickness(None, "unknown", support) if incomplete else Thickness(200, "paired_faces", support)
    return WallCandidate(wall_candidate_id(frame, axis), axis, thickness, support,
                         (joint if at_joint else None, None), "incomplete" if incomplete else "supported")


left = mock_wall((0, 0), (3000, 0), mock_support("A1", "A2"), at_joint=True)
right = mock_wall((3900, 0), (6000, 0), mock_support("B1", "B2"))
return_wall = mock_wall((0, 0), (0, 2000), mock_support("C1", "C2"), at_joint=True)
incomplete = mock_wall((4500, 600), (5100, 600), mock_support("D1"), incomplete=True)
junction = Junction(joint, (0, 0), tuple(sorted((WallEnd(left.id, "a"), WallEnd(return_wall.id, "a")))))
ends = WallEnd(left.id, "b"), WallEnd(right.id, "a")
gap_id = geometry_id("wall_gap_", frame.source_sha256, frame.transform.unit, frame.transform.origin_wcs,
                     tuple((end.wall_id, end.end) for end in ends))
gap = WallGap(gap_id, ordered_axis(left.axis.b, right.axis.a), ends, combined(left.support, right.support))
walls = WallEvidence(
    frame, "review_required", tuple(sorted((left, right, return_wall, incomplete), key=lambda wall: wall.id)),
    (junction,), (gap,), (GeometryIssue("unresolved", "missing_wall_face", incomplete.support, (incomplete.id,)),),
)

# These two opening hypotheses are specified entirely from the synthetic authored evidence.
window_axis = ordered_axis((1000, 0), (1700, 0))
door_axis = ordered_axis((3000, 0), (3900, 0))
alternative_door_axis = ordered_axis((3000, 0), (3000, 900))


def mock_opening(kind: OpeningKind, axes: tuple[Axis, ...], support: Support) -> OpeningHypothesis:
    ordered = tuple(sorted(axes, key=lambda axis: (axis.a, axis.b)))
    key = geometry_id("opening_hypothesis_", frame.source_sha256, kind, support.record_ids,
                      tuple((rounded(axis.a), rounded(axis.b)) for axis in ordered))
    return OpeningHypothesis(key, kind, ordered, support)


window = mock_opening("window", (window_axis,), mock_support("E1", "E2"))
door = mock_opening("door", (door_axis, alternative_door_axis), mock_support("F1", "F2"))
openings = OpeningHypotheses(
    frame, "ok", tuple(sorted((window, door), key=lambda hypothesis: hypothesis.id)),
    (GeometryIssue("unsupported", "unsupported_curve", mock_support("F3")),),
)

# Expected result examples. These fixtures provide no implementation of the association algorithm.
on_wall = OpeningAttachment(window.id, "attached", combined(window.support, left.support),
                            wall_id=left.id, interval_mm=(1000, 1700))
across_gap = OpeningAttachment(door.id, "gap_supported", combined(door.support, gap.support),
                              gap_id=gap.id, reason="canonical_host_pending")
associations = OpeningAssociations(
    frame, "review_required", tuple(sorted((on_wall, across_gap), key=lambda attachment: attachment.hypothesis_id)),
)

footprint = mock_support("10")
measured_beam: VerticalEvidence = MeasuredElevation("floor", 2300, 2600, footprint.source_refs)
confirmed_beam: VerticalEvidence = UserConfirmedElevation("floor", 2300, 2600, "example_confirmation", footprint.source_refs)
unknown_beam: VerticalEvidence = UnknownElevation("source_is_planar", footprint.source_refs)

assert wall_candidate_id(frame, Axis(left.axis.b, left.axis.a)) == left.id
assert junction.incidents == tuple(sorted((WallEnd(left.id, "a"), WallEnd(return_wall.id, "a"))))
assert left.host_eligible and not incomplete.host_eligible
assert walls.frame == openings.frame == associations.frame
assert {wall.id for wall in walls.walls} == {left.id, right.id, return_wall.id, incomplete.id}
assert on_wall.interval_mm == left.axis.interval(window_axis)
assert across_gap.wall_id is None and across_gap.interval_mm is None
assert across_gap.gap_id == gap.id and gap.axis == door_axis and len(door.axes) == 2
assert {ref["handle"] for ref in across_gap.support.source_refs} == {"A1", "A2", "B1", "B2", "F1", "F2"}
assert openings.issues[0].state == "unsupported" and walls.issues[0].state == "unresolved"
assert {measured_beam.status, confirmed_beam.status, unknown_beam.status} == {"measured", "user_confirmed", "unknown"}
print("Wall/opening contract examples passed.")
```
