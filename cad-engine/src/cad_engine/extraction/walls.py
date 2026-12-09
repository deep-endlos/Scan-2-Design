"""Resolve authored wall strokes into noded and provenance-bearing wall axes."""

from collections import defaultdict
from dataclasses import dataclass, replace
from math import dist
from typing import TYPE_CHECKING

from shapely import Point as GeometryPoint, Polygon

from ..contracts.records import EntityRef, WallMode
from .classification import Feature
from .model import (
    Axis, Budget, DEFAULT_WALL_THICKNESS, Diagnostics, MAX_WALL_THICKNESS,
    MIN_WALL_THICKNESS, PARALLEL_SINE, SNAP, SpatialIndex, THICKNESS_TOLERANCE,
    XY, cross, ordered_axis, refs_union, rounded,
)

if TYPE_CHECKING:
    from ..ingest.normalization import NormalizedEvidence
    from .wall_opening_contract import WallEvidence


def reconstruct_walls(evidence: "NormalizedEvidence", budget: Budget) -> "WallEvidence":
    """Produce the validated CAD V3 wall-to-opening handoff from normalized evidence."""
    from .walls_v3 import reconstruct

    return reconstruct(evidence, budget)


@dataclass(frozen=True)
class Run:
    axis: Axis
    thickness: float
    refs: tuple[EntityRef, ...]
    jambs: tuple[XY, ...] = ()


@dataclass(frozen=True)
class Face:
    axis: Axis
    refs: tuple[EntityRef, ...]
    centerline: bool


@dataclass(frozen=True)
class Pair:
    first: int
    second: int
    lo: float
    hi: float
    intervals: tuple[tuple[float, float], tuple[float, float]]
    offset: float
    quality: float


def footprint_axis(feature: Feature) -> Run | None:
    if not feature.closed or feature.holes or len(feature.points) < 3:
        return None
    polygon = Polygon(feature.points)
    if not polygon.is_valid or polygon.area == 0:
        return None
    from ..geometry.planar import oriented_footprint

    rectangle = oriented_footprint(polygon)
    if rectangle is None or polygon.area / rectangle.area < 0.92:
        return None
    a, b, c, d = list(rectangle.exterior.coords)[:4]
    if dist(a, b) < dist(b, c):
        a, b, c, d = b, c, d, a
    thickness, length = dist(b, c), dist(a, b)
    if not MIN_WALL_THICKNESS <= thickness <= MAX_WALL_THICKNESS or length < 2.25 * thickness:
        return None
    start, end = midpoint(a, d), midpoint(b, c)
    return Run(ordered_axis(start, end), thickness, (feature.ref,), (start, end))


def midpoint(a: XY, b: XY) -> XY:
    return ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)


def wall_faces(features: list[Feature], mode: WallMode | None) -> tuple[list[Face], list[Run]]:
    by_axis: dict[tuple[XY, XY], Face] = {}
    footprints = []
    for feature in features:
        footprint = footprint_axis(feature) if mode != "centerline" else None
        if footprint:
            footprints.append(footprint)
            continue
        boundaries = [feature, *(replace(feature, points=ring, closed=True) for ring in feature.holes if len(ring) >= 3)]
        for axis in (axis for boundary in boundaries for axis in boundary.axes(minimum=SNAP)):
            key = rounded(axis.a), rounded(axis.b)
            prior = by_axis.get(key)
            refs = refs_union(prior.refs if prior else (), (feature.ref,))
            by_axis[key] = Face(axis, refs, feature.centerline or bool(prior and prior.centerline))
    return [by_axis[key] for key in sorted(by_axis)], footprints


def _pair_options(faces: list[Face], budget: Budget) -> list[Pair]:
    lines = [face.axis.geometry() for face in faces]
    index = SpatialIndex(lines, budget)
    options = []
    for i, face in enumerate(faces):
        if face.centerline:
            continue
        axis = face.axis
        nearby = index.nearby(lines[i], MAX_WALL_THICKNESS + SNAP)
        for j in nearby:
            if j <= i or faces[j].centerline:
                continue
            other = faces[j].axis
            if abs(cross(axis.direction, other.direction)) > PARALLEL_SINE:
                continue
            start, end = axis.interval(other)
            lo, hi = max(0.0, start), min(axis.length, end)
            overlap = hi - lo
            if overlap < max(100, 0.65 * min(axis.length, other.length)):
                continue
            offset = axis.across(other.at(other.along(axis.at((lo + hi) / 2))))
            taper = abs(cross(axis.direction, other.direction)) * overlap
            thickness = abs(offset)
            if not MIN_WALL_THICKNESS <= thickness <= MAX_WALL_THICKNESS or taper > SNAP:
                continue
            midpoint_station = (lo + hi) / 2
            # A significant face between these lines makes the outer pair physically suspect.
            # Local perpendicular strokes vote for junctions and coincident end caps.
            blocked = False
            junctions = 0
            caps = 0
            center_axis = Axis(axis.at(lo, offset / 2), axis.at(hi, offset / 2))
            # Query locally for each option, charging this work to the same shared budget.
            for k in index.nearby(center_axis.geometry(), thickness / 2 + SNAP):
                if k == i or k == j:
                    continue
                candidate = faces[k].axis
                angle = abs(cross(axis.direction, candidate.direction))
                if angle <= PARALLEL_SINE:
                    p, q = axis.interval(candidate)
                    signed = axis.across(candidate.at(candidate.along(axis.at(midpoint_station))))
                    bounded = min(0, offset) + SNAP < signed < max(0, offset) - SNAP
                    if bounded and min(hi, q) - max(lo, p) >= overlap * 0.65:
                        blocked = True
                        break
                elif angle >= 0.25:
                    stations = center_axis.intersection(candidate)
                    if stations and (-SNAP <= stations[0] <= center_axis.length + SNAP):
                        if -thickness / 2 - SNAP <= stations[1] <= candidate.length + thickness / 2 + SNAP:
                            junctions += 1
                        if min(abs(stations[0]), abs(center_axis.length - stations[0])) <= SNAP:
                            sides = sorted((axis.across(candidate.a), axis.across(candidate.b)))
                            if abs(sides[0] - min(0, offset)) <= SNAP and abs(sides[1] - max(0, offset)) <= SNAP:
                                caps += 1
            if blocked:
                continue
            shorter = overlap / min(axis.length, other.length)
            longer = overlap / max(axis.length, other.length)
            aligned = sum(error <= SNAP for error in (abs(start), abs(axis.length - end)))
            quality = 0.48 * shorter + 0.24 * longer + 0.12 * aligned
            quality += 0.035 * min(junctions, 4) + 0.1 * min(caps, 2)
            # A short face can pair with part of a continuous face when it has a
            # consistent span and enough physical run relative to its thickness.
            if quality < 0.65 or overlap < 1.2 * thickness:
                continue
            other_stations = sorted((other.along(axis.at(lo)), other.along(axis.at(hi))))
            options.append(Pair(i, j, lo, hi, ((lo, hi), tuple(other_stations)), offset, quality))
    return sorted(options, key=lambda p: (-p.quality, -p.hi + p.lo, abs(p.offset), p.first, p.second))


def _overlap(a: tuple[float, float], b: tuple[float, float]) -> float:
    return min(a[1], b[1]) - max(a[0], b[0])


def infer_wall_runs(
    features: list[Feature], mode: WallMode | None, budget: Budget, diagnostics: Diagnostics,
) -> tuple[list[Run], WallMode | None]:
    faces, runs = wall_faces(features, mode)
    options = _pair_options(faces, budget) if mode != "centerline" else []
    by_face: dict[int, list[tuple[int, tuple[float, float]]]] = defaultdict(list)
    for index, pair in enumerate(options):
        for face_index, interval in zip((pair.first, pair.second), pair.intervals):
            by_face[face_index].append((index, interval))
    selected: dict[int, list[tuple[float, float]]] = defaultdict(list)
    disputed: set[int] = set()
    redundant: set[int] = set()
    matched = 0
    for index, pair in enumerate(options):
        indices = (pair.first, pair.second)
        if any(
            _overlap(interval, used) > SNAP
            for face, interval in zip(indices, pair.intervals) for used in selected[face]
        ):
            continue
        competing = set()
        for face, interval in zip(indices, pair.intervals):
            for alternative, span in by_face[face]:
                budget.spend()
                if alternative <= index or pair.quality - options[alternative].quality > 0.055:
                    continue
                if _overlap(span, interval) >= 0.5 * min(span[1] - span[0], interval[1] - interval[0]):
                    competing.add(alternative)
        if competing:
            disputed.update(indices)
            for alternative in sorted(competing):
                rival = options[alternative]
                disputed.update((rival.first, rival.second))
            diagnostics.add("AMBIGUOUS_ROLE", (ref for i in sorted(disputed) for ref in faces[i].refs))
        if any(i in disputed for i in indices):
            continue
        first, second = (faces[i] for i in indices)
        offset = pair.offset / 2
        run = Run(Axis(first.axis.at(pair.lo, offset), first.axis.at(pair.hi, offset)), abs(pair.offset),
                  refs_union(first.refs, second.refs))
        runs.append(run)
        matched += 1
        for face, interval in zip(indices, pair.intervals):
            selected[face].append(interval)

    run_geometries = [run.axis.geometry() for run in runs]
    run_index = SpatialIndex(run_geometries, budget)
    for i, face in enumerate(faces):
        if selected[i] or i in disputed:
            continue
        axis = face.axis
        for j in run_index.nearby(axis.geometry(), MAX_WALL_THICKNESS):
            run = runs[j]
            if (jamb := _jamb_end(axis, run)) is not None:
                runs[j] = replace(run, refs=refs_union(run.refs, face.refs), jambs=(*run.jambs, jamb))
                redundant.add(i)
                break
            if _is_footprint_edge(axis, run):
                runs[j] = replace(run, refs=refs_union(run.refs, face.refs))
                redundant.add(i)
                break
    for i, face in enumerate(faces):
        if selected[i] or i in disputed or i in redundant:
            continue
        if mode != "double_line" or face.centerline:
            runs.append(Run(face.axis, DEFAULT_WALL_THICKNESS, face.refs))
        else:
            diagnostics.add("INCOMPLETE_TOPOLOGY", face.refs)

    inferred: WallMode | None = mode
    if not inferred and runs:
        inferred = "double_line" if matched or len(run_geometries) else "centerline"
    return runs, inferred


def _is_footprint_edge(axis: Axis, run: Run) -> bool:
    other, half = run.axis, run.thickness / 2
    if not collinear(other, axis, half + SNAP):
        return False
    lo, hi = other.interval(axis)
    cover = min(hi, other.length) - max(lo, 0)
    return cover >= axis.length - SNAP and all(abs(abs(other.across(p)) - half) <= SNAP for p in (axis.a, axis.b))


def _jamb_end(axis: Axis, run: Run) -> XY | None:
    other, half = run.axis, run.thickness / 2
    if abs(cross(axis.direction, other.direction)) < 0.95 or axis.length > run.thickness + 2 * SNAP:
        return None
    sides = sorted((other.across(axis.a), other.across(axis.b)))
    if abs(sides[0] + half) > SNAP or abs(sides[1] - half) > SNAP:
        return None
    station = other.along(midpoint(axis.a, axis.b))
    if abs(station) <= SNAP:
        return other.a
    if abs(station - other.length) <= SNAP:
        return other.b
    return None


def collinear(first: Axis, second: Axis, offset: float = SNAP) -> bool:
    return (
        abs(cross(first.direction, second.direction)) <= PARALLEL_SINE
        and max(abs(first.across(second.a)), abs(first.across(second.b))) <= offset
    )


def merge_runs(runs: list[Run], budget: Budget) -> list[Run]:
    runs = sorted(runs, key=lambda run: (run.axis.a, run.axis.b, run.thickness))
    geometries = [run.axis.geometry() for run in runs]
    index = SpatialIndex(geometries, budget)
    consumed: set[int] = set()
    merged = []
    for i, run in enumerate(runs):
        if i in consumed:
            continue
        axis = run.axis
        lo, hi = 0.0, axis.length
        refs = [run.refs]
        jambs = set(run.jambs)
        frontier = [i]
        consumed.add(i)
        while frontier:
            for j in index.nearby(geometries[frontier.pop()], SNAP):
                other = runs[j]
                if j in consumed or abs(run.thickness - other.thickness) > THICKNESS_TOLERANCE:
                    continue
                if not collinear(axis, other.axis, THICKNESS_TOLERANCE):
                    continue
                start, end = axis.interval(other.axis)
                if start <= hi + SNAP and end >= lo - SNAP:
                    consumed.add(j)
                    frontier.append(j)
                    lo, hi = min(lo, start), max(hi, end)
                    refs.append(other.refs)
                    jambs.update(other.jambs)
        merged_axis = Axis(axis.at(lo), axis.at(hi))
        surviving_jambs = tuple(p for p in (merged_axis.a, merged_axis.b) if any(dist(p, jamb) <= SNAP for jamb in jambs))
        merged.append(Run(merged_axis, run.thickness, refs_union(*refs), surviving_jambs))
    return merged


def _snap_ends(runs: list[Run], budget: Budget) -> list[Run]:
    unique = sorted({p for run in runs for p in (run.axis.a, run.axis.b)})
    positions = [GeometryPoint(p) for p in unique]
    index = SpatialIndex(positions, budget)
    snapped: dict[XY, XY] = {}
    for i, p in enumerate(unique):
        if p in snapped:
            continue
        for j in index.nearby(positions[i], SNAP):
            if j >= i and dist(p, unique[j]) <= SNAP:
                snapped.setdefault(unique[j], p)
    result = []
    for run in runs:
        a, b = snapped[run.axis.a], snapped[run.axis.b]
        if dist(a, b) > SNAP:
            result.append(Run(ordered_axis(a, b), run.thickness, run.refs))
    return result


def split_junctions(runs: list[Run], budget: Budget) -> list[Run]:
    runs = _snap_ends(runs, budget)
    geometries = [run.axis.geometry() for run in runs]
    index = SpatialIndex(geometries, budget)
    candidates: list[tuple[tuple[int, int], tuple[float, float], tuple[int | None, int | None], XY]] = []
    nearest: dict[tuple[int, int], tuple[float, XY]] = {}

    def near_end(station: float, length: float, pad: float) -> int | None:
        end = 0 if station <= length / 2 else 1
        return end if abs(station - end * length) <= pad else None

    for i, run in enumerate(runs):
        axis = run.axis
        for j in index.nearby(geometries[i], MAX_WALL_THICKNESS + SNAP):
            if j <= i:
                continue
            other = runs[j]
            stations = axis.intersection(other.axis)
            if stations is None:
                continue
            t, u = stations
            pad_t, pad_u = other.thickness / 2 + SNAP, run.thickness / 2 + SNAP
            if not (-pad_t <= t <= axis.length + pad_t and -pad_u <= u <= other.axis.length + pad_u):
                continue
            crossing = rounded(midpoint(axis.at(t), other.axis.at(u)))
            ends = near_end(t, axis.length, pad_t), near_end(u, other.axis.length, pad_u)
            candidates.append(((i, j), (t, u), ends, crossing))
            for k, station, end in zip((i, j), (t, u), ends):
                if end is None:
                    continue
                key = k, end
                trial = abs(station - end * runs[k].axis.length), crossing
                nearest[key] = min(nearest.get(key, trial), trial)

    splits: dict[int, dict[float, XY]] = defaultdict(dict)
    for indices, stations, ends, crossing in candidates:
        if any(end is not None and nearest[(k, end)][1] != crossing for k, end in zip(indices, ends)):
            continue
        for k, station, end in zip(indices, stations, ends):
            length = runs[k].axis.length
            splits[k][station if end is None else end * length] = crossing

    by_axis: dict[tuple[XY, XY], Run] = {}
    for i, run in enumerate(runs):
        axis = run.axis
        points = {0.0: rounded(axis.a), axis.length: rounded(axis.b), **splits[i]}
        ordered = [points[t] for t in sorted(points)]
        for a, b in zip(ordered, ordered[1:]):
            if dist(a, b) <= 1e-5:
                continue
            key = min(a, b), max(a, b)
            prior = by_axis.get(key)
            thickness = max(prior.thickness, run.thickness) if prior else run.thickness
            by_axis[key] = Run(Axis(*key), thickness, refs_union(prior.refs if prior else (), run.refs))
    return [by_axis[key] for key in sorted(by_axis)]
