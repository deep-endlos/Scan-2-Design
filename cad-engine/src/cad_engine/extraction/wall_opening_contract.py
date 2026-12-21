"""Local CAD V3 wall, opening and vertical evidence handoff."""

from copy import deepcopy
from dataclasses import dataclass, field
from math import dist, isfinite
import re
from typing import Literal, Protocol

from ..contracts.records import EntityRef
from ..contracts.wire import MM_PER_UNIT
from ..diagnostics import EngineError
from ..ingest.normalization import CoordinateTransform, EvidenceRecord, NormalizedEvidence, RegionDecision, SourceIdentity
from .model import Axis, Budget, XY, geometry_id, ordered_axis, refs_union

Decision = Literal["ok", "review_required"]
Role = Literal["wall", "door", "window"]
OpeningKind = Literal["door", "window", "opening"]
ThicknessBasis = Literal["paired_faces", "footprint", "user_confirmed", "nominal", "unknown"]
IDENTITY_DECIMALS_MM = 6
_TERMINAL_LINE_MM = 10.0  # The canonical endpoint snap tolerance.


@dataclass(frozen=True, slots=True)
class Frame:
    source: SourceIdentity
    transform: CoordinateTransform | None
    region: RegionDecision


@dataclass(frozen=True, slots=True)
class Support:
    record_ids: tuple[str, ...]
    source_refs: tuple[EntityRef, ...]


@dataclass(frozen=True, slots=True)
class GeometryIssue:
    state: Literal["warning", "unresolved", "unsupported"]
    code: str
    support: Support
    candidate_ids: tuple[str, ...] = ()
    point_mm: XY | None = None


@dataclass(frozen=True, slots=True)
class Promotion:
    record_id: str
    role: Role
    support: Support


@dataclass(frozen=True, slots=True)
class Thickness:
    value_mm: float | None
    basis: ThicknessBasis
    support: Support


@dataclass(frozen=True, order=True, slots=True)
class WallEnd:
    wall_id: str
    end: Literal["a", "b"]


@dataclass(frozen=True, slots=True)
class WallCandidate:
    id: str
    axis: Axis
    thickness: Thickness
    support: Support
    junction_ids: tuple[str | None, str | None]
    state: Literal["supported", "incomplete"]
    competing_thicknesses: tuple[Thickness, ...] = ()

    @property
    def host_eligible(self) -> bool:
        width = self.thickness.value_mm
        return (
            self.state == "supported" and self.thickness.basis != "unknown"
            and _finite(width) and width > 0 and not self.competing_thicknesses
        )


@dataclass(frozen=True, slots=True)
class Junction:
    id: str
    position_mm: XY
    incidents: tuple[WallEnd, ...]


@dataclass(frozen=True, slots=True)
class WallGap:
    id: str
    axis: Axis
    ends: tuple[WallEnd, WallEnd]
    support: Support


@dataclass(frozen=True, slots=True)
class TerminalGap:
    """An aperture from one wall terminal, along that wall's own axis, to a transverse wall.

    Associations propose one only where an independent door or window hypothesis fits the clear
    span between the terminal and the transverse wall's face. Materialization then splits the
    transverse wall at `station_mm`: the opening, not proximity, proves that junction.
    """
    id: str
    axis: Axis
    end: WallEnd
    face_wall_id: str
    station_mm: float
    clear_mm: float
    support: Support


@dataclass(frozen=True, slots=True)
class WallEvidence:
    frame: Frame
    decision: Decision
    walls: tuple[WallCandidate, ...] = ()
    junctions: tuple[Junction, ...] = ()
    gaps: tuple[WallGap, ...] = ()
    issues: tuple[GeometryIssue, ...] = ()
    promotions: tuple[Promotion, ...] = ()


@dataclass(frozen=True, slots=True)
class OpeningHypothesis:
    id: str
    kind: OpeningKind
    axes: tuple[Axis, ...]
    support: Support
    gap_id: str | None = None
    terminal_axes: tuple[Axis, ...] = ()


@dataclass(frozen=True, slots=True)
class OpeningHypotheses:
    frame: Frame
    decision: Decision
    candidates: tuple[OpeningHypothesis, ...] = ()
    issues: tuple[GeometryIssue, ...] = ()


@dataclass(frozen=True, slots=True)
class OpeningAttachment:
    hypothesis_id: str
    state: Literal["attached", "gap_supported", "unresolved", "unsupported"]
    support: Support
    selected_axis: Axis | None = None
    wall_id: str | None = None
    gap_id: str | None = None
    interval_mm: tuple[float, float] | None = None
    reason: str | None = None
    competing_host_ids: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class OpeningAssociations:
    frame: Frame
    decision: Decision
    attachments: tuple[OpeningAttachment, ...] = ()
    issues: tuple[GeometryIssue, ...] = ()
    promotions: tuple[Promotion, ...] = ()
    gap_hypotheses: tuple[OpeningHypothesis, ...] = ()
    terminal_gaps: tuple[TerminalGap, ...] = ()


class WallProducer(Protocol):
    def __call__(self, evidence: NormalizedEvidence, budget: Budget) -> WallEvidence: ...


class OpeningDetector(Protocol):
    def __call__(self, evidence: NormalizedEvidence, budget: Budget) -> OpeningHypotheses: ...


class OpeningAssociator(Protocol):
    def __call__(
        self, walls: WallEvidence, openings: OpeningHypotheses, budget: Budget,
    ) -> OpeningAssociations: ...


@dataclass(frozen=True, slots=True)
class MeasuredElevation:
    datum: str
    bottom_mm: float
    top_mm: float
    refs: tuple[EntityRef, ...]
    status: Literal["measured"] = field(init=False, default="measured")


@dataclass(frozen=True, slots=True)
class UserConfirmedElevation:
    datum: str
    bottom_mm: float
    top_mm: float
    confirmation_id: str
    refs: tuple[EntityRef, ...]
    status: Literal["user_confirmed"] = field(init=False, default="user_confirmed")


@dataclass(frozen=True, slots=True)
class UnknownElevation:
    reason: Literal["source_is_planar", "no_elevation_data"]
    refs: tuple[EntityRef, ...]
    status: Literal["unknown"] = field(init=False, default="unknown")


VerticalEvidence = MeasuredElevation | UserConfirmedElevation | UnknownElevation


def _require(condition: bool) -> None:
    if not condition:
        raise EngineError("INVALID_REQUEST")


def _finite(value: object) -> bool:
    try:
        return type(value) in (int, float) and isfinite(value)
    except OverflowError:
        return False


def _point(point: XY) -> XY:
    _require(len(point) == 2 and all(map(_finite, point)))
    return float(point[0]) or 0.0, float(point[1]) or 0.0


def metric_axis(a: XY, b: XY) -> Axis:
    """Construct a finite, oriented axis through the existing geometry type."""
    a, b = _point(a), _point(b)
    _require(0 < dist(a, b) < float("inf"))
    return ordered_axis(a, b)


def validate_axis(axis: Axis) -> None:
    _point(axis.a)
    _point(axis.b)
    _require(axis.a < axis.b and _finite(axis.length) and axis.length > 0)
    _point(axis.direction)


def _rounded_point(point: XY) -> XY:
    x, y = _point(point)
    return round(x, IDENTITY_DECIMALS_MM) or 0.0, round(y, IDENTITY_DECIMALS_MM) or 0.0


def region_identity(region: RegionDecision) -> str:
    bounds = region.bounds_wcs
    if region.status == "unresolved":
        _require(bounds is None)
        return geometry_id("region_", "unresolved")
    _require(region.status == "selected" and bounds is not None)
    lower = _point((bounds["min"]["x"], bounds["min"]["y"]))
    upper = _point((bounds["max"]["x"], bounds["max"]["y"]))
    _require(lower[0] < upper[0] and lower[1] < upper[1])
    return geometry_id("region_", "selected", lower, upper)


def frame_for(evidence: NormalizedEvidence) -> Frame:
    """Bind a stage result to the verified normalization inputs."""
    source = evidence.source
    if (
        not re.fullmatch(r"[0-9a-f]{64}", source.sha256) or source.size_bytes <= 0 or not source.dxf_revision
        or source.source_kind not in ("dxf", "dwg")
        or (source.source_kind == "dxf" and source.original_sha256 is not None and not re.fullmatch(r"[0-9a-f]{64}", source.original_sha256))
        or (source.source_kind == "dwg" and not re.fullmatch(r"[0-9a-f]{64}", source.original_sha256 or ""))
    ):
        raise EngineError("ARTIFACT_MISMATCH")
    transform = evidence.transform
    _require(evidence.unit.unit == (transform.unit if transform is not None else None))
    region_identity(evidence.region)
    frame = Frame(source, transform, deepcopy(evidence.region))
    if transform is not None:
        _frame_key(frame)
    return frame


def _frame_key(frame: Frame) -> tuple:
    transform = frame.transform
    _require(transform is not None and transform.unit in MM_PER_UNIT)
    _require(_finite(transform.mm_per_drawing_unit) and transform.mm_per_drawing_unit > 0)
    source = frame.source
    return (
        source.sha256, source.size_bytes, source.dxf_revision, source.source_kind, source.original_sha256,
        transform.unit, float(transform.mm_per_drawing_unit), _point(transform.origin_wcs), region_identity(frame.region),
    )


def _axis_key(axis: Axis) -> tuple[XY, XY]:
    a, b = sorted((_rounded_point(axis.a), _rounded_point(axis.b)))
    return a, b


def wall_candidate_id(frame: Frame, axis: Axis) -> str:
    return geometry_id("wall_candidate_", _frame_key(frame), _axis_key(axis))


def junction_id(frame: Frame, position_mm: XY) -> str:
    return geometry_id("junction_", _frame_key(frame), _rounded_point(position_mm))


def wall_gap_id(frame: Frame, ends: tuple[WallEnd, WallEnd]) -> str:
    return geometry_id("wall_gap_", _frame_key(frame), sorted((end.wall_id, end.end) for end in ends))


def opening_hypothesis_id(frame: Frame, kind: OpeningKind, axes: tuple[Axis, ...], support: Support) -> str:
    return geometry_id("opening_hypothesis_", _frame_key(frame), kind, sorted(set(support.record_ids)),
                       sorted(map(_axis_key, axes)))


def terminal_gap_id(frame: Frame, end: WallEnd, face_wall_id: str) -> str:
    return geometry_id("terminal_gap_", _frame_key(frame), end.wall_id, end.end, face_wall_id)


def gap_hypothesis_id(frame: Frame, gap_id: str) -> str:
    return geometry_id("gap_hypothesis_", _frame_key(frame), gap_id)


def merge_support(*groups: Support) -> Support:
    return Support(tuple(sorted({key for group in groups for key in group.record_ids})),
                   refs_union(*(group.source_refs for group in groups)))


def support_for(*rows: EvidenceRecord) -> Support:
    return Support(tuple(sorted({row.id for row in rows})), refs_union(*(row.source_refs for row in rows)))


def _unique[T](values: tuple[T, ...]) -> set[T]:
    keys = set(values)
    _require(len(keys) == len(values))
    return keys


def _covers(support: Support, *inputs: Support) -> None:
    keys = set(support.record_ids)
    _require(all(keys.issuperset(item.record_ids) for item in inputs))


def _reason(value: str | None) -> bool:
    return value is not None and re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", value) is not None


class _Validation:
    def __init__(self, evidence: NormalizedEvidence, budget: Budget):
        self.frame = frame_for(evidence)
        self.budget = budget
        budget.spend(len(evidence.records))
        self.records = {row.id: row for row in evidence.records}
        _require(len(self.records) == len(evidence.records))
        self.aperture_axes: dict[tuple[XY, XY], Axis] = {}

    def support(self, support: Support, *, required: bool = True) -> None:
        self.budget.spend(len(support.record_ids) + len(support.source_refs))
        keys = _unique(support.record_ids)
        _require((bool(keys) or not required) and keys <= self.records.keys())
        rows = [self.records[key] for key in sorted(keys)]
        self.budget.spend(sum(1 + len(row.duplicate_refs) for row in rows))
        expected = support_for(*rows).source_refs
        _require(len(support.source_refs) == len(expected) and refs_union(support.source_refs) == expected)

    def header(
        self, frame: Frame, decision: Decision, issues: tuple[GeometryIssue, ...], has_geometry: bool,
    ) -> None:
        if frame.source != self.frame.source:
            raise EngineError("ARTIFACT_MISMATCH")
        _require(frame == self.frame and decision in ("ok", "review_required"))
        self.budget.spend(len(issues))
        codes = {issue.code for issue in issues}
        if frame.transform is None:
            _require(not has_geometry and decision == "review_required" and "AMBIGUOUS_UNITS" in codes)
        if frame.region.status == "unresolved":
            _require(decision == "review_required" and "AMBIGUOUS_REGION" in codes)
        if any(issue.state == "unresolved" for issue in issues):
            _require(decision == "review_required")

    def issues(self, issues: tuple[GeometryIssue, ...], known_ids: set[str]) -> None:
        for issue in issues:
            _require(issue.state in ("unresolved", "unsupported") and _reason(issue.code))
            global_issue = issue.code in ("AMBIGUOUS_UNITS", "AMBIGUOUS_REGION", "EVIDENCE_SEARCH_LIMIT")
            self.support(issue.support, required=not global_issue)
            self.budget.spend(len(issue.candidate_ids))
            _require(_unique(issue.candidate_ids) <= known_ids)

    def promotions(self, promotions: tuple[Promotion, ...]) -> None:
        self.budget.spend(len(promotions))
        _unique(tuple(promotion.record_id for promotion in promotions))
        for promotion in promotions:
            self.support(promotion.support)
            _require(promotion.record_id in promotion.support.record_ids and promotion.role in ("wall", "door", "window"))
            row = self.records[promotion.record_id]
            _require(row.disposition == "unresolved" and row.reason in ("no_role_evidence", "uncorroborated_geometry"))

    def wall_evidence(self, data: WallEvidence) -> tuple[dict[str, WallCandidate], dict[str, WallGap]]:
        self.header(data.frame, data.decision, data.issues, bool(data.walls or data.gaps or data.junctions or data.promotions))
        self.budget.spend(len(data.walls) + len(data.junctions) + len(data.gaps))
        wall_ids = _unique(tuple(wall.id for wall in data.walls))
        joint_ids = _unique(tuple(joint.id for joint in data.junctions))
        gap_ids = _unique(tuple(gap.id for gap in data.gaps))
        walls = {wall.id: wall for wall in data.walls}
        unresolved_walls: set[str] = set()
        for wall in data.walls:
            validate_axis(wall.axis)
            _require(wall.id == wall_candidate_id(data.frame, wall.axis) and wall.state in ("supported", "incomplete"))
            self.support(wall.support)
            _require(len(wall.junction_ids) == 2)
            choices = (wall.thickness, *wall.competing_thicknesses)
            self.budget.spend(len(choices))
            for thickness in choices:
                value = thickness.value_mm
                if thickness.basis == "unknown":
                    _require(value is None and thickness is wall.thickness)
                else:
                    _require(thickness.basis in ("paired_faces", "footprint", "user_confirmed", "nominal")
                             and _finite(value) and value > 0)
                self.support(thickness.support, required=thickness.basis in ("paired_faces", "footprint"))
                _covers(wall.support, thickness.support)
            _unique(tuple(choice.value_mm for choice in choices))
            if not wall.host_eligible:
                unresolved_walls.add(wall.id)
        endpoints: dict[WallEnd, str] = {}
        for joint in data.junctions:
            _require(joint.id == junction_id(data.frame, joint.position_mm) and len(joint.incidents) >= 2)
            self.budget.spend(len(joint.incidents))
            for end in joint.incidents:
                _require(end not in endpoints and _wall_end(walls, end) == joint.position_mm)
                endpoints[end] = joint.id
        for wall in data.walls:
            _require(wall.junction_ids == (endpoints.get(WallEnd(wall.id, "a")), endpoints.get(WallEnd(wall.id, "b"))))
        for gap in data.gaps:
            validate_axis(gap.axis)
            _require(len(gap.ends) == 2)
            first, last = gap.ends
            _require(first.wall_id != last.wall_id and gap.id == wall_gap_id(data.frame, gap.ends))
            _require((_wall_end(walls, first), _wall_end(walls, last)) == (gap.axis.a, gap.axis.b))
            self.support(gap.support)
            _covers(gap.support, walls[first.wall_id].support, walls[last.wall_id].support)
        self.issues(data.issues, wall_ids | joint_ids | gap_ids)
        explained: set[str] = set()
        for issue in data.issues:
            if issue.state == "unresolved":
                affected = unresolved_walls.intersection(issue.candidate_ids)
                if affected:
                    _covers(issue.support, *(walls[key].support for key in affected))
                    explained.update(affected)
        _require(explained == unresolved_walls)
        self.promotions(data.promotions)
        return walls, {gap.id: gap for gap in data.gaps}

    def hypotheses(self, data: OpeningHypotheses) -> dict[str, OpeningHypothesis]:
        self.header(data.frame, data.decision, data.issues, bool(data.candidates))
        self.budget.spend(len(data.candidates))
        keys = _unique(tuple(candidate.id for candidate in data.candidates))
        for candidate in data.candidates:
            self.hypothesis(candidate)
            _require(candidate.gap_id is None and candidate.id == opening_hypothesis_id(
                data.frame, candidate.kind, candidate.axes, candidate.support,
            ))
        self.issues(data.issues, keys)
        return {candidate.id: candidate for candidate in data.candidates}

    def hypothesis(self, candidate: OpeningHypothesis) -> None:
        self.support(candidate.support)
        self.budget.spend(len(candidate.axes))
        _require(candidate.kind in ("door", "window", "opening") and bool(candidate.axes))
        for axis in candidate.axes:
            validate_axis(axis)
            previous = self.aperture_axes.setdefault(_axis_key(axis), axis)
            _require(previous == axis)
        _unique(candidate.axes)
        _require(set(candidate.terminal_axes) <= set(candidate.axes)
                 and (not candidate.terminal_axes or candidate.kind == "door"))


def _wall_end(walls: dict[str, WallCandidate], end: WallEnd) -> XY:
    _require(end.wall_id in walls and end.end in ("a", "b"))
    axis = walls[end.wall_id].axis
    return axis.a if end.end == "a" else axis.b


def validate_wall_evidence(evidence: NormalizedEvidence, walls: WallEvidence, budget: Budget) -> None:
    _Validation(evidence, budget).wall_evidence(walls)


def validate_opening_hypotheses(evidence: NormalizedEvidence, openings: OpeningHypotheses, budget: Budget) -> None:
    _Validation(evidence, budget).hypotheses(openings)


def validate_association_inputs(
    evidence: NormalizedEvidence, walls: WallEvidence, openings: OpeningHypotheses, budget: Budget,
) -> None:
    check = _Validation(evidence, budget)
    check.wall_evidence(walls)
    check.hypotheses(openings)


def _overlaps_projection(span: Axis, aperture: Axis, lo: float, hi: float) -> bool:
    start, end = span.interval(aperture)
    return max(lo, start) < min(hi, end)


def validate_opening_associations(
    evidence: NormalizedEvidence, wall_evidence: WallEvidence, openings: OpeningHypotheses,
    result: OpeningAssociations, budget: Budget,
) -> None:
    check = _Validation(evidence, budget)
    walls, gaps = check.wall_evidence(wall_evidence)
    hypotheses = check.hypotheses(openings)
    check.header(result.frame, result.decision, result.issues, bool(result.attachments or result.gap_hypotheses or result.promotions))
    budget.spend(len(result.gap_hypotheses) + len(result.attachments))
    for candidate in result.gap_hypotheses:
        check.hypothesis(candidate)
        _require(candidate.kind == "opening" and candidate.gap_id in gaps and candidate.id not in hypotheses)
        gap = gaps[candidate.gap_id]
        _require(candidate.id == gap_hypothesis_id(result.frame, gap.id) and candidate.axes == (gap.axis,))
        _covers(candidate.support, gap.support)
        hypotheses[candidate.id] = candidate
    _require(_unique(tuple(row.hypothesis_id for row in result.attachments)) == hypotheses.keys())
    eligible: dict[str, Support] = {wall.id: wall.support for wall in walls.values() if wall.host_eligible}
    eligible.update({gap.id: gap.support for gap in gaps.values() if all(walls[end.wall_id].host_eligible for end in gap.ends)})
    terminals = _terminal_gaps(result, walls, gaps, eligible, budget)
    hosts = {**gaps, **terminals}
    eligible.update({gap.id: gap.support for gap in terminals.values()})
    claimed = {row.gap_id for row in result.attachments if row.state == "gap_supported"}
    _require(claimed >= terminals.keys())
    for row in result.attachments:
        candidate = hypotheses[row.hypothesis_id]
        check.support(row.support)
        _covers(row.support, candidate.support)
        if row.state in ("attached", "gap_supported"):
            _require(candidate.gap_id is None and result.frame.region.status == "selected" and not row.competing_host_ids)
            _require(row.selected_axis in candidate.axes)
            if row.state == "attached":
                _require(row.wall_id in walls and row.wall_id in eligible and row.gap_id is None and row.interval_mm is not None)
                lo, hi = row.interval_mm
                span = walls[row.wall_id].axis
                _require(_finite(lo) and _finite(hi) and 0 <= lo < hi <= span.length
                         and _overlaps_projection(span, row.selected_axis, lo, hi))
                _covers(row.support, eligible[row.wall_id])
            else:
                _require(row.gap_id in hosts and row.gap_id in eligible and row.wall_id is None and row.interval_mm is None)
                _require(_reason(row.reason) and result.decision == "review_required")
                span = hosts[row.gap_id].axis
                _require(_overlaps_projection(span, row.selected_axis, 0, span.length))
                if row.gap_id in terminals and candidate.kind == "door":
                    _require(row.selected_axis in candidate.terminal_axes)
                _covers(row.support, eligible[row.gap_id])
        else:
            _require(row.state in ("unresolved", "unsupported") and _reason(row.reason))
            _require(row.wall_id is None and row.gap_id is None and row.interval_mm is None and row.selected_axis is None)
            if row.state == "unresolved":
                _require(result.decision == "review_required")
            if row.competing_host_ids:
                budget.spend(len(row.competing_host_ids))
                keys = _unique(row.competing_host_ids)
                _require(row.state == "unresolved" and len(keys) >= 2 and keys <= eligible.keys())
                _covers(row.support, *(eligible[key] for key in keys))
    check.issues(result.issues, set(hypotheses) | set(walls) | set(hosts) | {joint.id for joint in wall_evidence.junctions})
    check.promotions(result.promotions)


def _terminal_gaps(
    result: OpeningAssociations, walls: dict[str, WallCandidate], gaps: dict[str, WallGap],
    eligible: dict[str, Support], budget: Budget,
) -> dict[str, TerminalGap]:
    budget.spend(len(result.terminal_gaps))
    _unique(tuple(gap.id for gap in result.terminal_gaps))
    terminals = {}
    for gap in result.terminal_gaps:
        validate_axis(gap.axis)
        _require(gap.id == terminal_gap_id(result.frame, gap.end, gap.face_wall_id) and gap.id not in gaps)
        _require(gap.end.wall_id != gap.face_wall_id and {gap.end.wall_id, gap.face_wall_id} <= eligible.keys())
        tip = _wall_end(walls, gap.end)
        _require(tip in (gap.axis.a, gap.axis.b))
        far = gap.axis.b if tip == gap.axis.a else gap.axis.a
        source, face = walls[gap.end.wall_id].axis, walls[gap.face_wall_id].axis
        # The aperture continues its source wall and ends on the transverse wall's axis.
        _require(_finite(gap.station_mm) and 0 <= gap.station_mm <= face.length
                 and dist(face.at(gap.station_mm), far) <= 0.000001 and abs(source.across(far)) <= _TERMINAL_LINE_MM)
        _require(_finite(gap.clear_mm) and 0 < gap.clear_mm < gap.axis.length)
        _covers(gap.support, walls[gap.end.wall_id].support, walls[gap.face_wall_id].support)
        terminals[gap.id] = gap
    return terminals


def validate_elevation(value: VerticalEvidence, budget: Budget) -> None:
    budget.spend(len(value.refs))
    _require(bool(value.refs) and all(bool(ref["handle"].strip()) for ref in value.refs))
    if isinstance(value, UnknownElevation):
        _require(value.reason in ("source_is_planar", "no_elevation_data"))
        return
    _require(bool(value.datum.strip()) and _finite(value.bottom_mm) and _finite(value.top_mm)
             and value.bottom_mm < value.top_mm)
    if isinstance(value, UserConfirmedElevation):
        _require(bool(value.confirmation_id.strip()))


def clearance_mm(opening: VerticalEvidence, beam: VerticalEvidence, budget: Budget) -> float | None:
    """Return signed clearance when both elevations use the same explicit datum."""
    validate_elevation(opening, budget)
    validate_elevation(beam, budget)
    if isinstance(opening, UnknownElevation) or isinstance(beam, UnknownElevation) or opening.datum != beam.datum:
        return None
    clearance = beam.bottom_mm - opening.top_mm
    _require(_finite(clearance))
    return clearance
