"""Independent plan aperture evidence for CAD V3."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from math import atan2, cos, degrees, dist, hypot, radians, sin

from shapely import MultiPoint, Point, Polygon

from ..ingest.architecture import LINE_TYPES, named_roles
from ..ingest.metadata import insert_key
from ..ingest.normalization import EvidenceRecord, NormalizedEvidence
from .model import Axis, Budget, SpatialIndex, XY, cross, dot, rounded, vector
from .wall_opening_contract import (
    Frame, GeometryIssue, OpeningHypotheses, OpeningHypothesis, OpeningKind, Support,
    frame_for, merge_support, metric_axis, opening_hypothesis_id, support_for, validate_opening_hypotheses,
)
from .vision import NO_HINTS, Hints

_PROMOTABLE_REASONS = frozenset({"no_role_evidence", "uncorroborated_geometry"})
_EMPTY_SUPPORT = Support((), ())
_LEAF_FIT_MM = 35.0
_FRAME_FIT_MM = 45.0


def _eligible(row: EvidenceRecord) -> bool:
    return row.disposition == "accepted" or (
        row.disposition == "unresolved" and row.reason in _PROMOTABLE_REASONS
    )


def _transformed_swing(row: EvidenceRecord) -> bool:
    # The upstream circular-only role check leaves nonuniform ARC paths as
    # incompatible. A uniquely named door ARC can be evaluated in its full
    # affine frame without changing the original role/disposition.
    return (
        row.disposition == "unresolved" and row.reason == "incompatible_shape"
        and row.source["entityType"] == "ARC" and row.arc_center_mm is None
        and {signal.role for signal in row.semantic.signals} == {"door"}
        and row.details is not None and row.details.arc_center_wcs is not None
    )


def _named(row: EvidenceRecord, kind: str) -> bool:
    return (row.semantic.role == kind and not any(
        signal.origin == "geometry" for signal in row.semantic.signals
    )) or any(
        signal.role == kind and signal.origin in ("user", "effective_layer", "authored_layer", "insert_name")
        for signal in row.semantic.signals
    )


def _opening_issue(row: EvidenceRecord, code: str, *, unsupported: bool = False) -> GeometryIssue:
    return GeometryIssue("unsupported" if unsupported else "unresolved", code, support_for(row))


def _frame_issues(evidence: NormalizedEvidence) -> list[GeometryIssue]:
    return [
        GeometryIssue("unresolved", code, _EMPTY_SUPPORT)
        for code in ("AMBIGUOUS_UNITS", "AMBIGUOUS_REGION", "EVIDENCE_SEARCH_LIMIT")
        if (code == "AMBIGUOUS_UNITS" and evidence.transform is None)
        or (code == "AMBIGUOUS_REGION" and evidence.region.status == "unresolved")
        or (code == "EVIDENCE_SEARCH_LIMIT" and code in evidence.review_reasons)
    ]


def _ordered_issues(issues: list[GeometryIssue]) -> tuple[GeometryIssue, ...]:
    return tuple(sorted(issues, key=lambda issue: (issue.code, issue.support.record_ids, issue.candidate_ids)))


def _axis(a: XY, b: XY) -> Axis | None:
    # Canonicalize at the frozen identity precision before constructing axes.
    a, b = rounded(a), rounded(b)
    return metric_axis(a, b) if a != b else None


def _valid_width(axis: Axis, kind: OpeningKind) -> bool:
    return (450 <= axis.length <= 2600) if kind == "door" else (350 <= axis.length <= 4000)


def _different_authorship(left: EvidenceRecord, right: EvidenceRecord) -> bool:
    # Repeated INSERTs of the same primitive do not supply a second witness.
    return left.id != right.id and left.source["ref"]["handle"] != right.source["ref"]["handle"]


def _center(a: XY, b: XY) -> XY:
    return ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)


def _outline_axis(points: tuple[XY, ...], kind: OpeningKind) -> Axis | None:
    footprint = Polygon(points)
    if not footprint.is_valid or not footprint.area:
        return None
    a, b, c, d = tuple(footprint.minimum_rotated_rectangle.exterior.coords)[:4]
    if dist(a, b) < dist(b, c):
        a, b, c, d = b, c, d, a
    length, depth = dist(a, b), dist(b, c)
    if depth > min(350, length / 3) or footprint.area < length * depth * 0.65:
        return None
    axis = _axis(_center(a, d), _center(b, c))
    return axis if axis and _valid_width(axis, kind) else None


@dataclass(frozen=True, slots=True)
class _Stroke:
    row: EvidenceRecord
    axis: Axis


def _strokes(row: EvidenceRecord) -> list[_Stroke]:
    if row.source["entityType"] not in LINE_TYPES:
        return []
    strokes = []
    for path in row.paths_mm:
        points = path.points_mm
        pairs = zip(points, (*points[1:], points[0])) if path.closed else zip(points, points[1:])
        for a, b in pairs:
            if (axis := _axis(a, b)) and axis.length >= 8:
                strokes.append(_Stroke(row, axis))
    return strokes


def _radials(row: EvidenceRecord, evidence: NormalizedEvidence) -> tuple[XY, tuple[Axis, Axis]] | None:
    if len(row.paths_mm) != 1 or row.paths_mm[0].closed or not row.details or not row.details.authored_arc:
        return None
    arc = row.details.authored_arc
    sweep = (arc.end_angle_deg - arc.start_angle_deg) % 360
    if not 50 <= sweep <= 125:
        return None
    center = row.arc_center_mm
    if center is None and row.details.arc_center_wcs is not None and evidence.transform is not None:
        center = evidence.transform.to_mm(row.details.arc_center_wcs)
    points = row.paths_mm[0].points_mm
    if center is None or len(points) < 3:
        return None
    center = rounded(center)
    a, b = vector(center, points[0]), vector(center, points[-1])
    first, second = _axis(center, points[0]), _axis(center, points[-1])
    if not first or not second or not all(_valid_width(axis, "door") for axis in (first, second)):
        return None
    if abs(dot(first.direction, second.direction)) > 0.60 or max(first.length, second.length) > 2 * min(first.length, second.length):
        return None

    # Express each WCS sample in the two radial vectors' affine basis. An
    # ellipse from a nonuniform INSERT still traces the authored circular sweep
    # in this basis, including under reflection or a nested rotation.
    c, s = cos(radians(sweep)), sin(radians(sweep))
    det = cross(a, b)
    previous = -1.0
    for point in points:
        radial = vector(center, point)
        u, v = cross(radial, b) / det, cross(a, radial) / det
        x, y = u + v * c, v * s
        angle = degrees(atan2(y, x))
        if abs(hypot(x, y) - 1) > 0.06 or not previous - 0.1 <= angle <= sweep + 0.1:
            return None
        previous = angle
    return center, (first, second)


def _fit_stroke(axis: Axis, stroke: Axis, tolerance: float) -> bool:
    if abs(cross(axis.direction, stroke.direction)) > 0.085:
        return False
    lo, hi = axis.interval(stroke)
    return abs(lo) <= tolerance and abs(hi - axis.length) <= tolerance


def _lateral(axis: Axis, other: Axis) -> float:
    return max(abs(axis.across(other.a)), abs(axis.across(other.b)))


def _is_leaf(row: EvidenceRecord, axis: Axis, stroke: _Stroke) -> bool:
    same_block = bool(row.source["ref"]["insertPath"]) and (
        _block_instance(row, "door") == _block_instance(stroke.row, "door")
    )
    if same_block and _fit_stroke(axis, stroke.axis, 70):
        # Block symbols can draw a thick leaf whose stroke is offset from the
        # hinge but meets the swing at its latch end.
        offsets = [abs(axis.across(end)) for end in (stroke.axis.a, stroke.axis.b)]
        return min(offsets) <= _LEAF_FIT_MM and max(offsets) <= 100
    return _fit_stroke(axis, stroke.axis, _LEAF_FIT_MM) and _lateral(axis, stroke.axis) <= _LEAF_FIT_MM


def _segmented_radials(
    row: EvidenceRecord, strokes: list[_Stroke], index: SpatialIndex, budget: Budget,
) -> tuple[XY, tuple[Axis, Axis]] | None:
    points = row.paths_mm[0].points_mm
    pivots: set[XY] = set()
    for tip in (points[0], points[-1]):
        for i in index.nearby(Point(tip), _LEAF_FIT_MM):
            stroke = strokes[i]
            if (stroke.row.semantic.role not in (None, "door") or not _valid_width(stroke.axis, "door")
                or not _different_authorship(row, stroke.row)):
                continue
            for a, b in ((stroke.axis.a, stroke.axis.b), (stroke.axis.b, stroke.axis.a)):
                if dist(tip, a) <= _LEAF_FIT_MM:
                    pivots.add(b)
    fits = {}
    for pivot in sorted(pivots):
        first, last = _axis(pivot, points[0]), _axis(pivot, points[-1])
        if not first or not last or not all(_valid_width(axis, "door") for axis in (first, last)):
            continue
        start, stop = vector(pivot, points[0]), vector(pivot, points[-1])
        turn = degrees(atan2(cross(start, stop), dot(start, stop)))
        if not 50 <= abs(turn) <= 125:
            continue
        sign = 1 if turn > 0 else -1
        previous = -0.25
        error = 0.0
        radius = (first.length + last.length) / 2
        budget.spend(len(points))
        for point in points:
            radial = vector(pivot, point)
            angle = sign * degrees(atan2(cross(start, radial), dot(start, radial)))
            error = max(error, abs(hypot(*radial) - radius))
            if error > min(25, 0.035 * radius) or not previous - 0.25 <= angle <= abs(turn) + 0.25:
                break
            previous = angle
        else:
            fits[pivot] = (error, first, last)
    if not fits:
        return None
    pivot = min(fits, key=lambda point: (fits[point][0], point))
    if any(dist(pivot, other) > _LEAF_FIT_MM for other in fits):
        return None
    _, first, last = fits[pivot]
    return pivot, (first, last)


def _jamb(axis: Axis, stroke: Axis, end: XY) -> bool:
    return (
        35 <= stroke.length <= 600 and abs(dot(axis.direction, stroke.direction)) <= 0.18
        and stroke.geometry().distance(Point(end)) <= _FRAME_FIT_MM
    )


def _wall_witnesses(axis: Axis, strokes: list[_Stroke]) -> list[EvidenceRecord]:
    leading, trailing = [], []
    for stroke in strokes:
        if stroke.row.semantic.role != "wall" or abs(cross(axis.direction, stroke.axis.direction)) > 0.04:
            continue
        if _lateral(axis, stroke.axis) > 225:
            continue
        lo, hi = axis.interval(stroke.axis)
        if lo <= -150 and hi >= axis.length + 150:
            return [stroke.row]
        if abs(hi) <= 100 and lo <= -150:
            leading.append(stroke.row)
        if abs(lo - axis.length) <= 100 and hi >= axis.length + 150:
            trailing.append(stroke.row)
    return [*leading, *trailing] if leading and trailing else []


@dataclass(frozen=True, slots=True)
class _Swing:
    row: EvidenceRecord
    hinge: XY
    axes: tuple[Axis, Axis]
    support: Support
    closed_axis: Axis | None
    # A detector-corroborated swing offers both radials as terminal spans, because a wall
    # face can pass for a leaf; association keeps one only when exactly one of them fits.
    either_terminal: bool = False


def _swing(
    row: EvidenceRecord, evidence: NormalizedEvidence, strokes: list[_Stroke], index: SpatialIndex, budget: Budget,
    hints: Hints = NO_HINTS,
) -> tuple[_Swing | None, str | None]:
    radials = (_radials(row, evidence) if row.source["entityType"] == "ARC"
               else _segmented_radials(row, strokes, index, budget))
    if radials is None:
        return None, "UNSUPPORTED_SWING_GEOMETRY"
    hinge, axes = radials
    leaves: list[EvidenceRecord] = []
    frame: list[EvidenceRecord] = []
    context: list[EvidenceRecord] = []
    leaf_axes: set[Axis] = set()
    for axis in axes:
        near = [strokes[i] for i in index.nearby(axis.geometry(), 225)]
        details = [
            stroke for stroke in near
            if stroke.row.semantic.role in (None, "door") and _different_authorship(row, stroke.row)
        ]
        radial_leaves = [stroke.row for stroke in details if _is_leaf(row, axis, stroke)]
        if radial_leaves:
            leaf_axes.add(axis)
            leaves.extend(radial_leaves)
        jambs = [[stroke.row for stroke in details if _jamb(axis, stroke.axis, end)] for end in (axis.a, axis.b)]
        if all(jambs):
            frame.extend(jambs[0] + jambs[1])
        context.extend(_wall_witnesses(axis, near))

    # A nearby radial stroke and an independent architectural context are
    # required for a swing on an unnamed layer. Plumbing and furniture motifs
    # can contain arcs with the same sweep and radius as a door.
    named = _named(row, "door") or any(_named(leaf, "door") for leaf in leaves)
    # A confident detector door box around the whole swing and its hinge stands in
    # for the drafting corroboration. The arc itself remains the only support.
    seen = bool(hints) and hints.covering("door", MultiPoint([hinge, *row.paths_mm[0].points_mm])) is not None
    if (leaves and (named or context or frame)) or (named and frame) or seen:
        # A terminal continuation requires a distinct closed radial, backed by
        # a drawn leaf on the perpendicular radial. Either radial alone is ambiguous.
        closed = None
        if len(leaf_axes) == 1 and abs(dot(axes[0].direction, axes[1].direction)) <= sin(radians(15)):
            closed = next(axis for axis in axes if axis not in leaf_axes)
        either = seen and abs(dot(axes[0].direction, axes[1].direction)) <= sin(radians(15))
        return _Swing(row, hinge, axes, support_for(row, *leaves, *frame, *context), closed, either), None
    return None, "MISSING_SWING_CORROBORATION"


def _candidate(
    frame: Frame, kind: OpeningKind, axes: tuple[Axis, ...], support: Support, *, terminal_axes: tuple[Axis, ...] = (),
) -> OpeningHypothesis:
    axes = tuple(sorted(set(axes), key=lambda axis: (axis.a, axis.b)))
    return OpeningHypothesis(opening_hypothesis_id(frame, kind, axes, support), kind, axes, support,
                             terminal_axes=terminal_axes)


def _swing_candidates(frame: Frame, swings: list[_Swing], budget: Budget) -> list[OpeningHypothesis]:
    radials = [(i, tip, axis) for i, swing in enumerate(swings) for axis in swing.axes
               for tip in (axis.b if axis.a == swing.hinge else axis.a,)]
    points = [Point(tip) for _, tip, _ in radials]
    index = SpatialIndex(points, budget)
    pairs: dict[tuple[int, int], tuple[Axis, bool]] = {}
    for k, (i, tip, axis) in enumerate(radials):
        first = swings[i]
        for other in index.nearby(points[k], _FRAME_FIT_MM):
            j, other_tip, peer_axis = radials[other]
            second = swings[j]
            if j <= i or not _different_authorship(first.row, second.row) or dist(tip, other_tip) > _FRAME_FIT_MM:
                continue
            if abs(cross(axis.direction, peer_axis.direction)) > 0.06:
                continue
            assembly = _axis(first.hinge, second.hinge)
            if assembly and _valid_width(assembly, "door") and abs(
                assembly.length - axis.length - peer_axis.length
            ) <= _FRAME_FIT_MM:
                pairs[i, j] = assembly, axis == first.closed_axis and peer_axis == second.closed_axis
    counts = Counter(i for pair in pairs for i in pair)
    unique_pairs = {pair: value for pair, value in pairs.items() if all(counts[i] == 1 for i in pair)}
    paired = {i for pair in unique_pairs for i in pair}
    result = [
        _candidate(frame, "door", (axis,), merge_support(swings[i].support, swings[j].support),
                   terminal_axes=(axis,) if closed else ())
        for (i, j), (axis, closed) in sorted(unique_pairs.items())
    ]
    result.extend(_candidate(frame, "door", swing.axes, swing.support,
                             terminal_axes=swing.axes if swing.either_terminal
                             else (swing.closed_axis,) if swing.closed_axis else ())
                  for i, swing in enumerate(swings)
                  if i not in paired)
    return result


def _block_instance(row: EvidenceRecord, kind: str) -> tuple:
    path = row.source["ref"]["insertPath"]
    named = [i for i, step in enumerate(path) if kind in named_roles(step["block"])]
    return insert_key(path[:named[-1] + 1]) if named else insert_key(path)


def _sliding(row: EvidenceRecord) -> bool:
    names = (row.source["effectiveLayer"], row.source["authoredLayer"],
             *(step["block"] for step in row.source["ref"]["insertPath"]))
    return any(set(name.casefold().replace("-", " ").replace("_", " ").split())
               & {"slide", "slider", "sliding", "corredera", "correderas", "coulissante"} for name in names)


def _rail_relation(a: _Stroke, b: _Stroke, kind: OpeningKind, sliding: bool) -> bool:
    if not _different_authorship(a.row, b.row) or abs(cross(a.axis.direction, b.axis.direction)) > 0.035:
        return False
    first, last = (a.axis.across(b.axis.a), a.axis.across(b.axis.b))
    if first * last <= 0 or not 3 <= min(abs(first), abs(last)) <= max(abs(first), abs(last)) <= 300:
        return False
    if kind == "window" or not sliding:
        return _fit_stroke(a.axis, b.axis, _FRAME_FIT_MM)
    lo, hi = a.axis.interval(b.axis)
    overlap = min(a.axis.length, hi) - max(0, lo)
    return overlap >= 35 and max(a.axis.length, hi) - min(0, lo) <= 2600


def _rail_axis(group: list[_Stroke]) -> Axis | None:
    base = max(group, key=lambda stroke: (stroke.axis.length, stroke.axis.a, stroke.axis.b)).axis
    endpoints = [point for stroke in group for point in (stroke.axis.a, stroke.axis.b)]
    lateral = [base.across(point) for point in endpoints]
    station = [base.along(point) for point in endpoints]
    middle = (min(lateral) + max(lateral)) / 2
    return _axis(base.at(min(station), middle), base.at(max(station), middle))


def _frame_candidates(
    frame: Frame, rows: list[EvidenceRecord], strokes: list[_Stroke], index: SpatialIndex,
    used: set[str], budget: Budget, issues: list[GeometryIssue],
) -> list[OpeningHypothesis]:
    result: list[OpeningHypothesis] = []
    for row in rows:
        kind = row.semantic.role
        if kind not in ("door", "window") or row.id in used or not _eligible(row):
            continue
        for path in row.paths_mm[:1]:
            if path.closed and (axis := _outline_axis(path.points_mm, kind)):
                center_strokes = [
                    peer.row for i in index.nearby(axis.geometry(), 4)
                    if (peer := strokes[i]).row.semantic.role == kind and peer.row.id not in used
                    and len(peer.row.paths_mm) == 1 and len(peer.row.paths_mm[0].points_mm) == 2
                    and _different_authorship(row, peer.row) and _fit_stroke(axis, peer.axis, 4)
                ] if kind == "window" else []
                result.append(_candidate(frame, kind, (axis,), support_for(row, *center_strokes)))
                used.add(row.id)
                used.update(peer.id for peer in center_strokes)

    for kind in ("door", "window"):
        # Only named aperture strokes can seed a frame. Anonymous short
        # parallel strokes, even if very clean, supply no classification.
        for stroke in strokes:
            row, axis = stroke.row, stroke.axis
            if row.semantic.role != kind or row.id in used or not _valid_width(axis, kind):
                continue
            near = [
                strokes[i] for i in index.nearby(axis.geometry(), 300)
                if strokes[i].row.id not in used and strokes[i].row.semantic.role in (None, kind)
                and _different_authorship(row, strokes[i].row)
            ]
            jambs = [[peer.row for peer in near if _jamb(axis, peer.axis, end)] for end in (axis.a, axis.b)]
            both_jambs = bool(jambs[0] and jambs[1]) and (
                len({peer.source["ref"]["handle"] for peer in jambs[0] + jambs[1]}) > 1
            )
            sliding = kind == "door" and _sliding(row)
            block = _block_instance(row, kind)
            rails = [
                peer for peer in near if _valid_width(peer.axis, kind)
                and (peer.row.semantic.role == kind or both_jambs or (block and block == _block_instance(peer.row, kind)))
                and _rail_relation(stroke, peer, kind, sliding)
            ]
            if kind == "door" and not sliding:
                # A namesake door line may depict a leaf by itself.
                rails = []
            group = [stroke]
            for rail in rails:
                budget.spend(len(group))
                if all(_rail_relation(member, rail, kind, sliding) for member in group):
                    group.append(rail)
            # Retain ambiguous named assemblies for review instead of picking
            # one of several incompatible rails by record order.
            if len(group) != len(rails) + 1:
                issues.append(GeometryIssue("unresolved", "COMPETING_FRAME_STROKES",
                                            support_for(row, *(peer.row for peer in rails))))
                used.update(peer.row.id for peer in (stroke, *rails))
                continue
            if len(group) == 1 and not both_jambs:
                continue
            aperture = _rail_axis(group) if len(group) > 1 else axis
            if aperture and _valid_width(aperture, kind):
                witnesses = [peer.row for peer in group] + (jambs[0] + jambs[1] if both_jambs else [])
                result.append(_candidate(frame, kind, (aperture,), support_for(*witnesses)))
                used.update(peer.id for peer in witnesses)
    return result


def _unnamed_windows(
    frame: Frame, strokes: list[_Stroke], index: SpatialIndex, used: set[str], budget: Budget,
) -> list[OpeningHypothesis]:
    result = []
    for seed in strokes:
        row, axis = seed.row, seed.axis
        if row.id in used or row.semantic.role is not None or not _valid_width(axis, "window"):
            continue
        nearby = [strokes[i] for i in index.nearby(axis.geometry(), 300)]
        walls = _wall_witnesses(axis, nearby)
        if not walls:
            continue
        unnamed = [peer for peer in nearby if peer.row.semantic.role is None and peer.row.id not in used
                   and _different_authorship(row, peer.row)]
        rails = [peer for peer in unnamed if _rail_relation(seed, peer, "window", False)]
        if len(rails) < 2:
            continue
        group = [seed]
        for rail in rails:
            budget.spend(len(group))
            if all(_rail_relation(member, rail, "window", False) for member in group):
                group.append(rail)
        if len(group) != len(rails) + 1:
            continue
        # Three independent rails, caps at both ends and adjacent wall
        # evidence distinguish anonymous glazing from an isolated rail pair.
        aperture = _rail_axis(group)
        if aperture is None or not _valid_width(aperture, "window"):
            continue
        jambs = [[peer.row for peer in unnamed if _jamb(aperture, peer.axis, end)]
                 for end in (aperture.a, aperture.b)]
        if not all(jambs) or len({peer.source["ref"]["handle"] for peer in jambs[0] + jambs[1]}) < 2:
            continue
        witnesses = [member.row for member in group] + jambs[0] + jambs[1]
        result.append(_candidate(frame, "window", (aperture,), support_for(*witnesses, *walls)))
        used.update(witness.id for witness in witnesses)
    return result


def _fuse_coincident(frame: Frame, candidates: list[OpeningHypothesis], budget: Budget) -> tuple[OpeningHypothesis, ...]:
    # Fitting and projection can converge exactly on the same physical axis,
    # for example overlaid window frames. Alternative swing axes are part of
    # the identity and remain available for association.
    groups: dict[tuple[OpeningKind, tuple[Axis, ...]], list[OpeningHypothesis]] = defaultdict(list)
    budget.spend(len(candidates))
    for candidate in candidates:
        groups[candidate.kind, candidate.axes].append(candidate)
    return tuple(sorted(
        (_candidate(frame, kind, axes, merge_support(*(row.support for row in rows)),
                    terminal_axes=tuple(axis for axis in axes if all(axis in row.terminal_axes for row in rows)))
         for (kind, axes), rows in groups.items()),
        key=lambda candidate: candidate.id,
    ))


def detect_openings(evidence: NormalizedEvidence, budget: Budget, hints: Hints = NO_HINTS) -> OpeningHypotheses:
    """Produce independent V3 door and window hypotheses in local millimetres."""
    frame = frame_for(evidence)
    issues = _frame_issues(evidence)
    candidates: tuple[OpeningHypothesis, ...] = ()
    if frame.transform is not None:
        budget.spend(len(evidence.records))
        rows = sorted(evidence.records, key=lambda row: row.id)
        eligible = [row for row in rows if (_eligible(row) or _transformed_swing(row))
                    and row.semantic.role in (None, "wall", "door", "window")]
        budget.spend(sum(len(path.points_mm) for row in eligible for path in row.paths_mm))
        strokes = [stroke for row in eligible for stroke in _strokes(row)]
        index = SpatialIndex([stroke.axis.geometry() for stroke in strokes], budget)
        swings = []
        accounted: set[str] = set()
        for row in eligible:
            entity_type = row.source["entityType"]
            segmented = (
                entity_type in ("LWPOLYLINE", "POLYLINE") and row.semantic.role == "door"
                and len(row.paths_mm) == 1 and not row.paths_mm[0].closed and len(row.paths_mm[0].points_mm) >= 5
            )
            if (entity_type != "ARC" and not segmented) or row.semantic.role not in (None, "door"):
                continue
            swing, problem = _swing(row, evidence, strokes, index, budget, hints)
            if segmented and swing is None:
                # Keep other line-based interpretations available. If none
                # fits, the named polyline gets an incomplete-assembly issue.
                continue
            if swing:
                swings.append(swing)
            elif problem and (_named(row, "door") or problem == "MISSING_SWING_CORROBORATION"):
                issues.append(_opening_issue(row, problem, unsupported=problem == "UNSUPPORTED_SWING_GEOMETRY"))
            accounted.add(row.id)
        used = {record for swing in swings for record in swing.support.record_ids}
        found = _swing_candidates(frame, swings, budget)
        found.extend(_frame_candidates(frame, eligible, strokes, index, used, budget, issues))
        found.extend(_unnamed_windows(frame, strokes, index, used, budget))
        for row in rows:
            if row.id in accounted or row.id in used or not any(_named(row, kind) for kind in ("door", "window")):
                continue
            if row.disposition in ("accepted", "unresolved"):
                if row.reason in ("conflicting_roles", "region_boundary"):
                    issues.append(_opening_issue(row, row.reason.upper()))
                elif row.source["entityType"] == "ARC" and _named(row, "door"):
                    issues.append(_opening_issue(row, "UNSUPPORTED_SWING_GEOMETRY", unsupported=True))
                elif row.source["entityType"] in LINE_TYPES or row.source["kind"] == "hatch":
                    code = "INCOMPLETE_OPENING_ASSEMBLY" if _eligible(row) else row.reason.upper()
                    issues.append(_opening_issue(row, code))
                else:
                    issues.append(_opening_issue(row, "UNSUPPORTED_OPENING_GEOMETRY", unsupported=True))
            elif row.disposition == "rejected":
                issues.append(_opening_issue(row, "UNSUPPORTED_OPENING_GEOMETRY", unsupported=True))
        candidates = _fuse_coincident(frame, found, budget)

    result = OpeningHypotheses(frame, "review_required" if issues else "ok", candidates, _ordered_issues(issues))
    validate_opening_hypotheses(evidence, result, budget)
    return result
