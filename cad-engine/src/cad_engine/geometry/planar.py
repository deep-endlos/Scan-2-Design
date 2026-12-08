"""Generic GEOS operations on XY coordinates in one caller-selected unit."""

from collections.abc import Iterable
from dataclasses import dataclass
import math

from shapely import (
    GeometryCollection, LineString, Polygon, STRtree, get_dimensions, hausdorff_distance, is_valid_reason,
    line_merge, make_valid, polygonize_full, remove_repeated_points, snap, union_all,
)
from shapely.geometry.base import BaseGeometry


def _tolerance(value: float) -> None:
    if not math.isfinite(value) or value < 0:
        raise ValueError("Tolerance must be finite and nonnegative.")


class SpatialIndex:
    """Return stable indices into the original geometry sequence."""

    def __init__(self, geometries: Iterable[BaseGeometry]):
        self._tree = STRtree(tuple(geometries))

    def intersecting(self, geometry: BaseGeometry) -> tuple[int, ...]:
        return tuple(sorted(map(int, self._tree.query(geometry, predicate="intersects"))))

    def within(self, geometry: BaseGeometry, distance: float) -> tuple[int, ...]:
        _tolerance(distance)
        return tuple(sorted(map(int, self._tree.query(geometry, predicate="dwithin", distance=distance))))


def intersection(a: BaseGeometry, b: BaseGeometry) -> BaseGeometry:
    return a.intersection(b)


def distance(a: BaseGeometry, b: BaseGeometry) -> float:
    return a.distance(b)


def overlap_ratio(a: BaseGeometry, b: BaseGeometry) -> float:
    """Area intersection over union, with zero for area-less inputs."""
    common = a.intersection(b).area
    total = a.area + b.area - common
    return common / total if total > 0 else 0.0


def snap_to_reference(geometry: BaseGeometry, reference: BaseGeometry, tolerance: float) -> BaseGeometry:
    """Snap toward reference vertices. Preserve the input if it would collapse or become invalid."""
    _tolerance(tolerance)
    if tolerance == 0 or geometry.is_empty or reference.is_empty:
        return geometry
    snapped = remove_repeated_points(snap(geometry, reference, tolerance))
    if snapped.is_empty or not snapped.is_valid or get_dimensions(snapped) != get_dimensions(geometry):
        return geometry
    return snapped


def merge_collinear(lines: Iterable[LineString]) -> tuple[LineString, ...]:
    """Node overlaps and crossings. Dissolve exact straight runs between graph junctions."""
    merged = line_merge(union_all(tuple(lines)))
    if merged.is_empty:
        return ()
    parts = (merged,) if isinstance(merged, LineString) else merged.geoms
    result = []
    for part in parts:
        points = list(part.simplify(0).coords)
        result.extend(LineString([a, b]).normalize() for a, b in zip(points, points[1:]))
    return tuple(sorted(result, key=lambda line: tuple(line.coords)))


@dataclass(frozen=True, slots=True)
class Polygonization:
    polygons: GeometryCollection
    cut_edges: GeometryCollection
    dangles: GeometryCollection
    invalid_rings: GeometryCollection


def polygonize_lines(lines: Iterable[LineString]) -> Polygonization:
    """Node linework and return polygons plus GEOS topology diagnostics."""
    noded = union_all(tuple(lines))
    parts = [noded] if isinstance(noded, LineString) else list(noded.geoms)
    return Polygonization(*polygonize_full(parts))


def oriented_footprint(geometry: BaseGeometry) -> Polygon | None:
    rectangle = geometry.minimum_rotated_rectangle
    return rectangle.normalize() if isinstance(rectangle, Polygon) and not rectangle.is_empty else None


def validity_reason(geometry: BaseGeometry) -> str | None:
    return None if geometry.is_valid else is_valid_reason(geometry)


def repair_geometry(geometry: BaseGeometry) -> BaseGeometry:
    """Explicitly repair an invalid shape. Callers decide which output types to accept."""
    return make_valid(geometry)


def duplicate_geometry(a: BaseGeometry, b: BaseGeometry, tolerance: float) -> bool:
    """Compare topological equality or symmetric Hausdorff distance in the input unit."""
    _tolerance(tolerance)
    if a.is_empty or b.is_empty or get_dimensions(a) != get_dimensions(b):
        return False
    return a.equals(b) or (tolerance > 0 and hausdorff_distance(a, b, densify=0.25) <= tolerance)
