"""Polygonize the resolved wall graph and identify interior room annotations."""

import json
import re
import unicodedata
from collections import defaultdict
from math import atan2, dist

from shapely import LinearRing, Point as GeometryPoint, Polygon, orient_polygons, polygonize_full

from .classification import Label
from .model import Axis, Budget, Diagnostics, SpatialIndex, XY, cross, dot, point, vector
from .walls import Run

_ROOM_TERMS = {
    "BED RM": "bedroom", "SIT OUT": "balcony", "DRAWING": "living", "WASH": "utility",
    "DRESS": "other", "CHOWK": "other", "LIV DIN": "living", "VER": "balcony",
    "LIVING": "living", "LIVING HALL": "living", "LOBBY": "passage", "LIVING ROOM": "living", "LOUNGE": "living",
    "BEDROOM": "bedroom", "BED ROOM": "bedroom", "BED": "bedroom", "GUEST BEDROOM": "bedroom",
    "MASTER BEDROOM": "master_bedroom", "MASTER BED ROOM": "master_bedroom",
    "PRIMARY BEDROOM": "master_bedroom", "M BEDROOM": "master_bedroom",
    "KITCHEN": "kitchen", "DINING": "dining", "DINING ROOM": "dining",
    "BATH": "bathroom", "BATHROOM": "bathroom", "BATH ROOM": "bathroom",
    "TOILET": "toilet", "WC": "toilet", "W C": "toilet", "RESTROOM": "toilet",
    "BALCONY": "balcony", "UTILITY": "utility", "UTILITY ROOM": "utility",
    "STUDY": "study", "STUDY ROOM": "study", "POOJA": "pooja", "PUJA": "pooja",
    "STORE": "store", "STORE ROOM": "store", "STORAGE": "store",
    "PASSAGE": "passage", "CORRIDOR": "passage", "HALLWAY": "passage",
    "STAIRCASE": "staircase", "STAIRS": "staircase", "STAIR": "staircase",
    "RECEPTION": "reception", "CABIN": "cabin", "CONFERENCE": "conference",
    "CONFERENCE ROOM": "conference", "MEETING ROOM": "conference",
    "WORKSTATION": "workstation", "WORKSTATIONS": "workstation", "PANTRY": "pantry",
    "OFFICE": "other", "OPEN OFFICE": "other", "PRIVATE OFFICE": "cabin",
}
# Spanish, matched after accent folding (BAÑO -> BANO). Ambiguous single words (SALA) are left out.
_SPANISH_ROOM_TERMS = {
    "SALON": "living", "SALA DE ESTAR": "living", "ESTAR": "living", "ESTAR COMEDOR": "living",
    "SALON COMEDOR": "living", "DORMITORIO": "bedroom", "HABITACION": "bedroom",
    "DORMITORIO PRINCIPAL": "master_bedroom", "COCINA": "kitchen", "COMEDOR": "dining",
    "BANO": "bathroom", "ASEO": "toilet", "TERRAZA": "balcony", "BALCON": "balcony",
    "LAVADERO": "utility", "ESTUDIO": "study", "DESPACHO": "cabin", "PASILLO": "passage",
    "DISTRIBUIDOR": "passage", "VESTIBULO": "passage", "DESPENSA": "pantry", "TRASTERO": "store",
    "ALMACEN": "store", "ESCALERA": "staircase", "SALA DE REUNIONES": "conference", "OFICINA": "other",
}
_ROOM_TERMS.update(_SPANISH_ROOM_TERMS)


def _fold(value: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", value) if not unicodedata.combining(c))


def semantic_label(text: str) -> tuple[str, str] | None:
    found = []
    for line in text.splitlines():
        value = " ".join(line.split())
        if not value or len(value) > 96:
            continue
        normalized = " ".join(re.findall(r"[A-Z0-9]+", _fold(value).upper()))
        normalized = re.sub(r" (?:NO )?\d{1,3}$", "", normalized)
        if normalized in _ROOM_TERMS and (normalized == "LIV DIN" or not re.search(r"[=×'\"/]|\d\s*[-xX]\s*\d", value)):
            found.append((value, _ROOM_TERMS[normalized]))
    return found[0] if found and len(set(found)) == 1 else None


def _base36(value: int) -> str:
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    encoded = ""
    for _ in range(7):
        value, remainder = divmod(value, 36)
        encoded = digits[remainder] + encoded
    return encoded


def room_id(level_id: str, wall_ids: list[str]) -> str:
    # Mirror shared/src/geometry/math.ts stableId for ASCII level/wall IDs.
    text = json.dumps([level_id, wall_ids], separators=(",", ":"), ensure_ascii=True)
    first, second = 2166136261, 0x9e3779b9
    for char in text:
        first = ((first ^ ord(char)) * 16777619) & 0xffffffff
        second = ((second ^ ord(char)) * 1597334677) & 0xffffffff
    return "room_" + _base36(first) + _base36(second)


def _simplify(ring: list[XY]) -> list[XY]:
    epsilon = 1e-7  # shared/src/geometry/math.ts
    ring = [p for i, p in enumerate(ring) if dist(p, ring[(i + 1) % len(ring)]) > epsilon]
    kept = []
    for i, p in enumerate(ring):
        a, b = Axis(ring[i - 1], p), Axis(p, ring[(i + 1) % len(ring)])
        if abs(cross(a.direction, b.direction)) > epsilon or dot(a.direction, b.direction) < 0:
            kept.append(p)
    if not kept:
        return []
    start = min(range(len(kept)), key=kept.__getitem__)
    return kept[start:] + kept[:start]


def _interior_ring(
    ring: LinearRing, edges: dict[tuple[XY, XY], tuple[str, Run]],
    outgoing: dict[tuple[XY, XY], tuple[XY, XY]], budget: Budget,
) -> tuple[list[XY], set[str]]:
    coordinates = list(ring.coords)
    if outgoing:
        start = edge = coordinates[0], coordinates[1]
        coordinates = [start[0]]
        while True:
            budget.spend()
            coordinates.append(edge[1])
            edge = outgoing[edge]
            if edge == start:
                break
    path = [Axis(a, b) for a, b in zip(coordinates, coordinates[1:])]
    walls = [edges[(min(axis.a, axis.b), max(axis.a, axis.b))] for axis in path]
    corners = []
    # Offset to the left of each oriented edge. Match the TypeScript miter/bevel
    # rule so mixed thickness and acute corners seed the same canonical rooms.
    for i, current in enumerate(path):
        previous = path[i - 1]
        previous_half, half = walls[i - 1][1].thickness / 2, walls[i][1].thickness / 2
        a, b = previous.at(previous.length, previous_half), current.at(0, half)
        determinant = cross(previous.direction, current.direction)
        if abs(determinant) > 1e-7:
            t = cross(vector(a, b), current.direction) / determinant
            if abs(t) <= 4 * max(previous_half, half):
                corners.append(previous.at(previous.length + t, previous_half))
                continue
        corners.extend((a, b))
    return _simplify(corners), {wall_id for wall_id, _ in walls}


def _face_successors(walls: list[Run]) -> dict[tuple[XY, XY], tuple[XY, XY]]:
    neighbors: dict[XY, list[XY]] = defaultdict(list)
    for run in walls:
        a, b = run.axis.a, run.axis.b
        neighbors[a].append(b)
        neighbors[b].append(a)
    successor = {}
    for node, adjacent in neighbors.items():
        adjacent.sort(key=lambda p: (atan2(p[1] - node[1], p[0] - node[0]), p))
        for i, from_node in enumerate(adjacent):
            successor[(from_node, node)] = node, adjacent[i - 1]
    return successor


def _open_end_conflicts(walls: list[Run], dangles: list, budget: Budget) -> bool:
    """Treat a free end approaching another wall as a possible incomplete enclosure."""
    incident: dict[XY, set[XY]] = defaultdict(set)
    for run in walls:
        incident[run.axis.a].add(run.axis.b)
        incident[run.axis.b].add(run.axis.a)
    geometry = [run.axis.geometry() for run in walls]
    index = SpatialIndex(geometry, budget)
    for line in dangles:
        for endpoint in line.coords:
            neighbors = incident[endpoint]
            if len(neighbors) != 1:
                continue
            tip = GeometryPoint(endpoint)
            for i in index.nearby(tip, 600):
                axis = walls[i].axis
                if endpoint in (axis.a, axis.b) or neighbors.intersection((axis.a, axis.b)):
                    continue
                if tip.distance(geometry[i]) <= 600:
                    return True
    return False


def extract_rooms(
    walls: list[Run], wall_ids: list[str], level_id: str, labels: list[Label],
    budget: Budget, diagnostics: Diagnostics, *, retain_valid_faces: bool = False,
) -> tuple[list[dict], list[Polygon], bool]:
    if retain_valid_faces:
        budget.spend(len(walls) + len(labels))
    geometry = [run.axis.geometry() for run in walls]
    edges = {(run.axis.a, run.axis.b): (key, run) for key, run in zip(wall_ids, walls)}
    boundary_strips = {
        key: line.buffer(run.thickness / 2 - 1e-7, cap_style="flat")
        for key, run, line in zip(wall_ids, walls, geometry)
    } if retain_valid_faces else {}
    faces, cut_edges, dangles, invalid = polygonize_full(geometry)
    dangling_lines = list(dangles.geoms)
    dangling_walls = set()
    for line in dangling_lines:
        a, b = line.coords[0], line.coords[-1]
        edge = edges.get((min(a, b), max(a, b)))
        if edge:
            dangling_walls.add(edge[0])
    covered_dangles = set()
    outgoing = _face_successors(walls) if dangling_lines else {}

    semantics = [(label, value) for label in labels if (value := semantic_label(label.text))]
    anchors = [GeometryPoint(label.anchor) for label, _ in semantics]
    label_index = SpatialIndex(anchors, budget)
    rooms: list[dict] = []
    polygons: list[Polygon] = []
    invalid_interior = False
    for face in orient_polygons(faces).geoms:
        outline, boundary = _interior_ring(face.exterior, edges, outgoing, budget)
        holes = []
        for interior in face.interiors:
            ring, hole_walls = _interior_ring(interior, edges, outgoing, budget)
            holes.append(ring)
            boundary |= hole_walls
        if len(outline) < 3 or any(len(ring) < 3 for ring in holes):
            diagnostics.add("INCOMPLETE_TOPOLOGY")
            if retain_valid_faces:
                invalid_interior = True
                continue
            return rooms, polygons, False
        room = Polygon(outline, holes)
        if not room.is_valid or not room.exterior.is_ccw or room.area <= 1e-7 or not face.covers(room):
            diagnostics.add("INCOMPLETE_TOPOLOGY")
            if retain_valid_faces:
                invalid_interior = True
                continue
            return rooms, polygons, False
        if retain_valid_faces:
            budget.spend(len(boundary))
            # A miter can fold back into a wall and still form an apparently
            # valid ring (for example, a narrow bay with very thick walls).
            if any(room.intersection(boundary_strips[key]).area > 1e-7 for key in boundary):
                diagnostics.add("INCOMPLETE_TOPOLOGY")
                invalid_interior = True
                continue
        matches = [semantics[i] for i in label_index.nearby(room, 0) if room.contains(anchors[i])]
        values = {value for _, value in matches}
        label, room_type = "", None
        if len(values) == 1:
            label, room_type = next(iter(values))
        elif values:
            diagnostics.add("AMBIGUOUS_ROOM_LABEL", (entry.ref for entry, _ in matches))
        boundary_ids = sorted(boundary)
        covered_dangles.update(boundary & dangling_walls)
        rooms.append({
            "id": room_id(level_id, boundary_ids), "label": label, "type": room_type,
            "polygon": [point(p) for p in outline], "areaSqMm": room.area,
            "boundaryWallIds": boundary_ids,
            **({"holes": [[point(p) for p in ring] for ring in holes]} if holes else {}),
        })
        polygons.append(room)
    incomplete = (
        invalid_interior or not rooms or not cut_edges.is_empty or not invalid.is_empty
        or covered_dangles != dangling_walls or _open_end_conflicts(walls, dangling_lines, budget)
    )
    if incomplete:
        refs = (ref for wall_id, run in edges.values() if wall_id in dangling_walls for ref in run.refs)
        diagnostics.add("INCOMPLETE_TOPOLOGY", refs, count=max(1, len(dangling_lines) + len(cut_edges.geoms) + len(invalid.geoms)))
    return sorted(rooms, key=lambda room: room["id"]), polygons, not incomplete
