"""Source boundary topology for provisional rooms independent of editable wall axes."""

from dataclasses import replace
from collections.abc import Iterator
from math import dist

from shapely import LineString, Point, Polygon, orient_polygons, polygonize_full, union_all

from .classification import Feature, Label
from .model import Axis, Budget, SNAP, SpatialIndex, geometry_id, point, ref_key
from .openings import Hint
from .rooms import semantic_label
from .walls import Run

PRECISION_MM = 0.01
MIN_ROOM_AREA = 1_000_000


def boundary_features(features: list[Feature]) -> list[Feature]:
    result = []
    for feature in features:
        if feature.role in ("wall", "window") and feature.arc_center is None:
            result.append(feature)
        elif feature.role in ("column", "structure") and feature.closed and len(feature.points) >= 3:
            footprint = Polygon(feature.points, feature.holes)
            if footprint.is_valid and footprint.area >= 10_000 and footprint.length <= 60_000:
                result.append(feature)
    return result


def _edges(features: list[Feature]) -> Iterator[tuple[Feature, LineString]]:
    for feature in features:
        rings = [feature, *(replace(feature, points=ring, closed=True) for ring in feature.holes if len(ring) >= 3)]
        for ring in rings:
            for axis in ring.axes(minimum=PRECISION_MM):
                yield feature, axis.geometry()


def _short_connections(lines: list[LineString], index: SpatialIndex) -> Iterator[LineString]:
    """Continue a drawn stroke at most one snap tolerance toward a unique contact."""
    for i, line in enumerate(lines):
        start, end = line.coords
        for axis in (Axis(start, end), Axis(end, start)):
            tip = Point(axis.b)
            neighbors = [j for j in index.nearby(tip, SNAP) if j != i]
            if any(lines[j].distance(tip) <= PRECISION_MM for j in neighbors):
                continue
            extension = LineString([axis.b, axis.at(axis.length + SNAP)])
            targets = []
            for j in neighbors:
                crossing = extension.intersection(lines[j])
                if isinstance(crossing, Point) and not crossing.is_empty:
                    targets.append(crossing.coords[0])
                elif isinstance(crossing, LineString) and not crossing.is_empty:
                    targets.append(min(crossing.coords, key=lambda p: dist(p, axis.b)))
            if targets and all(dist(targets[0], target) <= PRECISION_MM for target in targets):
                yield LineString([axis.b, targets[0]])


def recover_source_rooms(
    features: list[Feature], hints: list[Hint], walls: list[Run], wall_ids: list[str],
    level_id: str, labels: list[Label], known_rooms: list[Polygon], budget: Budget,
) -> tuple[list[dict], list[Polygon]]:
    edges = list(_edges(features))
    lines = [line for _, line in edges]
    line_index = SpatialIndex(lines, budget)

    # A verified door axis can seal a source aperture only when both tips
    # meet drawn linework. Door leaves and arcs never enter polygonization.
    closures = [hint.axis.geometry() for hint in hints if hint.verified and hint.kind in ("door", "opening") and
                all(any(tip.distance(lines[i]) <= PRECISION_MM for i in line_index.nearby(tip, PRECISION_MM))
                    for tip in (Point(hint.axis.a), Point(hint.axis.b)))]

    for line in lines:
        line_index.nearby(line, SNAP)
    noded = union_all([*lines, *closures, *_short_connections(lines, line_index)], grid_size=PRECISION_MM)
    parts = [noded] if isinstance(noded, LineString) else list(noded.geoms)
    polygons, *_ = polygonize_full(parts)

    structural = [Polygon(feature.points, feature.holes) for feature in features
                  if feature.role in ("column", "structure")]
    solids = SpatialIndex(structural, budget)
    existing = SpatialIndex(known_rooms, budget)
    annotations = [(label, value) for label in labels if (value := semantic_label(label.text))]
    anchors = [Point(label.anchor) for label, _ in annotations]
    anchor_index = SpatialIndex(anchors, budget)
    walls_by_ref: dict[str, list[tuple[Run, str]]] = {}
    for wall, wall_id in zip(walls, wall_ids):
        for ref in wall.refs:
            walls_by_ref.setdefault(ref_key(ref), []).append((wall, wall_id))

    rooms, footprints = [], []
    for polygon in sorted(orient_polygons(polygons).geoms, key=lambda face: face.bounds):
        if polygon.area < MIN_ROOM_AREA or polygon.buffer(-300).is_empty:
            continue
        middle = polygon.representative_point()
        if any(structural[i].covers(middle) for i in solids.nearby(middle, 0)):
            continue
        if any(polygon.intersection(known_rooms[i]).area > 0.1 * min(polygon.area, known_rooms[i].area)
               for i in existing.nearby(polygon, 0)):
            continue
        # Thin duplicate strokes and surrounding sheet outlines can also form
        # faces. Require substantial wall support and use room anchors to
        # distinguish mixed-material enclosures from ancillary faces.
        edge = polygon.boundary
        near_edge = edge.buffer(2 * PRECISION_MM)
        source_support, boundary_ids = [], set()
        for i in line_index.nearby(edge, PRECISION_MM):
            feature, line = edges[i]
            if feature.role != "wall":
                continue
            contact = near_edge.intersection(line)
            if contact.length < SNAP:
                continue
            source_support.append(contact)
            for wall, wall_id in walls_by_ref.get(ref_key(feature.ref), []):
                budget.spend()
                if wall.axis.geometry().distance(contact) <= wall.thickness / 2 + SNAP:
                    boundary_ids.add(wall_id)
        if not boundary_ids:
            continue
        matches = {annotations[i][1] for i in anchor_index.nearby(polygon, 0) if polygon.contains(anchors[i])}
        if union_all(source_support).length < edge.length * (0.2 if matches else 0.55):
            continue
        label, room_type = next(iter(matches)) if len(matches) == 1 else ("", None)
        polygon = polygon.simplify(0)
        outline = list(polygon.exterior.coords)[:-1]
        holes = [list(ring.coords)[:-1] for ring in polygon.interiors]
        rooms.append({
            "id": geometry_id("room_", level_id, polygon.normalize().wkb_hex),
            "label": label, "type": room_type, "polygon": [point(p) for p in outline],
            "areaSqMm": polygon.area, "boundaryWallIds": sorted(boundary_ids),
            **({"holes": [[point(p) for p in ring] for ring in holes]} if holes else {}),
        })
        footprints.append(polygon)
    return rooms, footprints
