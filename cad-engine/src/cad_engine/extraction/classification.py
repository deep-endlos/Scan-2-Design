"""Admit model-space architectural evidence and select one working region."""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass
from math import dist
from typing import TYPE_CHECKING, Literal

from shapely import LineString, Point as GeometryPoint, Polygon, box, union_all
from shapely.geometry.base import BaseGeometry

from ..contracts.records import Bounds, CadRecords, EntityRef, Point, Unit
from ..contracts.wire import LayerRole, MM_PER_UNIT, Overrides
from ..geometry import wcs_to_mm
from ..ingest.architecture import (
    DECORATIVE_ROLES, ArchitecturalObservations, Role as EvidenceRole, named_roles, override_roles,
    wall_pattern_layer,
)
from .model import Axis, BoundsTuple, Budget, Diagnostics, SNAP, SpatialIndex, XY, ordered_axis, point

if TYPE_CHECKING:
    from ..ingest.reader import CadEntity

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


RoleOrigin = Literal[
    "user", "entity_type", "effective_layer", "authored_layer", "insert_name",
    "swing_leaf", "parallel_faces_at_swing", "opening_assembly", "geometry",
]
RoleConfidence = Literal["confirmed", "high", "medium", "low", "conflicting", "unknown"]


@dataclass(frozen=True, slots=True)
class RoleSignal:
    role: EvidenceRole | Literal["ignore"]
    origin: RoleOrigin
    supporting_ids: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class RoleDecision:
    role: EvidenceRole | None
    confidence: RoleConfidence
    signals: tuple[RoleSignal, ...]
    reason: str


def compatible_shape(record: CadEntity, role: EvidenceRole, architecture: ArchitecturalObservations) -> bool:
    if record["kind"] not in ("path", "hatch"):
        return False
    kind = record["entityType"]
    if role == "wall":
        return kind in _WALL_ENTITY_TYPES
    if role == "door":
        return (kind == "ARC" and record["id"] in architecture.swings) or kind in _WALL_ENTITY_TYPES
    if role in ("window", "beam"):
        return kind in _WALL_ENTITY_TYPES
    if role in ("column", "structure"):
        return record["kind"] == "hatch" or record["path"]["closed"]
    return True


def classify_evidence(
    records: CadRecords, layer_roles: dict[str, LayerRole], architecture: ArchitecturalObservations, unit: Unit | None,
) -> dict[str, RoleDecision]:
    """Classify source primitives for downstream V3 consumers."""
    overrides = override_roles(layer_roles)
    lexicon: dict[str, frozenset[EvidenceRole]] = {}
    wall_support: dict[str, set[str]] = defaultdict(set)
    door_support: dict[str, set[str]] = defaultdict(set)
    wall_verified_swings: dict[str, set[str]] = defaultdict(set)
    factor = MM_PER_UNIT[unit] if unit else None
    for swing_id, leaf_id in architecture.leaves.items():
        door_support[swing_id].add(leaf_id)
        door_support[leaf_id].add(swing_id)
    for pair in architecture.wall_pairs:
        for swing_id in pair.swing_ids:
            swing = architecture.swings[swing_id]
            if factor and not (50 <= pair.width * factor <= 650 and pair.overlap * factor >= 1000
                               and 500 <= swing.radius * factor <= 1500):
                continue
            wall_verified_swings[swing_id].update(pair.ids)
            wall_verified_swings[architecture.leaves[swing_id]].update(pair.ids)
            for own, other in (pair.ids, pair.ids[::-1]):
                wall_support[own].update((other, swing_id, architecture.leaves[swing_id]))

    result: dict[str, RoleDecision] = {}
    for record in sorted(records["entities"], key=lambda row: row["id"]):
        record_id = record["id"]
        layer = record["effectiveLayer"]
        override = overrides.get(layer.casefold())
        names: list[tuple[RoleOrigin, str]] = [("effective_layer", layer)]
        if record["authoredLayer"] != layer:
            names.append(("authored_layer", record["authoredLayer"]))
        names.extend(("insert_name", step["block"]) for step in record["ref"]["insertPath"])
        signals: dict[RoleSignal, None] = {}
        if override:
            signals[RoleSignal(override, "user")] = None
        for origin, name in names:
            if name not in lexicon:
                lexicon[name] = named_roles(name)
            for role in sorted(lexicon[name]):
                signals[RoleSignal(role, origin)] = None
        lexical_roles = {signal.role for signal in signals if signal.origin != "user"}
        if peers := door_support.get(record_id):
            signals[RoleSignal("door", "swing_leaf", tuple(sorted(peers)[:20]))] = None
            if faces := wall_verified_swings.get(record_id):
                signals[RoleSignal("door", "opening_assembly", tuple(sorted(faces)[:20]))] = None
        if peers := wall_support.get(record_id):
            signals[RoleSignal("wall", "parallel_faces_at_swing", tuple(sorted(peers)[:20]))] = None

        role: EvidenceRole | None = None
        confidence: RoleConfidence
        if override == "ignore":
            confidence, reason = "confirmed", "user_excluded"
        elif record["kind"] in ("dimension", "text"):
            role = "dimension" if record["kind"] == "dimension" else "annotation"
            signals[RoleSignal(role, "entity_type")] = None
            confidence, reason = "high", "entity_type"
        elif override:
            role, confidence, reason = override, "confirmed", "user_role"
        elif wall_pattern_layer(record):
            role, confidence, reason = "decoration", "high", "wall_pattern_stroke"
        elif lexical_roles & DECORATIVE_ROLES:
            if lexical_roles - DECORATIVE_ROLES:
                confidence, reason = "conflicting", "conflicting_roles"
            else:
                role = next(iter(lexical_roles)) if len(lexical_roles) == 1 else "decoration"
                confidence, reason = "medium", "decorative_context"
        elif record["kind"] == "ignored" and record["reason"] == "decoration":
            role, confidence, reason = "decoration", "high", "entity_type"
            signals[RoleSignal(role, "entity_type")] = None
        else:
            hypotheses = {signal.role for signal in signals if signal.role != "ignore"}
            if len(hypotheses) > 1:
                hypotheses.discard("structure")
            if len(hypotheses) > 1:
                confidence, reason = "conflicting", "conflicting_roles"
            elif not hypotheses:
                confidence, reason = "unknown", "no_role_evidence"
            else:
                hypothesis = next(iter(hypotheses))
                corroborated = not architecture.limited and any(
                    signal.origin in ("opening_assembly", "parallel_faces_at_swing") for signal in signals
                )
                if not compatible_shape(record, hypothesis, architecture):
                    confidence, reason = "conflicting", "incompatible_shape"
                elif (corroborated and factor) or hypothesis in lexical_roles:
                    role, confidence, reason = hypothesis, "medium", "corroborated_geometry" if corroborated else "named_shape"
                else:
                    confidence, reason = "low", "uncorroborated_geometry"
        result[record_id] = RoleDecision(role, confidence, tuple(signals), reason)
    return result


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
    *, include_connected_boundaries: bool = False, ranked_out: list[BoundsTuple] | None = None,
) -> tuple[set[str], BoundsTuple | None, bool]:
    """Choose one floor region. When ``ranked_out`` is given and regions compete,
    it receives the selected region's bounds followed by each competing region's
    bounds in rank order. It is an observation only and never alters the choice."""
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
            # The frame axis sits inside the jamb thickness on many drawings.
            # This proximity joins region evidence only, never wall geometry.
            tolerance = (600 if j < len(walls) else
                         150 if include_connected_boundaries and i < len(walls) else SNAP)
            if j > i and geometry.distance(geometries[j]) <= tolerance:
                parent[root(j)] = root(i)

    # A drawn aperture can connect interrupted clusters before wall reconstruction.
    # Require evidence at both ends and leave final gap verification to the wall solver.
    bridges = []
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
            if include_connected_boundaries:
                near_walls = [{j for j in neighbors if j < len(walls)} for neighbors in sides]
                if all(near_walls) and len(near_walls[0] | near_walls[1]) > 1:
                    bridges.append((sides[0][0], axis.geometry()))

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
    boundaries = defaultdict(list)
    if include_connected_boundaries and other_groups:
        for i in range(len(walls), len(geometries)):
            boundaries[root(i)].append(geometries[i])
        for i, geometry in bridges:
            boundaries[root(i)].append(geometry)
        enclosure_cache = {}

        def encloses(candidate: list[int], inner: list[int]) -> bool:
            key = root(candidate[0])
            connected = boundaries[key]
            if not connected:
                return False
            if key not in enclosure_cache:
                shell = [*(geometries[i] for i in candidate), *connected]
                budget.spend(len(shell))
                # A drawn glazing perimeter can surround a detached service
                # core. Require a void in a thin corridor around that boundary.
                outline = union_all([line.buffer(150, quad_segs=1) for line in shell])
                solids = [outline] if outline.geom_type == "Polygon" else list(getattr(outline, "geoms", ()))
                enclosure_cache[key] = [Polygon(ring).buffer(150) for solid in solids
                                        if solid.geom_type == "Polygon" for ring in solid.interiors]
            holes = enclosure_cache[key]
            budget.spend(len(inner) * len(holes))
            return any(all(hole.covers(geometries[i]) for i in inner) for hole in holes)

        for score, group in other_groups:
            if score[2] >= plausible and encloses(group, main):
                main_evidence, main = score, group
                other_groups = [(s, g) for s, g in ordered if g is not main]
                break
        other_groups = [(s, g) for s, g in other_groups if not encloses(main, g)]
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
    def group_bounds(group: list[int]) -> BoundsTuple:
        extent = group
        if include_connected_boundaries:
            roots = {root(i) for i in group}
            extent = [*group, *(i for i in range(len(walls), len(geometries)) if root(i) in roots)]
        x0, y0, x1, y1 = zip(*(geometries[i].bounds for i in extent))
        return min(x0), min(y0), max(x1), max(y1)

    selected = group_bounds(main)
    if ranked_out is not None and competing:
        ranked_out.extend([selected, *(group_bounds(group) for group in competing)])
    return {walls[i].record_id for i in main}, selected, bool(competing)
