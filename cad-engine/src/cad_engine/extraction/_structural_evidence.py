"""Internal plan footprints for CAD V3, with evidence-bound vertical state."""

from collections import defaultdict
from dataclasses import dataclass, replace
from math import dist

from shapely import LineString, Polygon

from ..geometry.planar import overlap_ratio, polygonize_lines
from ..ingest.architecture import named_roles
from ..ingest.metadata import insert_key
from ..ingest.normalization import EvidenceRecord, NormalizedEvidence
from ._opening_evidence import _frame_issues, _ordered_issues
from .model import Axis, Budget, SpatialIndex, geometry_id, rounded
from .structure import BeamOverlap, StructuralCandidate, StructuralEvidence, StructuralKind
from .wall_opening_contract import (
    GeometryIssue, Support, UnknownElevation, VerticalEvidence,
    clearance_mm, frame_for, merge_support, region_identity, support_for, validate_axis, validate_elevation,
)

_STRUCTURAL_ROLES = frozenset({"column", "beam", "structure"})


def beam_overlap(
    aperture: Axis, opening_elevation: VerticalEvidence, beam: StructuralCandidate, budget: Budget,
) -> BeamOverlap | None:
    if beam.kind != "beam":
        return None
    budget.spend(len(beam.outline_mm) + sum(map(len, beam.holes_mm)))
    validate_axis(aperture)
    if Polygon(beam.outline_mm, beam.holes_mm).intersection(aperture.geometry()).length <= 0:
        return None
    return BeamOverlap(beam.id, clearance_mm(opening_elevation, beam.elevation, budget))


@dataclass(frozen=True, slots=True)
class _Footprint:
    kind: StructuralKind
    polygon: Polygon
    support: Support


def _footprint(polygon: Polygon, role: str, witnesses: list[EvidenceRecord]) -> _Footprint | None:
    if not polygon.is_valid or polygon.area <= 0:
        return None
    rectangle = polygon.minimum_rotated_rectangle
    a, b, c, _ = list(rectangle.exterior.coords)[:4]
    depth, length = sorted((dist(a, b), dist(b, c)))
    if polygon.area < 0.45 * rectangle.area:
        return None
    if role in ("column", "structure") and 120 <= depth <= length <= 1800 and length / depth <= 2.25:
        return _Footprint("column", polygon.normalize(), support_for(*witnesses))
    if role in ("beam", "structure") and 100 <= depth <= 1200 and 700 <= length <= 30_000 and length / depth >= 2.8:
        return _Footprint("beam", polygon.normalize(), support_for(*witnesses))
    return None


def _group_key(row: EvidenceRecord, role: str) -> tuple:
    path = row.source["ref"]["insertPath"]
    structural_steps = [i for i, step in enumerate(path) if role in named_roles(step["block"])]
    if structural_steps:
        return role, "", insert_key(path[:structural_steps[-1] + 1])
    return role, row.source["effectiveLayer"].casefold(), insert_key(path)


def _open_footprints(
    lines_by_group: dict[tuple, list[tuple[LineString, EvidenceRecord]]], budget: Budget,
) -> list[_Footprint]:
    footprints = []
    for (role, _, _), group in sorted(lines_by_group.items()):
        lines = [line for line, _ in group]
        index = SpatialIndex(lines, budget)
        for line in lines:
            index.nearby(line, 0)
        for polygon in polygonize_lines(lines).polygons.geoms:
            boundary = polygon.boundary
            witnesses = [group[i][1] for i in index.nearby(boundary, 0)
                         if boundary.intersection(lines[i]).length > 1]
            if witnesses and (found := _footprint(polygon, role, witnesses)):
                footprints.append(found)
    return footprints


def _collect(evidence: NormalizedEvidence, budget: Budget, issues: list[GeometryIssue]) -> list[_Footprint]:
    footprints = []
    lines_by_group: dict[tuple, list[tuple[LineString, EvidenceRecord]]] = defaultdict(list)
    structural_rows = []
    for row in sorted(evidence.records, key=lambda row: row.id):
        role = row.semantic.role
        signals = {signal.role for signal in row.semantic.signals}
        traced_outline = (
            row.disposition == "unresolved" and row.reason == "incompatible_shape"
            and row.source["entityType"] in ("LINE", "LWPOLYLINE", "POLYLINE") and len(signals) == 1
            and bool(_STRUCTURAL_ROLES & signals)
        )
        if traced_outline:
            # The semantic pass expects a closed single entity, while a
            # structural outline can be authored as several open entities.
            role = next(iter(signals))
        if role not in _STRUCTURAL_ROLES:
            if row.disposition in ("unresolved", "rejected") and _STRUCTURAL_ROLES & signals:
                state, code = (("unsupported", "UNSUPPORTED_STRUCTURAL_GEOMETRY") if row.disposition == "rejected"
                               else ("unresolved", "UNRESOLVED_STRUCTURAL_ROLE"))
                issues.append(GeometryIssue(state, code, support_for(row)))
            continue
        if row.disposition != "accepted" and not traced_outline:
            if row.disposition in ("unresolved", "rejected"):
                issues.append(GeometryIssue("unresolved", "UNRESOLVED_STRUCTURAL_GEOMETRY", support_for(row)))
            continue
        structural_rows.append(row)
        budget.spend(sum(len(path.points_mm) for path in row.paths_mm))
        if row.paths_mm and row.paths_mm[0].closed and all(path.closed for path in row.paths_mm):
            polygon = Polygon(row.paths_mm[0].points_mm, [path.points_mm for path in row.paths_mm[1:]])
            if found := _footprint(polygon, role, [row]):
                footprints.append(found)
        elif row.source["entityType"] in ("LINE", "LWPOLYLINE", "POLYLINE"):
            for path in row.paths_mm:
                if len(path.points_mm) >= 2:
                    lines_by_group[_group_key(row, role)].append((LineString(path.points_mm), row))

    footprints.extend(_open_footprints(lines_by_group, budget))
    observed = {key for footprint in footprints for key in footprint.support.record_ids}
    for row in structural_rows:
        if row.id not in observed:
            state = "unresolved" if row.paths_mm else "unsupported"
            issues.append(GeometryIssue(state, "INCOMPLETE_STRUCTURAL_FOOTPRINT", support_for(row)))
    return footprints


def _consolidate(footprints: list[_Footprint], budget: Budget) -> list[_Footprint]:
    footprints.sort(key=lambda item: (-item.polygon.area, item.kind, item.polygon.wkb, item.support.record_ids))
    index = SpatialIndex([item.polygon for item in footprints], budget)
    centers = [item.polygon.centroid.coords[0] for item in footprints]
    consumed: set[int] = set()
    result = []
    for i, item in enumerate(footprints):
        if i in consumed:
            continue
        supports = [item.support]
        for j in index.nearby(item.polygon, 0):
            other = footprints[j]
            if j <= i or j in consumed or item.kind != other.kind or dist(centers[i], centers[j]) > 15:
                continue
            if overlap_ratio(item.polygon, other.polygon) >= 0.88:
                supports.append(other.support)
                consumed.add(j)
        result.append(replace(item, support=merge_support(*supports)))
    return result


def structural_evidence(evidence: NormalizedEvidence, budget: Budget) -> StructuralEvidence:
    frame = frame_for(evidence)
    issues = _frame_issues(evidence)
    candidates = []
    if frame.transform is not None:
        budget.spend(len(evidence.records))
        region = region_identity(frame.region)
        for item in _consolidate(_collect(evidence, budget, issues), budget):
            outline = tuple(map(rounded, list(item.polygon.exterior.coords)[:-1]))
            holes = tuple(tuple(map(rounded, list(ring.coords)[:-1])) for ring in item.polygon.interiors)
            # V3 normalization maps paths to XY and publishes no authored
            # vertical extent or vertical datum. Carry that evidence gap.
            elevation = UnknownElevation("no_elevation_data", item.support.source_refs)
            validate_elevation(elevation, budget)
            candidate_id = geometry_id(
                item.kind + "_candidate_", frame.source.sha256, frame.transform.unit,
                frame.transform.mm_per_drawing_unit, frame.transform.origin_wcs, region, outline, holes,
            )
            candidates.append(StructuralCandidate(candidate_id, item.kind, outline, holes, item.support, elevation))
    return StructuralEvidence(frame, "review_required" if issues else "ok",
                              tuple(sorted(candidates, key=lambda item: item.id)), _ordered_issues(issues))
