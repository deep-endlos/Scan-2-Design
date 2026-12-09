"""Find architectural structural footprints for the existing review workflow."""

from collections import defaultdict
from dataclasses import dataclass, replace
from math import atan2, degrees, dist
from typing import TYPE_CHECKING, Literal

from shapely import Point as GeometryPoint, Polygon

from ..contracts.records import EntityRef
from .classification import Feature
from .model import Budget, Diagnostics, SNAP, SpatialIndex, XY, geometry_id, point, ref_key, refs_union, rounded
from .walls import Run

if TYPE_CHECKING:
    from ..ingest.normalization import NormalizedEvidence
    from .model import Axis
    from .wall_opening_contract import Decision, Frame, GeometryIssue, Support, VerticalEvidence

StructuralKind = Literal["column", "beam"]


@dataclass(frozen=True, slots=True)
class StructuralCandidate:
    id: str
    kind: StructuralKind
    outline_mm: tuple[XY, ...]
    holes_mm: tuple[tuple[XY, ...], ...]
    support: "Support"
    elevation: "VerticalEvidence"


@dataclass(frozen=True, slots=True)
class StructuralEvidence:
    frame: "Frame"
    decision: "Decision"
    candidates: tuple[StructuralCandidate, ...]
    issues: tuple["GeometryIssue", ...]


@dataclass(frozen=True, slots=True)
class BeamOverlap:
    beam_id: str
    clearance_mm: float | None


def extract_structural_evidence(evidence: "NormalizedEvidence", budget: Budget) -> "StructuralEvidence":
    """Extract V3 structural footprints independently of walls and openings."""
    from ._structural_evidence import structural_evidence

    return structural_evidence(evidence, budget)


def opening_beam_overlap(
    aperture: "Axis", opening_elevation: "VerticalEvidence", beam: "StructuralCandidate", budget: Budget,
) -> "BeamOverlap | None":
    """Describe XY overlap and the independently verified vertical clearance."""
    from ._structural_evidence import beam_overlap

    return beam_overlap(aperture, opening_elevation, beam, budget)

SUGGESTED_CEILING_MM = 2700


@dataclass(frozen=True)
class Footprint:
    kind: str
    polygon: Polygon
    center: XY
    width: float
    depth: float
    rotation: float
    refs: tuple[EntityRef, ...]


def _footprint(feature: Feature) -> Footprint | None:
    if not feature.closed or len(feature.points) < 3:
        return None
    polygon = Polygon(feature.points, feature.holes)
    if not polygon.is_valid or polygon.area <= 0:
        return None
    from ..geometry.planar import oriented_footprint

    rectangle = oriented_footprint(polygon)
    if rectangle is None or polygon.area / rectangle.area < 0.7:
        return None
    a, b, c, _ = list(rectangle.exterior.coords)[:4]
    width, depth = dist(a, b), dist(b, c)
    if width < depth:
        a, b = b, c
        width, depth = depth, width
    if feature.role == "column":
        if not 150 <= depth <= width <= 1500 or width / depth > 2.75:
            return None
    elif not (150 <= depth <= 900 and 800 <= width <= 20_000 and width / depth >= 2.5):
        return None
    rotation = degrees(atan2(b[1] - a[1], b[0] - a[0])) % 180
    return Footprint(feature.role, polygon, rounded(rectangle.centroid.coords[0]), width, depth, rotation, (feature.ref,))


def _outlined_structures(features: list[Feature], budget: Budget) -> list[Footprint]:
    """Recover bounded named structural outlines from connected open strokes."""
    from ..geometry.planar import polygonize_lines

    groups: dict[str, list] = defaultdict(list)
    for feature in features:
        if feature.role in ("column", "beam") and not feature.closed and feature.arc_center is None:
            for axis in feature.axes():
                groups[feature.role].append((axis.geometry(), feature))
    result = []
    for group in groups.values():
        lines = [line for line, _ in group]
        index = SpatialIndex(lines, budget)
        # Charge intersecting candidates before GEOS nodes the linework.
        for line in lines:
            index.nearby(line, 0)
        for polygon in polygonize_lines(lines).polygons.geoms:
            witnesses = [group[i][1] for i in index.nearby(polygon, 0)
                         if polygon.boundary.intersection(lines[i]).length > 1]
            if witnesses:
                outline = replace(witnesses[0], points=tuple(polygon.exterior.coords)[:-1], closed=True,
                                  holes=tuple(tuple(ring.coords)[:-1] for ring in polygon.interiors))
                footprint = _footprint(outline)
                if footprint:
                    result.append(replace(footprint, refs=refs_union(feature.ref for feature in witnesses)))
    return result


def extract_structure(
    features: list[Feature], walls: list[Run], rooms: list[Polygon], budget: Budget,
    diagnostics: Diagnostics,
) -> list[dict]:
    from ..geometry.planar import overlap_ratio

    wall_geometry = [wall.axis.geometry() for wall in walls]
    wall_index = SpatialIndex(wall_geometry, budget)
    room_index = SpatialIndex(rooms, budget)
    footprints = [found for feature in features if feature.role in ("column", "beam") and (found := _footprint(feature))]
    footprints.extend(_outlined_structures(features, budget))
    candidates = []
    for footprint in footprints:
        footprint_shape = footprint.polygon
        center = GeometryPoint(footprint.center)
        related = any(
            rooms[i].covers(center) or rooms[i].boundary.distance(footprint_shape) <= SNAP
            for i in room_index.nearby(footprint_shape, SNAP)
        )
        if not related:
            related = any(
                wall_geometry[i].distance(footprint_shape) <= walls[i].thickness / 2 + 120
                for i in wall_index.nearby(footprint_shape, 420)
            )
        if related:
            candidates.append(footprint)
        else:
            diagnostics.add("IGNORED_DECORATION", footprint.refs, stage="classification", severity="info")

    # Prefer the dominant outline when an outline and its coincident hatch overlap.
    # The center and overlap limits keep neighboring columns separate.
    candidates.sort(key=lambda fp: (-fp.polygon.area, fp.center, fp.kind, ref_key(fp.refs[0])))
    index = SpatialIndex([fp.polygon for fp in candidates], budget)
    consumed: set[int] = set()
    retained = []
    for i, footprint in enumerate(candidates):
        if i in consumed:
            continue
        refs = [footprint.refs]
        for j in index.nearby(footprint.polygon, 0):
            other = candidates[j]
            if j <= i or j in consumed or footprint.kind != other.kind or dist(footprint.center, other.center) > 15:
                continue
            if overlap_ratio(footprint.polygon, other.polygon) >= 0.88:
                refs.append(other.refs)
                consumed.add(j)
        retained.append(replace(footprint, refs=refs_union(*refs)))

    result = []
    for footprint in retained:
        beam = footprint.kind == "beam"
        refs = [ref_key(ref) for ref in footprint.refs]
        diagnostics.add("MISSING_DIMENSION", footprint.refs, severity="info")
        result.append({
            "id": geometry_id(footprint.kind + "_", footprint.center, round(footprint.width, 6),
                              round(footprint.depth, 6), round(footprint.rotation, 6)),
            "kind": footprint.kind,
            "geometry": {
                "shape": "rect", "center": point(footprint.center), "widthMm": footprint.width,
                "depthMm": footprint.depth, "rotationDeg": footprint.rotation,
            },
            "elevation": {
                "bottomMm": SUGGESTED_CEILING_MM - footprint.depth if beam else 0,
                "topMm": SUGGESTED_CEILING_MM,
            },
            "status": "suggested", "detectedBy": "heuristic", "confidence": 0.85,
            "reason": "CAD footprint " + "+".join(refs[:20]) + ". Confirm the provisional elevation.",
        })
    return result
