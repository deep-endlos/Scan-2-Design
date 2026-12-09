"""Shared lexical and geometric observations for scale and semantic evidence."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from math import dist, hypot
from typing import TYPE_CHECKING, Literal

from shapely import LineString, Point as GeometryPoint, STRtree, box
from shapely.geometry.base import BaseGeometry

from ..contracts.records import Bounds, CadRecords, PathRecord, Point
from ..contracts.wire import LayerRole

if TYPE_CHECKING:
    from .reader import CadEntity

Role = Literal[
    "wall", "door", "window", "column", "beam", "structure", "stair",
    "furniture", "plumbing", "dimension", "annotation", "decoration",
]
XY = tuple[float, float]
DECORATIVE_ROLES = frozenset({"furniture", "plumbing", "dimension", "annotation", "decoration"})
LINE_TYPES = frozenset({"LINE", "LWPOLYLINE", "POLYLINE"})
GEOMETRY_CANDIDATE_LIMIT = 50_000
_VOCABULARY: dict[Role, str] = {
    "wall": "wall walls partition partitions masonry muro muros pared paredes cloison cloisons wand waende mauer parede paredes mur murs muratura стена стены",
    "door": "door doors drs doorway doorways puerta puertas porte portes porta portas tur turen tuere tor дверь двери",
    "window": "win wind window windows glazing ventana ventanas fenetre fenetres fenster janela janelas finestra finestre окно окна",
    "column": "col cols column columns pillar pillars columna columnas pilar pilares poteau poteaux stutze stutzen saule saulen pilastro pilastri",
    "beam": "bm bms beam beams viga vigas poutre poutres balken trave travi",
    "structure": "rcc concrete structural estructura structure strutture",
    "stair": "stair stairs staircase escalera escaleras escalier escaliers treppe treppen escada escadas scala scale",
    "furniture": "furn furniture mobiliario mob muebles meuble meubles mobilier mobel arredo arredamento",
    "plumbing": "plumbing lvtry lavatory sanitary sanitario sanitarios saneamiento fontaneria plomberie sanitaire sanitaires sanitar instalaciones wc",
    "dimension": "dim dims dimension dimensions cota cotas cote cotes bemassung quote",
    "annotation": "text texts note notes annotation annotations texto textos etiquete etiquetas beschriftung",
    "decoration": "border borders leader leaders sheet sheets title titleblock viewport viewports detail details grid grids symbol symbols legend landscape elevation elevations section sections equipment electrical appliance appliances fixture fixtures",
}
_ROLE_WORDS = {role: frozenset(words.split()) for role, words in _VOCABULARY.items()}


def named_roles(name: str) -> frozenset[Role]:
    folded = "".join(char for char in unicodedata.normalize("NFKD", name.casefold()) if not unicodedata.combining(char))
    words = set(re.findall(r"[^\W\d_]+", folded))
    roles = {role for role, keywords in _ROLE_WORDS.items() if words & keywords}
    if "glaz" in words:
        roles.add("window")
    return frozenset(roles)


def wall_pattern_layer(entity: CadEntity) -> bool:
    """Exploded hatch strokes on a layer explicitly marked as wall pattern."""
    name = entity["effectiveLayer"]
    words = set(re.findall(r"[^\W\d_]+", name.casefold()))
    return (entity["entityType"] == "LINE" and "wall" in named_roles(name)
            and bool(words & {"patt", "pattern", "hatch"}))


def xy(point: Point) -> XY:
    return point["x"], point["y"]


def role_names(entity: CadEntity) -> tuple[str, ...]:
    return (entity["effectiveLayer"], entity["authoredLayer"], *(step["block"] for step in entity["ref"]["insertPath"]))


def override_roles(values: dict[str, LayerRole]) -> dict[str, LayerRole]:
    return {layer.casefold(): role for layer, role in values.items()}


@dataclass(frozen=True, slots=True)
class Stroke:
    id: str
    a: XY
    b: XY
    length: float
    roles: frozenset[Role]


@dataclass(frozen=True, slots=True)
class Swing:
    id: str
    pivot: XY
    ends: tuple[XY, XY]
    radius: float
    named: bool


@dataclass(frozen=True, slots=True)
class WallPair:
    ids: tuple[str, str]
    width: float
    overlap: float
    named: bool
    swing_ids: tuple[str, ...]


@dataclass(slots=True)
class ArchitecturalObservations:
    swings: dict[str, Swing]
    leaves: dict[str, str]
    wall_pairs: list[WallPair]
    repeated_spans: dict[tuple[float, float], tuple[str, str]]
    bounds: Bounds | None
    candidate_count: int
    limited: bool


@dataclass(slots=True)
class SearchBudget:
    count: int = 0
    limited: bool = False

    def nearby(self, index: STRtree, geometry: BaseGeometry, tolerance: float) -> list[int]:
        if self.limited:
            return []
        remaining = GEOMETRY_CANDIDATE_LIMIT - self.count
        if remaining == 0:
            self.limited = True
            return []
        x0, y0, x1, y1 = geometry.bounds
        neighbors = index.query(box(x0 - tolerance, y0 - tolerance, x1 + tolerance, y1 + tolerance))
        if len(neighbors) > remaining:
            self.limited = True
        # Stable order also when a dense drawing uses the final part of the budget.
        result = sorted(map(int, neighbors))[:remaining]
        self.count += len(result)
        return result


def swing_shape(record: PathRecord, points: tuple[XY, ...], named: bool) -> Swing | None:
    if record["entityType"] != "ARC" or "arcCenterWcs" not in record or len(points) < 3:
        return None
    pivot = xy(record["arcCenterWcs"])
    a, b = points[0], points[-1]
    radius = dist(a, pivot)
    if not radius or abs(dist(b, pivot) / radius - 1) > 0.01:
        return None
    chord_ratio = dist(a, b) / radius
    perimeter_ratio = sum(dist(start, end) for start, end in zip(points, points[1:])) / radius
    if 1 <= chord_ratio <= 1.65 and 0.95 <= perimeter_ratio <= 2.05:
        return Swing(record["id"], pivot, (a, b), radius, named)
    return None


def aligned_pair(first: Stroke, second: Stroke) -> tuple[float, float] | None:
    ax, ay = (first.b[0] - first.a[0]) / first.length, (first.b[1] - first.a[1]) / first.length
    dx, dy = second.b[0] - second.a[0], second.b[1] - second.a[1]
    if abs(ax * dy - ay * dx) > 0.035 * second.length:
        return None
    offsets = [(point[1] - first.a[1]) * ax - (point[0] - first.a[0]) * ay for point in (second.a, second.b)]
    width = abs(sum(offsets) / 2)
    short = min(first.length, second.length)
    if not 0.005 * short <= width <= 0.18 * short or abs(offsets[0] - offsets[1]) > 0.15 * width:
        return None
    start, end = sorted((point[0] - first.a[0]) * ax + (point[1] - first.a[1]) * ay for point in (second.a, second.b))
    overlap = min(first.length, end) - max(0, start)
    if overlap >= 0.65 * max(first.length, second.length):
        return width, overlap
    return None


def repeated_box(points: tuple[XY, ...]) -> tuple[float, float] | None:
    if len(points) != 4:
        return None
    edges = [dist(first, second) for first, second in zip(points, (*points[1:], points[0]))]
    short, other_short, long, other_long = sorted(edges)
    if short > 0 and short / long >= 0.4 and other_short <= short * 1.01 and other_long <= long * 1.01:
        # Both diagonals must agree with a rectangle, excluding slanted and crossed paths.
        diagonal = hypot(short, long)
        if all(abs(dist(points[i], points[i + 2]) - diagonal) <= 0.01 * diagonal for i in (0, 1)):
            return float(f"{short:.6g}"), float(f"{long:.6g}")
    return None


def collect_architecture(records: CadRecords, layer_roles: dict[str, LayerRole]) -> ArchitecturalObservations:
    roles_by_layer = override_roles(layer_roles)
    lexicon: dict[str, frozenset[Role]] = {}
    strokes: list[Stroke] = []
    swings: dict[str, Swing] = {}
    rectangles: dict[tuple[float, float], tuple[XY, str]] = {}
    repeats: dict[tuple[float, float], tuple[str, str]] = {}
    extents: tuple[float, float, float, float] | None = None
    for record in sorted(records["entities"], key=lambda row: row["id"]):
        if record["space"]["kind"] != "model" or record["kind"] != "path":
            continue
        override = roles_by_layer.get(record["effectiveLayer"].casefold())
        if override == "ignore" or (override is None and wall_pattern_layer(record)):
            continue
        roles: frozenset[Role]
        if override:
            roles = frozenset({override})
        else:
            names = role_names(record)
            for name in names:
                if name not in lexicon:
                    lexicon[name] = named_roles(name)
            roles = frozenset().union(*(lexicon[name] for name in names))
        if roles & DECORATIVE_ROLES or len(roles - {"structure"}) > 1:
            continue
        points = tuple(map(xy, record["path"]["pointsWcs"]))
        if "wall" in roles and points:
            xs, ys = zip(*points)
            bounds = min(xs), min(ys), max(xs), max(ys)
            extents = bounds if extents is None else (
                min(extents[0], bounds[0]), min(extents[1], bounds[1]),
                max(extents[2], bounds[2]), max(extents[3], bounds[3]),
            )
        if record["path"]["closed"]:
            if "wall" in roles and (signature := repeated_box(points)):
                anchor = min(points)
                original, original_id = rectangles.setdefault(signature, (anchor, record["id"]))
                if dist(original, anchor) >= signature[0]:
                    repeats.setdefault(signature, (original_id, record["id"]))
            continue
        if len(points) == 2 and record["entityType"] in LINE_TYPES and (length := dist(*points)):
            strokes.append(Stroke(record["id"], *points, length, roles))
        elif (override is None or override == "door") and not (roles - {"wall", "door"}):
            if swing := swing_shape(record, points, "door" in roles):
                swings[swing.id] = swing

    search = SearchBudget()
    stroke_geometries = [LineString((stroke.a, stroke.b)) for stroke in strokes]
    stroke_index = STRtree(stroke_geometries)
    leaves: dict[str, str] = {}
    for swing in swings.values():
        tolerance = 0.04 * swing.radius
        candidates = search.nearby(stroke_index, GeometryPoint(swing.pivot), tolerance)
        matches = []
        for i in candidates:
            stroke = strokes[i]
            if stroke.roles - {"wall", "door"}:
                continue
            error = min(
                max(dist(pivot, swing.pivot), min(dist(tip, end) for end in swing.ends))
                for pivot, tip in ((stroke.a, stroke.b), (stroke.b, stroke.a))
            )
            if error <= tolerance:
                matches.append((error, stroke.id))
        if matches:
            leaves[swing.id] = min(matches)[1]
        if search.limited:
            break

    wings = [swing for swing in swings.values() if swing.id in leaves]
    leaf_ids = set(leaves.values())
    pivots = [GeometryPoint(swing.pivot) for swing in wings]
    pivot_index = STRtree(pivots)
    pairs: list[WallPair] = []
    for i, first in enumerate(strokes):
        if search.limited:
            break
        if first.id in leaf_ids or first.roles - {"wall", "structure"} or (not first.roles and not wings):
            continue
        geometry = stroke_geometries[i]
        for j in search.nearby(stroke_index, geometry, 0.18 * first.length):
            second = strokes[j]
            if j <= i or second.roles - {"wall", "structure"} or second.id in leaf_ids:
                continue
            if not (pair := aligned_pair(first, second)):
                continue
            width, overlap = pair
            named = "wall" in first.roles and "wall" in second.roles
            adjacent: list[str] = []
            if wings:
                # Require the leaf hinge near a face before using an arbitrary-layer pair.
                for k in search.nearby(pivot_index, geometry, 1.5 * width):
                    if geometry.distance(pivots[k]) <= 1.5 * width:
                        adjacent.append(wings[k].id)
            if named or adjacent:
                pairs.append(WallPair((first.id, second.id), width, overlap, named, tuple(adjacent)))
    bounds_wcs = records["modelBoundsWcs"]
    if extents and extents[0] < extents[2] and extents[1] < extents[3]:
        bounds_wcs = {"min": {"x": extents[0], "y": extents[1]}, "max": {"x": extents[2], "y": extents[3]}}
    return ArchitecturalObservations(swings, leaves, pairs, repeats, bounds_wcs, search.count, search.limited)
