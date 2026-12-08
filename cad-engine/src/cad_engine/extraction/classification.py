"""Admit model-space architectural evidence and select one working region."""

import re
from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass
from math import dist
from typing import Literal

from shapely import LineString, Point as GeometryPoint, box, union_all
from shapely.geometry.base import BaseGeometry

from ..contracts.records import Bounds, CadRecords, EntityRef, Point, Unit
from ..contracts.wire import LayerRole, Overrides
from ..geometry import wcs_to_mm
from .model import Axis, BoundsTuple, Budget, Diagnostics, SNAP, SpatialIndex, XY, ordered_axis, point

Role = Literal["wall", "door", "window", "column", "beam", "structure"]

_ROLE_TOKENS: dict[Role, set[str]] = {
    "wall": {"WALL", "WALLS", "PARTITION", "PARTITIONS", "MASONRY"},
    "door": {"DOOR", "DOORS", "DRS", "DOORWAY", "DOORWAYS"},
    "window": {"WIN", "WIND", "WINDOW", "WINDOWS", "GLAZING"},
    "column": {"COL", "COLS", "COLUMN", "COLUMNS", "PILLAR", "PILLARS"},
    "beam": {"BM", "BMS", "BEAM", "BEAMS"},
    "structure": {"RCC", "CONCRETE", "STRUCTURAL"},
}
_DECORATION = {
    "BORDER", "BORDERS", "DIM", "DIMS", "DIMENSION", "DIMENSIONS", "FURN", "FURNITURE",
    "LEADER", "LEADERS", "SHEET", "SHEETS", "TITLE", "TITLEBLOCK", "VIEWPORT", "VIEWPORTS",
    "DETAIL", "DETAILS", "GRID", "GRIDS", "SYMBOL", "SYMBOLS", "LEGEND", "LANDSCAPE",
    "ELEVATION", "ELEVATIONS", "SECTION", "SECTIONS", "FIXTURE", "FIXTURES",
    "PLUMBING", "ELECTRICAL", "EQUIPMENT",
}
_DECORATIVE_ENTITY_TYPES = {"DIMENSION", "LEADER", "MLEADER", "MULTILEADER", "VIEWPORT", "ATTDEF"}
_WALL_ENTITY_TYPES = {"LINE", "LWPOLYLINE", "POLYLINE", "HATCH", "SOLID", "TRACE"}


def tokens(name: str) -> set[str]:
    return set(re.findall(r"[A-Z]+", name.upper()))


def model_roles(name: str) -> set[Role]:
    names = tokens(name)
    roles = {role for role, keywords in _ROLE_TOKENS.items() if names & keywords}
    if len(roles) > 1:
        roles.discard("structure")
    return roles


def metric_xy(p: Point, unit: Unit) -> XY:
    converted = wcs_to_mm(p, unit)
    return converted["x"], converted["y"]


@dataclass(frozen=True)
class Feature:
    record_id: str
    role: Role
    ref: EntityRef
    entity_type: str
    points: tuple[XY, ...]
    closed: bool
    holes: tuple[tuple[XY, ...], ...] = ()
    arc_center: XY | None = None
    centerline: bool = False
    inferred: bool = False

    def axes(self, minimum: float = 1) -> Iterator[Axis]:
        path = (*self.points, self.points[0]) if self.closed else self.points
        for a, b in zip(path, path[1:]):
            if dist(a, b) >= minimum:
                yield ordered_axis(a, b)

    def geometry(self) -> BaseGeometry:
        path = (*self.points, self.points[0]) if self.closed else self.points
        return LineString(path)


@dataclass(frozen=True)
class Label:
    text: str
    anchor: XY
    ref: EntityRef


def classify(
    records: CadRecords, unit: Unit, overrides: Overrides, diagnostics: Diagnostics,
) -> tuple[list[Feature], list[Label]]:
    roles: dict[str, LayerRole] = {
        key.casefold(): value for key, value in overrides.get("layerRoles", {}).items()
    }
    region = overrides.get("regionWcs")
    crop = box(*metric_bounds(region, unit)) if region else None
    features, labels = [], []
    for record in sorted(records["entities"], key=lambda entity: entity["id"]):
        if record["space"]["kind"] != "model" or record["kind"] in ("ignored", "dimension"):
            continue
        ref = record["ref"]
        layer = record["effectiveLayer"]
        blocks = [step["block"] for step in ref["insertPath"]]
        names = [layer, record["authoredLayer"], *blocks]
        override = roles.get(layer.casefold())
        if (
            record["entityType"] in _DECORATIVE_ENTITY_TYPES
            or override == "ignore"
            or any(tokens(name) & _DECORATION for name in names)
            or any(re.fullmatch(r"\*D\d+", block, re.I) for block in blocks)
        ):
            diagnostics.add("IGNORED_DECORATION", [ref], stage="classification", severity="info")
            continue
        if record["kind"] == "text":
            anchor = metric_xy(record["anchorWcs"], unit)
            if (crop is None or crop.covers(GeometryPoint(anchor))) and not override:
                labels.append(Label(record["text"], anchor, ref))
            continue

        is_path = record["kind"] == "path"
        rings = [record["path"]] if is_path else record["rings"]
        if not rings:
            continue
        outer = tuple(metric_xy(p, unit) for p in rings[0]["pointsWcs"])
        if len(outer) < 2 or len(set(outer)) < 2:
            continue
        center = record.get("arcCenterWcs") if is_path else None
        role_options = {override} if override else set().union(*(model_roles(name) for name in names))
        if not override:
            for block in reversed(blocks):
                block_roles = model_roles(block)
                if len(block_roles) == 1:
                    role_options = block_roles
                    break
        closed = rings[0]["closed"]
        if len(role_options) > 1:
            # The same layer can carry wall strokes, swing arcs, and closed footprints.
            if center and "door" in role_options:
                role_options = {"door"}
            elif closed and len(role_options & {"column", "beam"}) == 1:
                role_options &= {"column", "beam"}
            elif not closed and not blocks and role_options == {"wall", "door"}:
                role_options = {"wall"}
        if len(role_options) > 1:
            diagnostics.add("AMBIGUOUS_ROLE", [ref], stage="classification")
            continue
        role = next(iter(role_options), None)
        # An otherwise unclassified swing is useful only if both wall jambs verify it.
        inferred = center is not None and (role is None or role == "wall") and not override
        if inferred:
            role = "door"
        if role is None:
            continue
        if role == "wall" and record["entityType"] not in _WALL_ENTITY_TYPES:
            diagnostics.add("AMBIGUOUS_ROLE", [ref], stage="classification")
            continue
        feature = Feature(
            record["id"], role, ref, record["entityType"], outer, closed,
            tuple(tuple(metric_xy(p, unit) for p in ring["pointsWcs"]) for ring in rings[1:]),
            metric_xy(center, unit) if center else None,
            bool(tokens(layer) & {"CENTERLINE", "CENTRELINE", "CLINE"}), inferred,
        )
        if crop is None or crop.covers(feature.geometry()):
            features.append(feature)
    return features, labels


def metric_bounds(bounds: Bounds, unit: Unit) -> BoundsTuple:
    return (*metric_xy(bounds["min"], unit), *metric_xy(bounds["max"], unit))


def source_bounds(bounds: BoundsTuple, factor: float) -> Bounds | None:
    x0, y0, x1, y1 = bounds
    if x0 >= x1 or y0 >= y1:
        return None
    return {"min": point((x0 / factor, y0 / factor)), "max": point((x1 / factor, y1 / factor))}


def select_region(
    features: list[Feature], boundary_features: list[Feature], aperture_axes: list[Axis],
    annotation_anchors: list[XY], dimension_anchors: list[XY], budget: Budget, diagnostics: Diagnostics,
) -> tuple[set[str], BoundsTuple | None, bool]:
    walls = [feature for feature in features if feature.role == "wall"]
    if not walls:
        return set(), None, False
    connectors = [feature for feature in boundary_features if feature.role != "wall"]
    geometries = [feature.geometry() for feature in [*walls, *connectors]]
    index = SpatialIndex(geometries, budget)
    parent = list(range(len(geometries)))

    def root(i: int) -> int:
        while i != parent[i]:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, geometry in enumerate(geometries):
        for j in index.nearby(geometry, 600):
            tolerance = 600 if j < len(walls) else SNAP
            if j > i and geometry.distance(geometries[j]) <= tolerance:
                parent[root(j)] = root(i)

    # A drawn aperture can connect interrupted clusters before wall reconstruction.
    # Require evidence at both ends and leave final gap verification to the wall solver.
    for axis in aperture_axes:
        ends = [GeometryPoint(axis.a), GeometryPoint(axis.b)]
        sides = [
            [j for j in index.nearby(end, 200) if end.distance(geometries[j]) <= 200]
            for end in ends
        ]
        if all(sides):
            first = root(sides[0][0])
            for j in (*sides[0], *sides[1]):
                parent[root(j)] = first

    groups = defaultdict(list)
    for i in range(len(walls)):
        groups[root(i)].append(i)
    # Count supporting length without letting duplicate hatch strokes dominate the decision.
    def evidence(group: list[int]) -> tuple[int, int, float]:
        lines = [geometries[i] for i in group]
        limits = list(zip(*(geometry.bounds for geometry in lines)))
        bounds = box(min(limits[0]), min(limits[1]), max(limits[2]), max(limits[3]))
        nearby = bounds.buffer(600)
        budget.spend(len(annotation_anchors) + len(dimension_anchors))
        return (sum(bounds.covers(GeometryPoint(p)) for p in annotation_anchors),
                sum(nearby.covers(GeometryPoint(p)) for p in dimension_anchors),
                union_all(lines).length)

    ranked = [(evidence(group), group) for group in groups.values()]
    strongest_length = max(score[2] for score, _ in ranked)
    plausible = max(2500, strongest_length * 0.25)
    ordered = sorted(ranked, key=lambda entry: (
        entry[0][2] < plausible, -entry[0][0], -entry[0][1], -entry[0][2], entry[1][0],
    ))
    main_evidence, main = ordered[0]
    other_groups = ordered[1:]
    if other_groups:
        from ..geometry.planar import polygonize_lines

        shell = [geometries[i] for i in main]
        limits = list(zip(*(geometry.bounds for geometry in shell)))
        outer_bounds = box(min(limits[0]), min(limits[1]), max(limits[2]), max(limits[3]))
        contained = {group[0] for _, group in other_groups if all(outer_bounds.covers(geometries[i]) for i in group)}
        if contained:
            # A closed shell can contain disconnected room boundaries. Admit those
            # groups only when the main component's drawn enclosure contains them.
            enclosures = list(polygonize_lines(shell).polygons.geoms)
            nested = set()
            for _, group in other_groups:
                if group[0] not in contained:
                    continue
                budget.spend(len(enclosures) * len(group))
                if any(all(enclosure.covers(geometries[i]) for i in group) for enclosure in enclosures):
                    main.extend(group)
                    nested.add(group[0])
            other_groups = [(score, group) for score, group in other_groups if group[0] not in nested]
    competing = [group for score, group in other_groups if score[2] >= plausible and
                 (score[:2] == main_evidence[:2] or
                  (score[0] > 0 and main_evidence[0] > 0) or
                  (main_evidence[0] == 0 and main_evidence[1] - score[1] < 2))]
    if competing:
        diagnostics.add(
            "AMBIGUOUS_REGION", (walls[i].ref for group in [main, *competing] for i in group),
            stage="classification", count=len(competing) + 1,
        )
    elif other_groups:
        excluded = [walls[i].ref for _, group in other_groups for i in group]
        diagnostics.add("IGNORED_DECORATION", excluded, stage="classification", severity="info", count=len(excluded))
    x0, y0, x1, y1 = zip(*(geometries[i].bounds for i in main))
    return {walls[i].record_id for i in main}, (min(x0), min(y0), max(x1), max(y1)), bool(competing)
