"""Build physical aperture hypotheses, verify actual gaps, and attach by station."""

from collections import defaultdict
from dataclasses import dataclass, replace
from math import dist
from typing import TYPE_CHECKING, Literal

from shapely import MultiPoint, Point as GeometryPoint

from ..contracts.records import EntityRef
from .classification import Feature, model_roles
from .model import (
    Axis, Budget, Diagnostics, PARALLEL_SINE, SNAP, SpatialIndex, THICKNESS_TOLERANCE,
    MAX_WALL_THICKNESS, XY, cross, dot, geometry_id, ordered_axis, refs_union,
)
from .walls import Run, collinear, midpoint

if TYPE_CHECKING:
    from ..ingest.normalization import NormalizedEvidence
    from .vision import Hints
    from .wall_opening_contract import OpeningAssociations, OpeningHypotheses, WallEvidence


def detect_openings(
    evidence: "NormalizedEvidence", budget: Budget, hints: "Hints | None" = None,
) -> "OpeningHypotheses":
    """Implement the V3 OpeningDetector protocol."""
    from ._opening_evidence import detect_openings as detect
    from .vision import NO_HINTS

    return detect(evidence, budget, hints or NO_HINTS)


@dataclass(frozen=True, slots=True)
class AssociateOpenings:
    """Bind the verified normalization frame for the V3 OpeningAssociator."""

    evidence: "NormalizedEvidence"

    def __call__(
        self, walls: "WallEvidence", openings: "OpeningHypotheses", budget: Budget,
    ) -> "OpeningAssociations":
        from ._opening_association import associate

        return associate(self.evidence, walls, openings, budget)

ApertureKind = Literal["door", "window", "opening"]
MIN_APERTURE = 350.0
MAX_APERTURE = 4000.0
END_FIT = 95.0


@dataclass(frozen=True)
class Hint:
    key: str
    kind: ApertureKind
    axis: Axis
    refs: tuple[EntityRef, ...]
    strength: int
    gap_only: bool = False
    verified: bool = False
    hinge: XY | None = None
    members: tuple[str, ...] = ()


def _rect_axis(points: list[XY]) -> Axis | None:
    from ..geometry.planar import oriented_footprint

    bounds = oriented_footprint(MultiPoint(points))
    if bounds is None:
        return None
    a, b, c, d = list(bounds.exterior.coords)[:4]
    if dist(a, b) < dist(b, c):
        a, b, c, d = b, c, d, a
    if dist(b, c) > min(450, 0.4 * dist(a, b)):
        return None
    return ordered_axis(midpoint(a, d), midpoint(b, c))


def _valid(axis: Axis, kind: ApertureKind) -> bool:
    return MIN_APERTURE <= axis.length <= (2600 if kind == "door" else MAX_APERTURE)


def _insert_key(feature: Feature) -> tuple[tuple[str, int, int], ...]:
    path = feature.ref["insertPath"]
    named = [i for i, step in enumerate(path) if feature.role in model_roles(step["block"])]
    steps = path[:named[-1] + 1] if named else path
    return tuple((step["handle"], step["row"], step["column"]) for step in steps)


def _arc_hints(feature: Feature) -> list[Hint]:
    center = feature.arc_center
    if not center or feature.closed:
        return []
    a, b = feature.points[0], feature.points[-1]
    if min(dist(center, a), dist(center, b)) < MIN_APERTURE:
        return []
    first, second = Axis(center, a), Axis(center, b)
    # Door swings are approximately a quarter turn. Radial axes survive rotation,
    # reflection and either authored direction of the flattened path.
    if abs(dot(first.direction, second.direction)) > 0.5 or abs(first.length - second.length) > 0.12 * first.length:
        return []
    return [
        Hint(feature.record_id, "door", ordered_axis(axis.a, axis.b), (feature.ref,), 3, feature.inferred, hinge=center)
        for axis in (first, second) if _valid(axis, "door")
    ]


def _comparable_strokes(a: Axis, b: Axis) -> bool:
    if not collinear(a, b, 150):
        return False
    lo, hi = a.interval(b)
    return abs(lo) <= END_FIT and abs(hi - a.length) <= END_FIT


def _double_leaf_hints(hints: list[Hint], budget: Budget) -> list[Hint]:
    leaves = [(hint, hint.hinge, hint.axis.b if hint.hinge == hint.axis.a else hint.axis.a)
              for hint in hints if hint.hinge is not None]
    tips = [GeometryPoint(tip) for _, _, tip in leaves]
    index = SpatialIndex(tips, budget)
    grouped = []
    for i, (hint, hinge, tip) in enumerate(leaves):
        for j in index.nearby(tips[i], END_FIT):
            other, other_hinge, other_tip = leaves[j]
            if j <= i or other.key == hint.key or dist(tip, other_tip) > END_FIT or hinge == other_hinge:
                continue
            leaf, second = Axis(hinge, tip), Axis(other_hinge, other_tip)
            if dot(leaf.direction, second.direction) > -0.995 or not collinear(leaf, second, SNAP * 2):
                continue
            assembly = ordered_axis(hinge, other_hinge)
            if not _valid(assembly, "door") or abs(assembly.length - leaf.length - second.length) > END_FIT:
                continue
            keys = tuple(sorted((hint.key, other.key)))
            grouped.append(Hint(geometry_id("door_pair_", keys), "door", assembly,
                                refs_union(hint.refs, other.refs), 4, True, members=keys))
    return grouped


def aperture_hints(features: list[Feature], budget: Budget) -> list[Hint]:
    hints: list[Hint] = []
    door_lines: list[Hint] = []
    window_lines: list[Hint] = []
    blocks: dict[tuple, list[Feature]] = defaultdict(list)
    for feature in features:
        if feature.role not in ("door", "window"):
            continue
        role = feature.role
        if feature.ref["insertPath"]:
            blocks[(role, _insert_key(feature))].append(feature)
        if role == "door" and feature.arc_center:
            hints.extend(_arc_hints(feature))
            continue
        rectangle = _rect_axis(list(feature.points)) if feature.closed else None
        if rectangle and _valid(rectangle, role):
            hints.append(Hint(feature.record_id, role, rectangle, (feature.ref,), 3))
            continue
        for axis in feature.axes(minimum=MIN_APERTURE):
            if _valid(axis, role):
                direct = Hint(feature.record_id, role, axis, (feature.ref,), 1, role == "window")
                (door_lines if role == "door" else window_lines).append(direct)

    for (role, _), members in blocks.items():
        if len(members) < 2 or any(member.arc_center for member in members):
            continue
        axis = _rect_axis([p for member in members for p in member.points])
        if axis and _valid(axis, role):
            hints.append(Hint(members[0].record_id, role, axis, refs_union(member.ref for member in members), 3))

    arcs = [hint for hint in hints if hint.kind == "door" and hint.strength == 3]
    arc_geometries = [hint.axis.geometry() for hint in arcs]
    arc_index = SpatialIndex(arc_geometries, budget)
    leaf_refs: dict[str, list[EntityRef]] = defaultdict(list)
    for leaf in door_lines:
        matches = [arcs[i] for i in arc_index.nearby(leaf.axis.geometry(), SNAP * 3)
                   if _comparable_strokes(leaf.axis, arcs[i].axis) and
                   abs(leaf.axis.across(arcs[i].axis.a)) <= SNAP * 3]
        if matches:
            leaf_refs[matches[0].key].extend(leaf.refs)
        else:
            hints.append(leaf)
            # A fully open leaf has a credible width only when the two jambs also agree.
            dx, dy = leaf.axis.direction
            for end in (leaf.axis.a, leaf.axis.b):
                for sign in (-1, 1):
                    other = (end[0] - sign * dy * leaf.axis.length, end[1] + sign * dx * leaf.axis.length)
                    hints.append(replace(leaf, axis=ordered_axis(end, other), gap_only=True))
    hints = [replace(hint, refs=refs_union(hint.refs, leaf_refs[hint.key])) if hint.key in leaf_refs else hint
             for hint in hints]

    windows = [hint.axis.geometry() for hint in window_lines]
    window_index = SpatialIndex(windows, budget)
    grouped: set[int] = set()
    for i, hint in enumerate(window_lines):
        if i in grouped:
            continue
        group = [hint]
        for j in window_index.nearby(windows[i], 150):
            other = window_lines[j]
            if j <= i or j in grouped or not _comparable_strokes(hint.axis, other.axis):
                continue
            budget.spend(len(group))
            if all(_comparable_strokes(member.axis, other.axis) for member in group):
                group.append(other)
                grouped.add(j)
        if len(group) == 1:
            hints.append(hint)
            continue
        offsets = [hint.axis.across(other.axis.a) for other in group]
        lo, hi = min(offsets), max(offsets)
        start, end = hint.axis.at(0, (lo + hi) / 2), hint.axis.at(hint.axis.length, (lo + hi) / 2)
        # Duplicate strokes at one offset still need a second jamb or named block.
        credible = hi - lo >= 3
        hints.append(Hint(hint.key, "window", Axis(start, end), refs_union(*(member.refs for member in group)),
                          3 if credible else 1, not credible))
    return hints + _double_leaf_hints(hints, budget)


@dataclass(frozen=True)
class Gap:
    hint: Hint
    run: Run
    ends: tuple[tuple[int, int], tuple[int, int]]
    error: float


def _intersections_in_aperture(axis: Axis, runs: list[Run], index: SpatialIndex) -> list[EntityRef]:
    conflicts = []
    for i in index.nearby(axis.geometry(), 320):
        run = runs[i]
        stations = axis.intersection(run.axis)
        if stations is None:
            if collinear(axis, run.axis, run.thickness / 2 + SNAP):
                lo, hi = axis.interval(run.axis)
                if min(hi, axis.length) - max(0, lo) > SNAP:
                    conflicts.extend(run.refs)
            continue
        along, across = stations
        pad = run.thickness / 2 + SNAP
        if 2 * SNAP < along < axis.length - 2 * SNAP and -pad <= across <= run.axis.length + pad:
            conflicts.extend(run.refs)
    return conflicts


def _capped_gaps(runs: list[Run], index: SpatialIndex) -> list[Gap]:
    gaps = []
    for i, run in enumerate(runs):
        for a in run.jambs:
            for j in index.nearby(GeometryPoint(a), 2400):
                other = runs[j]
                if j <= i or not other.jambs or abs(run.thickness - other.thickness) > THICKNESS_TOLERANCE:
                    continue
                if not collinear(run.axis, other.axis, THICKNESS_TOLERANCE):
                    continue
                for b in other.jambs:
                    if not MIN_APERTURE <= dist(a, b) <= 2400:
                        continue
                    axis = ordered_axis(a, b)
                    first, second = ((i, run), (j, other)) if a == axis.a else ((j, other), (i, run))
                    (left_i, left), (right_i, right) = first, second
                    if axis.along(left.axis.a) >= -SNAP or axis.along(right.axis.b) <= axis.length + SNAP:
                        continue
                    ends = ((left_i, 1), (right_i, 0))
                    if dist(left.axis.b, axis.a) > SNAP or dist(right.axis.a, axis.b) > SNAP:
                        continue
                    refs = refs_union(run.refs, other.refs)
                    hint = Hint(geometry_id("gap_", axis.a, axis.b), "opening", axis, refs, 0, True)
                    gaps.append(Gap(hint, Run(axis, run.thickness, refs), ends, 0))
    return gaps


def _gap_options(hint: Hint, runs: list[Run], index: SpatialIndex) -> list[Gap]:
    along = hint.axis
    sides = []
    for end_index, p in enumerate((along.a, along.b)):
        options = []
        for i in index.nearby(GeometryPoint(p), 400):
            run = runs[i]
            if abs(cross(run.axis.direction, along.direction)) > PARALLEL_SINE:
                continue
            for j, endpoint in enumerate((run.axis.a, run.axis.b)):
                station = along.along(endpoint)
                offset = along.across(endpoint)
                if abs(station - end_index * along.length) > END_FIT or abs(offset) > run.thickness / 2 + 35:
                    continue
                far = run.axis.b if j == 0 else run.axis.a
                if (along.along(far) - station) * (1 if end_index == 0 else -1) < -SNAP:
                    options.append((i, j, endpoint, abs(offset) + abs(station - end_index * along.length)))
        sides.append(options)
    gaps = []
    for i, j, a, error_a in sides[0]:
        for k, m, b, error_b in sides[1]:
            index.budget.spend()
            first, second = runs[i], runs[k]
            if i == k or not collinear(first.axis, second.axis, THICKNESS_TOLERANCE):
                continue
            if abs(first.thickness - second.thickness) > THICKNESS_TOLERANCE:
                continue
            if dist(a, b) < MIN_APERTURE - 2 * END_FIT:
                continue
            axis = ordered_axis(a, b)
            bridge = Run(axis, first.thickness, refs_union(first.refs, second.refs, hint.refs))
            gaps.append(Gap(hint, bridge, ((i, j), (k, m)), error_a + error_b))
    return gaps


def bridge_apertures(
    runs: list[Run], hints: list[Hint], budget: Budget, diagnostics: Diagnostics,
) -> tuple[list[Run], list[Hint]]:
    index = SpatialIndex([run.axis.geometry() for run in runs], budget)
    proposals: dict[str, list[Gap]] = defaultdict(list)
    for hint in hints:
        proposals[hint.key].extend(_gap_options(hint, runs, index))
    explicit_ends = {gap.ends for options in proposals.values() for gap in options}
    for gap in _capped_gaps(runs, index):
        if gap.ends not in explicit_ends:
            proposals[gap.hint.key].append(gap)
    choices = []
    ambiguous = set()
    for key, options in proposals.items():
        if not options:
            continue
        ranked = sorted(options, key=lambda gap: (-gap.hint.strength, gap.error, gap.ends))
        best = ranked[0]
        rivals = [gap for gap in ranked[1:] if gap.ends != best.ends and gap.hint.strength == best.hint.strength
                  and gap.error <= best.error + SNAP * 2]
        intersection_refs = _intersections_in_aperture(best.run.axis, runs, index)
        if rivals or intersection_refs:
            ambiguous.add(key)
            refs = refs_union(best.run.refs, intersection_refs, *(rival.run.refs for rival in rivals))
            diagnostics.add("AMBIGUOUS_OPENING", refs)
        else:
            choices.append(best)
    taken = set()
    verified: list[Hint] = []
    bridges = []
    by_ends: dict[tuple, int] = {}
    occupied_ends: dict[tuple[int, int], Gap] = {}
    original = {hint.key: hint for hint in hints}
    for gap in sorted(choices, key=lambda option: (-option.hint.strength, option.error, option.hint.key)):
        prior = by_ends.get(gap.ends)
        taken.add(gap.hint.key)
        if prior is not None:
            existing = verified[prior]
            if existing.kind == gap.hint.kind:
                verified[prior] = replace(existing, refs=refs_union(existing.refs, gap.hint.refs))
                bridges[prior] = replace(bridges[prior], refs=refs_union(bridges[prior].refs, gap.hint.refs))
            else:
                diagnostics.add("AMBIGUOUS_OPENING", refs_union(existing.refs, gap.hint.refs))
            continue
        competing = [occupied_ends[end] for end in gap.ends if end in occupied_ends]
        if competing:
            diagnostics.add("AMBIGUOUS_OPENING", refs_union(gap.run.refs, *(other.run.refs for other in competing)))
            continue
        for end in gap.ends:
            occupied_ends[end] = gap
        by_ends[gap.ends] = len(bridges)
        taken.update(gap.hint.members)
        bridges.append(gap.run)
        verified.append(replace(gap.hint, axis=gap.run.axis, verified=True))
    pending = [hint for hint in hints if not hint.gap_only and hint.key not in taken | ambiguous]
    for key in sorted(original.keys() - taken - ambiguous - {hint.key for hint in pending}):
        if not original[key].members and (original[key].strength > 1 or original[key].kind == "window"):
            diagnostics.add("AMBIGUOUS_OPENING", original[key].refs)
    return runs + bridges, verified + pending


def bridge_drawn_thresholds(
    runs: list[Run], hints: list[Hint], features: list[Feature], budget: Budget,
) -> tuple[list[Run], list[Hint]]:
    """Host a swing across a drawn threshold when a jamb is backed by structure."""
    walls = [run.axis.geometry() for run in runs]
    wall_index = SpatialIndex(walls, budget)
    supports = [feature.geometry() for feature in features if feature.role in ("wall", "column", "structure")]
    support_index = SpatialIndex(supports, budget)
    thresholds = [(axis, feature.ref) for feature in features if feature.role == "window"
                  for axis in feature.axes(MIN_APERTURE) if _valid(axis, "door")]
    threshold_index = SpatialIndex([axis.geometry() for axis, _ in thresholds], budget)
    verified = {hint.key for hint in hints if hint.verified}
    choices: dict[str, list[tuple[Axis, Run, Hint]]] = defaultdict(list)
    for hint in hints:
        if hint.kind != "door" or not hint.hinge or hint.gap_only or hint.key in verified:
            continue
        for j in threshold_index.nearby(hint.axis.geometry(), SNAP):
            threshold, witness = thresholds[j]
            lo, hi = threshold.interval(hint.axis)
            if not collinear(threshold, hint.axis, SNAP) or abs(lo) > SNAP or abs(hi - threshold.length) > SNAP:
                continue
            tips = [GeometryPoint(p) for p in (threshold.a, threshold.b)]
            jambs = [{i for i in support_index.nearby(tip, SNAP) if tip.distance(supports[i]) <= SNAP}
                     for tip in tips]
            if not all(jambs) or len(set.union(*jambs)) < 2:
                continue
            hosts = []
            for i in wall_index.nearby(threshold.geometry(), MAX_WALL_THICKNESS / 2 + SNAP):
                run = runs[i]
                if not collinear(run.axis, threshold, run.thickness / 2 + SNAP):
                    continue
                lo, hi = threshold.interval(run.axis)
                if (lo < -SNAP and abs(hi) <= SNAP or
                        hi > threshold.length + SNAP and abs(lo - threshold.length) <= SNAP):
                    hosts.append(run)
            for host in hosts:
                axis = ordered_axis(*(host.axis.at(host.axis.along(end)) for end in (threshold.a, threshold.b)))
                if not _intersections_in_aperture(axis, runs, wall_index):
                    refs = refs_union(host.refs, hint.refs, (witness,))
                    choices[hint.key].append((axis, Run(axis, host.thickness, refs),
                                              replace(hint, axis=axis, refs=refs, verified=True)))

    accepted = []
    for proposals in choices.values():
        first = proposals[0]
        axis, run, _ = first
        if all(dist(axis.a, other.a) <= SNAP and dist(axis.b, other.b) <= SNAP
               and abs(run.thickness - support.thickness) <= THICKNESS_TOLERANCE
               for other, support, _ in proposals):
            accepted.append(first)
    attached = {hint.key for _, _, hint in accepted}
    return runs + [run for _, run, _ in accepted], [hint for hint in hints if hint.key not in attached] + [
        hint for _, _, hint in accepted
    ]


def attach_apertures(
    walls: list[Run], wall_ids: list[str], hints: list[Hint], budget: Budget, diagnostics: Diagnostics,
) -> list[dict]:
    wall_index = SpatialIndex([wall.axis.geometry() for wall in walls], budget)
    options: dict[str, list[tuple[float, int, float, float, Hint]]] = defaultdict(list)
    for hint in hints:
        for i in wall_index.nearby(hint.axis.geometry(), 350):
            wall = walls[i]
            axis = wall.axis
            if abs(cross(axis.direction, hint.axis.direction)) > PARALLEL_SINE or not collinear(axis, hint.axis, wall.thickness / 2 + 35):
                continue
            lo, hi = axis.interval(hint.axis)
            if lo < -SNAP or hi > axis.length + SNAP:
                continue
            start, end = max(0, lo), min(axis.length, hi)
            width = end - start
            if width < MIN_APERTURE - SNAP:
                continue
            offset = abs(axis.across(midpoint(hint.axis.a, hint.axis.b)))
            error = offset + abs(start - lo) + abs(end - hi)
            options[hint.key].append((error, i, start, width, hint))

    selected = []
    recorded = set()
    for hint in sorted(hints, key=lambda item: (not item.verified, -item.strength, item.key)):
        if hint.key in recorded:
            continue
        recorded.add(hint.key)
        matches = sorted(options[hint.key], key=lambda item: item[:4])
        if not matches:
            diagnostics.add("AMBIGUOUS_OPENING", hint.refs)
            continue
        best = matches[0]
        competing = [walls[other[1]].refs for other in matches[1:] if other[1] != best[1] and other[0] <= best[0] + SNAP * 2]
        if competing:
            diagnostics.add("AMBIGUOUS_OPENING", refs_union(hint.refs, walls[best[1]].refs, *competing))
            continue
        selected.append(best)

    openings: list[dict] = []
    occupied: dict[int, list[tuple[float, float, Hint]]] = defaultdict(list)
    for _, i, start, width, hint in selected:
        end = start + width
        conflicts = [(a, b, prior) for a, b, prior in occupied[i] if min(end, b) - max(start, a) > 1e-5]
        if conflicts:
            if not all(prior.kind == hint.kind and abs(a - start) <= END_FIT and abs(b - end) <= END_FIT
                       for a, b, prior in conflicts):
                diagnostics.add("AMBIGUOUS_OPENING", refs_union(hint.refs, *(prior.refs for _, _, prior in conflicts)))
            else:
                # Preserve additional source witnesses for an already-counted physical aperture.
                diagnostics.add("MISSING_DIMENSION", hint.refs, severity="info")
            continue
        occupied[i].append((start, end, hint))
        diagnostics.add("MISSING_DIMENSION", hint.refs, severity="info")
        window = hint.kind == "window"
        openings.append({
            "id": geometry_id("open_", wall_ids[i], round(start, 6), round(width, 6)),
            "wallId": wall_ids[i], "kind": hint.kind, "offsetMm": start, "widthMm": width,
            "heightMm": 1200 if window else 2100, "sillHeightMm": 900 if window else 0,
            **({"swing": "double"} if hint.members else {}),
        })
    return openings
