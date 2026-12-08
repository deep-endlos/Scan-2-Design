from collections.abc import Iterator
import math

from ezdxf import path as ezpath
from ezdxf.entities import DXFGraphic, EdgePath, Hatch, LWPolyline, Polyline, PolylinePath, SplineEdge
from ezdxf.math import Matrix44, Vec3
from shapely import Polygon

from ..contracts.records import GeometryPath, Point
from . import limits
from .limits import ExpansionBudget

PATH_TYPES = {"LINE", "LWPOLYLINE", "POLYLINE", "ARC", "CIRCLE", "ELLIPSE", "SOLID", "TRACE"}
CURVE_TOLERANCE = 0.01  # WCS drawing units after applying the complete INSERT transform.
PLANE_TOLERANCE = 1e-7


class UnsupportedCoordinates(ValueError):
    pass


class UnsupportedPath(ValueError):
    pass


def valid_vector(point: Vec3) -> None:
    if not all(math.isfinite(v) and abs(v) <= limits.MAX_COORDINATE for v in point):
        raise UnsupportedCoordinates


def xy(point: Vec3) -> Point:
    valid_vector(point)
    return {"x": point.x, "y": point.y}


def flatten(
    path: ezpath.Path, transform: Matrix44, budget: ExpansionBudget, *, authored_closed: bool = False,
) -> GeometryPath:
    if not len(path) or path.has_sub_paths:
        raise UnsupportedPath
    transformed = path.transform(transform)
    elevation = transformed.start.z
    for point in transformed.control_vertices():
        valid_vector(point)
        if abs(point.z - elevation) > PLANE_TOLERANCE:
            raise UnsupportedCoordinates

    points: list[Point] = []
    for count, vertex in enumerate(transformed.flattening(CURVE_TOLERANCE, segments=4), start=1):
        budget.vertex(count)
        point = xy(vertex)
        if not points or points[-1] != point:
            points.append(point)
    coincident_ends = transformed.start.isclose(transformed.end, rel_tol=0, abs_tol=PLANE_TOLERANCE)
    closed = authored_closed or coincident_ends
    if coincident_ends and len(points) > 1:
        points.pop()
    if len(points) < (3 if closed else 2):
        raise UnsupportedPath
    return {"pointsWcs": points, "closed": closed}


def entity_path(entity: DXFGraphic, transform: Matrix44, budget: ExpansionBudget) -> GeometryPath:
    closed = False
    if isinstance(entity, Polyline):
        limits.check_limit(len(entity.vertices), limits.MAX_PATH_VERTICES)
        if entity.is_polygon_mesh or entity.is_poly_face_mesh or entity.dxf.flags & 6:
            raise UnsupportedPath
        closed = entity.is_closed
    elif isinstance(entity, LWPolyline):
        limits.check_limit(len(entity), limits.MAX_PATH_VERTICES)
        closed = entity.closed
    elif entity.dxftype() in {"CIRCLE", "SOLID", "TRACE"}:
        closed = True
    return flatten(ezpath.make_path(entity), transform, budget, authored_closed=closed)


def edge_loop(boundary: EdgePath) -> bool:
    """Reject disconnected edges before ezdxf's conversion can bridge gaps."""
    endpoints = []
    for edge in boundary.edges:
        if isinstance(edge, SplineEdge):
            if not edge.control_points or not 1 <= edge.degree <= 5:
                return False
            limits.check_limit(len(edge.control_points), limits.MAX_PATH_VERTICES)
        endpoints.append((edge.real_start_point, edge.real_end_point))
    if not endpoints:
        return False
    for first, end in (endpoints[0], endpoints[0][::-1]):
        for start, stop in endpoints[1:]:
            if end.isclose(start, rel_tol=0, abs_tol=PLANE_TOLERANCE):
                end = stop
            elif end.isclose(stop, rel_tol=0, abs_tol=PLANE_TOLERANCE):
                end = start
            else:
                break
        else:
            if end.isclose(first, rel_tol=0, abs_tol=PLANE_TOLERANCE):
                return True
    return False


def hatch_footprints(
    hatch: Hatch, transform: Matrix44, budget: ExpansionBudget,
) -> Iterator[list[GeometryPath]]:
    limits.check_limit(len(hatch.paths.paths), limits.MAX_HATCH_RINGS)
    if hatch.dxf.hatch_style not in (0, 1, 2):
        raise UnsupportedPath
    paths: list[GeometryPath] = []
    polygons: list[Polygon] = []
    for boundary in hatch.paths.rendering_paths(hatch.dxf.hatch_style):
        if isinstance(boundary, PolylinePath):
            limits.check_limit(len(boundary.vertices), limits.MAX_PATH_VERTICES)
            if not boundary.is_closed:
                raise UnsupportedPath
        elif isinstance(boundary, EdgePath):
            limits.check_limit(len(boundary.edges), limits.MAX_PATH_VERTICES)
            if not edge_loop(boundary):
                raise UnsupportedPath
        path = flatten(ezpath.from_hatch_boundary_path(boundary, hatch.ocs(), hatch.dxf.elevation.z), transform, budget)
        if not path["closed"]:
            raise UnsupportedPath
        polygon = Polygon([(p["x"], p["y"]) for p in path["pointsWcs"]])
        if not polygon.is_valid or polygon.is_empty or polygon.area == 0:
            raise UnsupportedPath
        paths.append(path)
        polygons.append(polygon)
    if not paths:
        raise UnsupportedPath

    parents: dict[int, int] = {}
    depths: dict[int, int] = {}
    ordered = sorted(range(len(paths)), key=lambda i: (-polygons[i].area, i))
    for index, child in enumerate(ordered):
        containers = []
        for parent in ordered[:index]:
            outer, inner = polygons[parent], polygons[child]
            if outer.contains_properly(inner):
                containers.append(parent)
            elif not outer.disjoint(inner):
                raise UnsupportedPath
        if containers:
            parents[child] = containers[-1]
        depths[child] = len(containers)
    for index in range(len(paths)):
        if depths[index] % 2 == 0:
            yield [paths[index], *(paths[i] for i, parent in parents.items() if parent == index)]
