"""Evidence fitting for the local CAD V3 wall producer."""

from collections import defaultdict
from collections.abc import Callable, Iterator
from dataclasses import dataclass, replace
from math import dist, isfinite
from typing import Literal

from shapely import Point

from ..ingest.normalization import EvidenceRecord, MetricPath, NormalizedEvidence
from .classification import Feature, tokens
from .model import (
    DEFAULT_WALL_THICKNESS, MAX_WALL_THICKNESS, MIN_WALL_THICKNESS, PARALLEL_SINE, SNAP,
    THICKNESS_TOLERANCE, Axis, Budget, SpatialIndex, XY, cross, dot, rounded, vector,
)
from .wall_opening_contract import (
    Frame, GeometryIssue, Junction, Promotion, Support, Thickness, ThicknessBasis, WallCandidate,
    WallEnd, WallEvidence, WallGap, frame_for, junction_id, merge_support, metric_axis, support_for,
    validate_wall_evidence, wall_candidate_id, wall_gap_id,
)
from .walls import footprint_axis

EMPTY = Support((), ())
MIN_SPAN = 20.0
MIN_FACE_OVERLAP = 100.0
MIN_APERTURE = 450.0
MAX_APERTURE = 1800.0
GAP_SEARCH = 4000.0
CENTERLINE_TOKENS = {"CENTERLINE", "CENTRELINE", "CLINE"}
CURVE_TYPES = {"ARC", "CIRCLE", "ELLIPSE", "SPLINE"}
PROMOTABLE = {"no_role_evidence", "uncorroborated_geometry"}


@dataclass(frozen=True, slots=True)
class Stroke:
    axis: Axis
    rows: frozenset[str]


@dataclass(frozen=True, slots=True)
class Width:
    mm: float
    basis: ThicknessBasis
    rows: frozenset[str]


@dataclass(frozen=True, slots=True)
class Span:
    axis: Axis
    rows: frozenset[str]
    widths: tuple[Width, ...] = ()
    issue: str | None = None


@dataclass(frozen=True, slots=True)
class Pair:
    first: int
    second: int
    intervals: tuple[tuple[float, float], tuple[float, float]]
    span: Span
    score: float


def _axis(a: XY, b: XY) -> Axis | None:
    a, b = rounded(a), rounded(b)
    return metric_axis(a, b) if dist(a, b) >= MIN_SPAN else None


def _parallel(a: Axis, b: Axis) -> bool:
    return abs(cross(a.direction, b.direction)) <= PARALLEL_SINE


def _offset_at(axis: Axis, other: Axis, station: float) -> float:
    """Intersect the other line with the cross-section normal to the reference line."""
    along = (station - axis.along(other.a)) / dot(axis.direction, other.direction)
    return axis.across(other.at(along))


def _overlap(first: tuple[float, float], second: tuple[float, float]) -> float:
    return min(first[1], second[1]) - max(first[0], second[0])


def _same_line(reference: Axis, other: Axis, margin: float = SNAP) -> bool:
    return _parallel(reference, other) and max(abs(reference.across(p)) for p in (other.a, other.b)) <= margin


def _span_order(span: Span | Stroke) -> tuple:
    return -span.axis.length, span.axis.a, span.axis.b, tuple(sorted(span.rows))


def _path_edges(path: MetricPath) -> list[tuple[XY, XY]]:
    vertices = path.points_mm
    following = (*vertices[1:], vertices[0]) if vertices and path.closed else vertices[1:]
    return [(a, b) for a, b in zip(vertices, following) if a != b]


def _sampled_curve(edges: list[tuple[XY, XY]], closed: bool) -> bool:
    """Find a sustained shallow turn in a flattened path with no authored curve flags."""
    if len(edges) < 4:
        return False
    sequence = edges + edges[:3] if closed else edges
    sign = streak = 0
    for first, second in zip(sequence, sequence[1:]):
        u, v = vector(*first), vector(*second)
        sine = cross(u, v) / (dist(*first) * dist(*second))
        direction = (1 if sine > 0 else -1) if dot(u, v) > 0 and 1e-7 < abs(sine) <= 0.5 else 0
        streak = (streak + 1 if direction == sign else 1) if direction else 0
        sign = direction
        if streak >= 3:
            return True
    return False


def _strokes(row: EvidenceRecord, budget: Budget) -> tuple[list[Stroke], str | None]:
    if row.source["entityType"] in CURVE_TYPES or row.arc_center_mm is not None:
        return [], "UNSUPPORTED_CURVED_WALL"
    strokes = []
    for path in row.paths_mm:
        budget.spend(len(path.points_mm))
        if not all(isfinite(coord) for point in path.points_mm for coord in point):
            return [], "UNSUPPORTED_WALL_GEOMETRY"
        edges = _path_edges(path)
        if _sampled_curve(edges, path.closed):
            return [], "UNSUPPORTED_CURVED_WALL"
        for a, b in edges:
            if (axis := _axis(a, b)) is not None:
                strokes.append(Stroke(axis, frozenset((row.id,))))
    return strokes, None if strokes else "UNSUPPORTED_WALL_GEOMETRY"


def _centerline(row: EvidenceRecord) -> bool:
    source = row.source
    labels = [source["authoredLayer"], source["effectiveLayer"]]
    labels.extend(step["block"] for step in source["ref"]["insertPath"])
    return any(tokens(label) & CENTERLINE_TOKENS for label in labels)


def _footprint(row: EvidenceRecord) -> Span | None:
    if len(row.paths_mm) != 1:
        return None
    path = row.paths_mm[0]
    refs = frozenset((row.id,))
    feature = Feature(row.id, "wall", row.source["ref"], row.source["entityType"], path.points_mm, path.closed)
    run = footprint_axis(feature)
    if run and (axis := _axis(run.axis.a, run.axis.b)):
        return Span(axis, refs, (Width(run.thickness, "footprint", refs),))
    return None


def _line_groups(
    spans: list[Stroke] | list[Span], budget: Budget, *, join: float = SNAP,
    anchor_margin: float = SNAP,
) -> Iterator[tuple[Axis, list[int]]]:
    """Grow connected projected intervals while fitting every member to a fixed reference."""
    lines = [span.axis.geometry() for span in spans]
    index = SpatialIndex(lines, budget)
    assigned = set()
    for i, span in enumerate(spans):
        if i in assigned:
            continue
        ref = span.axis
        members = [i]
        assigned.add(i)
        for j in members:
            near = index.nearby(lines[j], join + 2 * anchor_margin)
            for k in near:
                if k in assigned:
                    continue
                other = spans[k].axis
                overlap = _overlap(ref.interval(spans[j].axis), ref.interval(other))
                if overlap >= -join and _same_line(ref, other, anchor_margin):
                    assigned.add(k)
                    members.append(k)
        yield ref, members


def _merge_face_strokes(strokes: list[Stroke], budget: Budget) -> list[Stroke]:
    strokes.sort(key=_span_order)
    merged = []
    # Overlapping strokes share one fitting reference. Separate face fragments are
    # kept distinct so a missing face or opening can still be diagnosed.
    for axis, group in _line_groups(strokes, budget, join=0):
        lo, hi = 0.0, axis.length
        rows = set()
        for i in group:
            start, end = axis.interval(strokes[i].axis)
            lo, hi = min(lo, start), max(hi, end)
            rows.update(strokes[i].rows)
        merged.append(Stroke(metric_axis(rounded(axis.at(lo)), rounded(axis.at(hi))), frozenset(rows)))
    return sorted(merged, key=_span_order)


def _fit_pair(first: Stroke, second: Stroke, i: int, j: int, *, allow_capped_short: bool = False) -> Pair | None:
    a, b = first.axis, second.axis
    if not _parallel(a, b):
        return None
    start, end = a.interval(b)
    lo, hi = max(0.0, start), min(a.length, end)
    overlap = hi - lo
    if overlap < max(MIN_FACE_OVERLAP, 0.65 * min(a.length, b.length)):
        return None
    left, right = _offset_at(a, b, lo), _offset_at(a, b, hi)
    width = abs((left + right) / 2)
    if not MIN_WALL_THICKNESS <= width <= MAX_WALL_THICKNESS or abs(left - right) > SNAP:
        return None
    if overlap < 1.2 * width and not allow_capped_short:
        return None
    center = _axis(a.at(lo, left / 2), a.at(hi, right / 2))
    if center is None:
        return None
    intervals = (lo, hi), b.interval(center)
    rows = first.rows | second.rows
    aligned = (abs(start) <= SNAP) + (abs(end - a.length) <= SNAP)
    score = 0.5 * overlap / min(a.length, b.length) + 0.3 * overlap / max(a.length, b.length) + 0.1 * aligned
    return Pair(i, j, intervals, Span(center, rows, (Width(width, "paired_faces", rows),)), score)


def _end_cap(stroke: Axis, span: Span) -> bool:
    axis = span.axis
    half = span.widths[0].mm / 2
    begin, end = axis.interval(stroke)
    if max(abs(begin), abs(end)) > SNAP and max(abs(begin - axis.length), abs(end - axis.length)) > SNAP:
        return False
    sides = sorted((axis.across(stroke.a), axis.across(stroke.b)))
    return abs(sides[0] + half) <= SNAP and abs(sides[1] - half) <= SNAP


def _pair_options(faces: list[Stroke], open_face_rows: set[str], budget: Budget) -> list[Pair]:
    lines = [face.axis.geometry() for face in faces]
    index = SpatialIndex(lines, budget)
    options = []
    for i, face in enumerate(faces):
        for j in index.nearby(lines[i], MAX_WALL_THICKNESS + SNAP):
            if j <= i:
                continue
            allow_short = face.rows <= open_face_rows and faces[j].rows <= open_face_rows
            if (pair := _fit_pair(face, faces[j], i, j, allow_capped_short=allow_short)) is None:
                continue
            center = pair.span.axis
            width = pair.span.widths[0].mm
            caps = set()
            for k in index.nearby(center.geometry(), width / 2 + SNAP):
                if k in (i, j):
                    continue
                other = faces[k].axis
                if _parallel(center, other):
                    lo, hi = center.interval(other)
                    if (max(abs(center.across(p)) for p in (other.a, other.b)) < width / 2 - SNAP
                            and _overlap((lo, hi), (0.0, center.length)) >= 0.65 * center.length):
                        break  # An intervening face invalidates the outer pair.
                elif _end_cap(other, pair.span):
                    station = center.along(other.a)
                    caps.add(station >= center.length / 2)
            else:
                # Very short paired fragments are common at both sides of a
                # door jamb. A transverse cap must corroborate the thickness.
                if center.length >= 1.2 * width or caps:
                    options.append(replace(pair, score=pair.score + 0.15 * len(caps)))
    return sorted(options, key=lambda pair: (-pair.score, *_span_order(pair.span), pair.first, pair.second))


def _choose_pairs(
    options: list[Pair], budget: Budget,
) -> tuple[list[Span], dict[int, list[tuple[float, float]]]]:
    by_face = defaultdict(list)
    for i, pair in enumerate(options):
        for face, interval in zip((pair.first, pair.second), pair.intervals):
            by_face[face].append((i, interval))
    usage = defaultdict(list)
    included = []
    contested = set()
    for i, pair in enumerate(options):
        budget.spend()
        faces = tuple(zip((pair.first, pair.second), pair.intervals))
        budget.spend(sum(len(usage[face]) for face, _ in faces))
        if i not in contested and any(
            _overlap(interval, used) > SNAP for face, interval in faces for used in usage[face]
        ):
            continue
        rivals = set()
        for face, interval in faces:
            for j, other_interval in by_face[face]:
                budget.spend()
                if j <= i:
                    continue
                if pair.score - options[j].score > 0.08:
                    break
                if _overlap(interval, other_interval) > max(SNAP, 0.25 * min(
                    interval[1] - interval[0], other_interval[1] - other_interval[0],
                )):
                    rivals.add(j)
        if rivals or i in contested:
            contested.update(rivals)
            included.append(replace(pair.span, issue="COMPETING_FACE_PAIRS"))
        else:
            included.append(pair.span)
        for face, interval in faces:
            usage[face].append(interval)
    return included, usage


def _authored_groups(rows: frozenset[str], records: dict[str, EvidenceRecord]) -> set[tuple[str, str]]:
    groups = set()
    for record_id in rows:
        for ref in records[record_id].source_refs:
            groups.add(("entity", ref["handle"]))
            groups.update(("block", step["block"].casefold()) for step in ref["insertPath"])
    return groups


def _promote(
    faces: list[Stroke], pending: list[Stroke], spans: list[Span], usage: dict[int, list[tuple[float, float]]],
    records: dict[str, EvidenceRecord], budget: Budget,
) -> list[tuple[str, Span, frozenset[str]]]:
    """Use a free accepted face and a separate accepted transverse wall as witnesses."""
    face_index = SpatialIndex([face.axis.geometry() for face in faces], budget)
    walls = [span for span in spans if span.issue is None and span.widths]
    wall_index = SpatialIndex([span.axis.geometry() for span in walls], budget)
    options = []
    for stroke in pending:
        candidates = []
        for i in face_index.nearby(stroke.axis.geometry(), MAX_WALL_THICKNESS):
            face = faces[i]
            pair = _fit_pair(face, stroke, i, -1)
            if pair is None or pair.span.axis.length < max(500, 0.7 * max(face.axis.length, stroke.axis.length)):
                continue
            candidates.append(pair)
        if len(candidates) != 1:
            continue
        pair = candidates[0]
        face = faces[pair.first]
        interval = pair.intervals[0]
        budget.spend(len(usage[pair.first]))
        if any(_overlap(interval, used) > SNAP for used in usage[pair.first]):
            continue
        group_rows = stroke.rows | face.rows
        budget.spend(len(group_rows))
        original, = stroke.rows
        if _authored_groups(stroke.rows, records) & _authored_groups(face.rows, records):
            continue
        authored = _authored_groups(group_rows, records)
        axis = pair.span.axis
        witnesses = set()
        for j in wall_index.nearby(axis.geometry(), MAX_WALL_THICKNESS):
            wall = walls[j]
            if abs(cross(axis.direction, wall.axis.direction)) < 0.25:
                continue
            stations = axis.intersection(wall.axis)
            if stations is None:
                continue
            a, b = stations
            if min(abs(a), abs(a - axis.length)) > wall.widths[0].mm / 2 + SNAP:
                continue
            if not -SNAP <= b <= wall.axis.length + SNAP:
                continue
            budget.spend(len(wall.rows))
            if authored.isdisjoint(_authored_groups(wall.rows, records)):
                witnesses.update(wall.rows)
        if witnesses:
            options.append((original, pair, frozenset(witnesses)))
    by_face = defaultdict(list)
    for i, (_, pair, _) in enumerate(options):
        by_face[pair.first].append(i)
    promoted = []
    for i, (original, pair, witnesses) in enumerate(options):
        rivals = by_face[pair.first]
        budget.spend(len(rivals))
        if any(j != i and _overlap(pair.intervals[0], options[j][1].intervals[0]) > SNAP for j in rivals):
            continue
        usage[pair.first].append(pair.intervals[0])
        promoted.append((original, pair.span, witnesses))
    return promoted


def _residuals(
    faces: list[Stroke], spans: list[Span], usage: dict[int, list[tuple[float, float]]], budget: Budget,
) -> list[Span]:
    index = SpatialIndex([span.axis.geometry() for span in spans], budget)
    residuals = []
    extra_support: dict[int, set[str]] = defaultdict(set)
    for i, face in enumerate(faces):
        axis = face.axis
        covered = usage[i]
        if not covered:
            matches = []
            for j in index.nearby(axis.geometry(), MAX_WALL_THICKNESS / 2 + SNAP):
                span = spans[j]
                if span.issue is not None or not span.widths or span.widths[0].basis == "nominal":
                    continue
                if _end_cap(axis, span):
                    matches.append(j)
                elif span.widths[0].basis == "footprint" and _parallel(span.axis, axis):
                    span_axis = span.axis
                    half = span.widths[0].mm / 2
                    off = [span_axis.across(p) for p in (axis.a, axis.b)]
                    start, end = span_axis.interval(axis)
                    if (start >= -SNAP and end <= span_axis.length + SNAP and off[0] * off[1] > 0
                            and all(abs(abs(value) - half) <= SNAP for value in off)):
                        matches.append(j)
            if len(matches) == 1:
                j, = matches
                budget.spend(len(face.rows))
                extra_support[j].update(face.rows)
                continue
        end = 0.0
        for lo, hi in sorted((*covered, (axis.length, axis.length))):
            if lo - end >= MIN_SPAN and (fragment := _axis(axis.at(end), axis.at(lo))):
                residuals.append(Span(fragment, face.rows, issue="MISSING_WALL_FACE"))
            end = max(end, hi)
    for j, rows in extra_support.items():
        budget.spend(len(spans[j].rows))
        spans[j] = replace(spans[j], rows=spans[j].rows | rows)
    return residuals


def _single_stroke_outline(faces: list[Stroke], budget: Budget) -> bool:
    """Recognize a simple authored perimeter as a provisional centerline interpretation."""
    if len(faces) < 3 or any(face.axis.length < 600 for face in faces):
        return False
    degrees = defaultdict(int)
    lines = [face.axis.geometry() for face in faces]
    index = SpatialIndex(lines, budget)
    for i, face in enumerate(faces):
        a = face.axis
        degrees[a.a] += 1
        degrees[a.b] += 1
        for j in index.nearby(lines[i], SNAP):
            if j <= i:
                continue
            b = faces[j].axis
            overlap = _overlap(a.interval(a), a.interval(b))
            if _same_line(a, b) and overlap > SNAP:
                return False
            if lines[i].intersects(lines[j]) and not {a.a, a.b}.intersection((b.a, b.b)):
                return False
    return all(degree == 2 for degree in degrees.values())


def _widths(spans: list[Span]) -> tuple[Width, ...]:
    rank = {"paired_faces": 0, "footprint": 1, "user_confirmed": 2, "nominal": 3, "unknown": 4}
    measured = sorted(
        (width for span in spans for width in span.widths), key=lambda value: (value.mm, rank[value.basis]),
    )
    if any(width.basis != "nominal" for width in measured):
        measured = [width for width in measured if width.basis != "nominal"]
    clusters: list[list[Width]] = []
    for width in measured:
        if not clusters or width.mm - clusters[-1][0].mm > THICKNESS_TOLERANCE:
            clusters.append([])
        clusters[-1].append(width)
    output = []
    for cluster in clusters:
        first = min(cluster, key=lambda width: (rank[width.basis], width.mm))
        output.append(replace(first, rows=frozenset().union(*(width.rows for width in cluster))))
    return tuple(output)


def _combine(axis: Axis, members: list[Span]) -> Span:
    credible = [span for span in members if span.widths]
    assessed = credible or members
    widths = _widths(assessed)
    # A missing side is superseded wherever both faces or explicit axes exist.
    reasons = {span.issue for span in assessed} - {None}
    if any(span.issue is None and span.widths and span.widths[0].basis in ("paired_faces", "footprint")
           for span in assessed):
        reasons.discard("CENTERLINE_INTERPRETATION_UNCONFIRMED")
    issue = "CONFLICTING_WALL_THICKNESS" if len(widths) > 1 else min(reasons, default=None)
    return Span(axis, frozenset().union(*(span.rows for span in members)), widths, issue)


def _compatible(left: Span, right: Span) -> bool:
    return (
        left.issue == right.issue and len(left.widths) == len(right.widths)
        and all(x.basis == y.basis and abs(x.mm - y.mm) <= THICKNESS_TOLERANCE
                for x, y in zip(left.widths, right.widths))
    )


def _reconcile(spans: list[Span], budget: Budget) -> list[Span]:
    spans.sort(key=_span_order)
    output = []
    for line, indices in _line_groups(spans, budget):
        events = defaultdict(lambda: ([], []))
        for i in indices:
            lo, hi = map(lambda n: round(n, 6), line.interval(spans[i].axis))
            events[lo][0].append(i)
            events[hi][1].append(i)
        active = set()
        previous_station = None
        pieces: list[Span] = []
        for station in sorted(events):
            if active and (axis := _axis(line.at(previous_station), line.at(station))):
                budget.spend(sum(1 + len(spans[i].rows) + len(spans[i].widths) for i in active))
                piece = _combine(axis, [spans[i] for i in sorted(active)])
                prior = pieces[-1] if pieces else None
                if (prior and _compatible(prior, piece) and
                        dist(prior.axis.b, piece.axis.a) <= (SNAP if prior.widths and prior.issue is None else 1e-6)):
                    budget.spend(len(prior.rows) + len(piece.rows))
                    piece = _combine(metric_axis(prior.axis.a, piece.axis.b), [prior, piece])
                    pieces[-1] = piece
                else:
                    pieces.append(piece)
            starts, ends = events[station]
            active.difference_update(ends)
            active.update(starts)
            previous_station = station
        output.extend(pieces)
    return sorted(output, key=_span_order)


def _junction_margin(other: Span, angle: float) -> float:
    width = other.widths[0]
    if width.basis == "nominal" or angle < 0.25:
        return SNAP
    # A centerline can stop at the opposing authored face. Limit the correction
    # to the other's half-thickness even when an oblique connection is plausible.
    return width.mm / 2 + SNAP


def _node(spans: list[Span], budget: Budget) -> list[Span]:
    from bisect import bisect_left

    useful = [span for span in spans if span.widths and
              span.issue in (None, "CENTERLINE_INTERPRETATION_UNCONFIRMED")]
    lines = [span.axis.geometry() for span in useful]
    index = SpatialIndex(lines, budget)
    proposals = []
    for i, left in enumerate(useful):
        a = left.axis
        for j in index.nearby(lines[i], MAX_WALL_THICKNESS / 2 + SNAP):
            if j <= i:
                continue
            right = useful[j]
            b = right.axis
            stations = a.intersection(b)
            if stations is None:
                continue
            x, y = stations
            angle = abs(cross(a.direction, b.direction))
            miss_a, miss_b = max(-x, x - a.length, 0.0), max(-y, y - b.length, 0.0)
            if miss_a > _junction_margin(right, angle) or miss_b > _junction_margin(left, angle):
                continue
            # Prefer crossings already supported by both observed intervals.
            proposed = rounded(a.at(x))
            proposals.append((miss_a + miss_b, proposed, i, j))

    cuts: list[list[tuple[float, XY]]] = [[] for _ in useful]
    endpoint_moves: dict[tuple[int, bool], XY] = {}

    def location(i: int, point: XY) -> tuple[float, bool | None, XY | None]:
        axis = useful[i].axis
        station = axis.along(point)
        if station < MIN_SPAN:
            return station, False, endpoint_moves.get((i, False))
        if station > axis.length - MIN_SPAN:
            return station, True, endpoint_moves.get((i, True))
        entries = cuts[i]
        at = bisect_left(entries, (station, point))
        close = [item for item in entries[max(0, at - 1):at + 1] if abs(item[0] - station) < MIN_SPAN]
        return station, None, min(close, key=lambda item: (abs(item[0] - station), item[1]))[1] if close else None

    for _, proposed, i, j in sorted(proposals):
        budget.spend()
        a = location(i, proposed)
        b = location(j, proposed)
        points = {p for p in (a[2], b[2]) if p is not None}
        if len(points) > 1:
            continue
        point = next(iter(points), proposed)
        if dist(point, proposed) > SNAP:
            continue
        assignments = [(k, location(k, point)) for k in (i, j)]
        if any(existing is not None and existing != point for _, (_, _, existing) in assignments):
            continue
        for k, (station, endpoint, existing) in assignments:
            if existing is not None:
                continue
            if endpoint is None:
                entries = cuts[k]
                at = bisect_left(entries, (station, point))
                budget.spend(len(entries) - at)
                entries.insert(at, (station, point))
            else:
                endpoint_moves[k, endpoint] = point

    result = [span for span in spans if span.issue not in (None, "CENTERLINE_INTERPRETATION_UNCONFIRMED")]
    for i, span in enumerate(useful):
        a = endpoint_moves.get((i, False), span.axis.a)
        b = endpoint_moves.get((i, True), span.axis.b)
        points = [a, *(point for _, point in cuts[i]), b]
        parts = [axis for start, end in zip(points, points[1:]) if (axis := _axis(start, end))]
        if len(parts) != len(points) - 1:
            # Keep the observed span if competing snaps would collapse a piece.
            result.append(span)
        else:
            result.extend(replace(span, axis=axis) for axis in parts)
    return result


def _gaps(
    walls: tuple[WallCandidate, ...], frame: Frame, budget: Budget,
) -> tuple[list[WallGap], list[GeometryIssue]]:
    eligible = [wall for wall in walls if wall.host_eligible]
    index = SpatialIndex([wall.axis.geometry() for wall in eligible], budget)
    labels: tuple[Literal["a", "b"], Literal["a", "b"]] = ("a", "b")
    # A wall terminating at a transverse junction can still bound a gap.
    # Test for actual obstruction along the open interval below.
    terminals = [
        (wall, label, point) for wall in eligible
        for label, point in zip(labels, (wall.axis.a, wall.axis.b))
    ]
    geometries = [Point(point) for _, _, point in terminals]
    terminal_index = SpatialIndex(geometries, budget)
    choices = defaultdict(list)
    for i, (left, left_end, start) in enumerate(terminals):
        for j in terminal_index.nearby(geometries[i], GAP_SEARCH):
            right, right_end, end = terminals[j]
            if j <= i or left.id == right.id or not SNAP < dist(start, end) <= GAP_SEARCH:
                continue
            if (not _parallel(left.axis, right.axis) or abs(left.axis.across(end)) > SNAP
                    or abs(right.axis.across(start)) > SNAP):
                continue
            between = vector(start, end)
            a = dot(left.axis.direction, between) * (1 if left_end == "b" else -1)
            b = dot(right.axis.direction, between) * (1 if right_end == "a" else -1)
            if min(a, b) <= 0:
                continue
            axis = metric_axis(start, end)
            # Even a junction through the interior of this interval explains
            # why the terminals should not be offered as a single aperture.
            geometry = axis.geometry()
            covered = False
            for k in index.nearby(geometry, SNAP):
                other = eligible[k]
                if other.id in (left.id, right.id):
                    continue
                if _same_line(axis, other.axis) and _overlap(axis.interval(other.axis), (0.0, axis.length)) > SNAP:
                    covered = True
                    break
                stations = axis.intersection(other.axis)
                if stations:
                    x, y = stations
                    if SNAP < x < axis.length - SNAP and -SNAP <= y <= other.axis.length + SNAP:
                        covered = True
                        break
            if covered:
                continue
            choices[i].append((axis.length, j))
            choices[j].append((axis.length, i))

    shortest = {i: min(options)[0] for i, options in choices.items()}
    gaps, issues = [], []
    for i, options in choices.items():
        for length, j in options:
            budget.spend()
            if j <= i or length > min(shortest[i], shortest[j]) + SNAP:
                continue
            left, left_end, start = terminals[i]
            right, right_end, end = terminals[j]
            ends = WallEnd(left.id, left_end), WallEnd(right.id, right_end)
            if start > end:
                ends = ends[::-1]
            axis = metric_axis(start, end)
            support = merge_support(left.support, right.support)
            gap = WallGap(wall_gap_id(frame, ends), axis, ends, support)
            gaps.append(gap)
            if not MIN_APERTURE <= length <= MAX_APERTURE:
                issues.append(GeometryIssue("unresolved", "UNEXPLAINED_WALL_GAP", support, (gap.id,)))
    return gaps, issues


def _wall_records(
    spans: list[Span], frame: Frame, support: Callable[[frozenset[str]], Support], budget: Budget,
) -> tuple[tuple[WallCandidate, ...], tuple[Junction, ...], list[GeometryIssue]]:
    by_axis = defaultdict(list)
    for span in spans:
        by_axis[span.axis].append(span)
    walls = []
    ends = defaultdict(list)
    issues = []
    for axis, members in by_axis.items():
        budget.spend(sum(len(member.rows) + len(member.widths) for member in members))
        span = _combine(axis, members)
        evidence = support(span.rows)
        thicknesses = tuple(Thickness(width.mm, width.basis, support(width.rows)) for width in span.widths)
        unresolved = span.issue is not None and span.issue != "CENTERLINE_INTERPRETATION_UNCONFIRMED"
        wall = WallCandidate(
            wall_candidate_id(frame, axis), axis,
            thicknesses[0] if thicknesses else Thickness(None, "unknown", EMPTY),
            evidence, (None, None), "incomplete" if unresolved else "supported", thicknesses[1:],
        )
        walls.append(wall)
        if span.issue:
            issues.append(GeometryIssue("unresolved", span.issue, evidence, (wall.id,)))
        if wall.host_eligible:
            ends[axis.a].append(WallEnd(wall.id, "a"))
            ends[axis.b].append(WallEnd(wall.id, "b"))
    junctions = {
        point: Junction(junction_id(frame, point), point, tuple(sorted(incidents)))
        for point, incidents in ends.items() if len(incidents) >= 2
    }
    result = tuple(sorted((
        replace(wall, junction_ids=tuple(junctions[point].id if wall.host_eligible and point in junctions else None
                                        for point in (wall.axis.a, wall.axis.b))) for wall in walls
    ), key=lambda wall: wall.id))
    return result, tuple(sorted(junctions.values(), key=lambda value: value.id)), issues


def reconstruct(evidence: NormalizedEvidence, budget: Budget) -> WallEvidence:
    frame = frame_for(evidence)
    issues = [
        GeometryIssue("unresolved", code, EMPTY)
        for code, needed in (
            ("AMBIGUOUS_UNITS", frame.transform is None),
            ("AMBIGUOUS_REGION", frame.region.status == "unresolved"),
            ("EVIDENCE_SEARCH_LIMIT", "EVIDENCE_SEARCH_LIMIT" in evidence.review_reasons),
        ) if needed
    ]
    if frame.transform is None:
        result = WallEvidence(frame, "review_required", issues=tuple(sorted(issues, key=lambda item: item.code)))
        validate_wall_evidence(evidence, result, budget)
        return result

    budget.spend(len(evidence.records))
    records = {row.id: row for row in evidence.records}

    def support(ids: frozenset[str]) -> Support:
        budget.spend(sum(1 + len(records[i].duplicate_refs) for i in ids))
        return support_for(*(records[i] for i in sorted(ids)))

    faces, pending, spans = [], [], []
    for key in sorted(records):
        row = records[key]
        is_wall = row.semantic.role == "wall" or any(signal.role == "wall" for signal in row.semantic.signals)
        eligible_unknown = row.disposition == "unresolved" and row.reason in PROMOTABLE and row.semantic.role is None
        if row.disposition in ("excluded", "rejected") or (not is_wall and not eligible_unknown):
            if is_wall and row.disposition == "rejected":
                issues.append(GeometryIssue("unsupported", "UNSUPPORTED_WALL_GEOMETRY", support_for(row)))
            continue
        # An accepted role is authoritative. Signals on unresolved rows are
        # preserved as review evidence.
        if row.disposition == "accepted" and row.semantic.role != "wall":
            continue
        strokes, problem = _strokes(row, budget)
        if row.disposition == "unresolved":
            if is_wall and problem:
                issues.append(GeometryIssue("unsupported", problem, support_for(row)))
            elif is_wall and not eligible_unknown:
                code = "WALL_REGION_BOUNDARY" if row.reason == "region_boundary" else "UNRESOLVED_WALL_ROLE"
                issues.append(GeometryIssue("unresolved", code, support_for(row)))
            elif eligible_unknown and not problem and row.paths_mm and not row.paths_mm[0].closed and len(strokes) == 1:
                pending.extend(strokes)
            continue
        if problem:
            issues.append(GeometryIssue("unsupported", problem, support_for(row)))
        elif _centerline(row):
            spans.extend(Span(stroke.axis, stroke.rows, (Width(DEFAULT_WALL_THICKNESS, "nominal", stroke.rows),))
                         for stroke in strokes)
        elif (footprint := _footprint(row)) is not None:
            spans.append(footprint)
        else:
            faces.extend(strokes)

    faces = _merge_face_strokes(faces, budget)
    open_face_rows = {row.id for row in evidence.records if row.paths_mm and not row.paths_mm[0].closed}
    pairs, usage = _choose_pairs(_pair_options(faces, open_face_rows, budget), budget)
    spans.extend(pairs)
    promotions = []
    if frame.region.status == "selected" and "EVIDENCE_SEARCH_LIMIT" not in evidence.review_reasons:
        for original, span, witnesses in _promote(faces, pending, spans, usage, records, budget):
            spans.append(span)
            promotions.append(Promotion(original, "wall", support(span.rows | witnesses)))
    promoted = {item.record_id for item in promotions}
    for row in evidence.records:
        if row.disposition == "unresolved" and row.reason in PROMOTABLE and row.paths_mm and row.id not in promoted:
            if any(signal.role == "wall" for signal in row.semantic.signals):
                issues.append(GeometryIssue("unresolved", "UNCORROBORATED_WALL_ROLE", support_for(row)))

    if not spans and _single_stroke_outline(faces, budget):
        spans.extend(Span(face.axis, face.rows, (Width(DEFAULT_WALL_THICKNESS, "nominal", face.rows),),
                          "CENTERLINE_INTERPRETATION_UNCONFIRMED") for face in faces)
    else:
        spans.extend(_residuals(faces, spans, usage, budget))
    if not spans and pending:
        candidates = frozenset().union(*(stroke.rows for stroke in pending))
        issues.append(GeometryIssue("unresolved", "MISSING_WALL_ROLE_EVIDENCE", support(candidates)))
    walls, junctions, span_issues = _wall_records(_node(_reconcile(spans, budget), budget), frame, support, budget)
    gaps, gap_issues = _gaps(walls, frame, budget)
    issues.extend(span_issues)
    issues.extend(gap_issues)
    result = WallEvidence(
        frame, "review_required" if issues or not walls else "ok", walls, junctions,
        tuple(sorted(gaps, key=lambda gap: gap.id)),
        tuple(sorted(issues, key=lambda item: (item.code, item.support.record_ids, item.candidate_ids))),
        tuple(sorted(promotions, key=lambda item: item.record_id)),
    )
    validate_wall_evidence(evidence, result, budget)
    return result
