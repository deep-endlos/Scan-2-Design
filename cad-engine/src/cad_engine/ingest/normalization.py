"""Typed CAD V3 evidence over the verified V1 ingestion records."""

from collections import Counter, defaultdict
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path
from time import perf_counter
from typing import Literal

from ..contracts.records import Bounds, EntityRef, GeometryPath, Point, Unit
from ..contracts.wire import IngestedDrawing, MM_PER_UNIT, Overrides, Request
from ..diagnostics import EngineError
from ..extraction.classification import RoleDecision, classify_evidence
from .architecture import DECORATIVE_ROLES, XY, collect_architecture, xy
from .metadata import EntityDetails, InsertKey, MatrixValues, drawing_metadata, insert_key
from .reader import CadEntity, read_dxf
from .units import UnitDecision, resolve_units

Disposition = Literal["accepted", "excluded", "rejected", "unresolved"]
StageName = Literal["read", "unit_inference", "classification", "normalization"]
Reason = Literal["AMBIGUOUS_UNITS", "AMBIGUOUS_REGION", "AMBIGUOUS_ROLE", "EVIDENCE_SEARCH_LIMIT"]


@dataclass(frozen=True, slots=True)
class SourceIdentity:
    sha256: str
    size_bytes: int
    dxf_revision: str
    source_kind: Literal["dxf", "dwg"]
    original_sha256: str | None


@dataclass(frozen=True, slots=True)
class CoordinateTransform:
    unit: Unit
    mm_per_drawing_unit: float
    origin_wcs: XY

    def to_mm(self, point: Point) -> XY:
        x, y = self.origin_wcs
        return (point["x"] - x) * self.mm_per_drawing_unit, (point["y"] - y) * self.mm_per_drawing_unit

    def to_wcs(self, point: XY) -> Point:
        x, y = self.origin_wcs
        return {"x": x + point[0] / self.mm_per_drawing_unit, "y": y + point[1] / self.mm_per_drawing_unit}


@dataclass(frozen=True, slots=True)
class RegionDecision:
    status: Literal["selected", "unresolved"]
    bounds_wcs: Bounds | None


@dataclass(frozen=True, slots=True)
class MetricPath:
    points_mm: tuple[XY, ...]
    closed: bool


@dataclass(frozen=True, slots=True)
class EvidenceRecord:
    source: CadEntity
    details: EntityDetails | None
    disposition: Disposition
    reason: str
    semantic: RoleDecision
    paths_mm: tuple[MetricPath, ...] = ()
    anchor_mm: XY | None = None
    arc_center_mm: XY | None = None
    duplicate_of: str | None = None
    duplicate_refs: tuple[EntityRef, ...] = ()

    @property
    def id(self) -> str:
        return self.source["id"]

    @property
    def source_refs(self) -> tuple[EntityRef, ...]:
        return (self.source["ref"], *self.duplicate_refs)


@dataclass(frozen=True, slots=True)
class StageObservation:
    name: StageName
    elapsed_ms: int
    input_count: int
    output_count: int
    rejected_count: int = 0
    excluded_count: int = 0
    unresolved_count: int = 0
    candidate_count: int | None = None
    error_code: str | None = None


@dataclass(frozen=True, slots=True)
class DiagnosticExample:
    code: str
    count: int
    source_refs: tuple[EntityRef, ...]


@dataclass(frozen=True, slots=True)
class NormalizedEvidence:
    source: SourceIdentity
    unit: UnitDecision
    transform: CoordinateTransform | None
    region: RegionDecision
    records: tuple[EvidenceRecord, ...]
    insert_matrices: dict[InsertKey, MatrixValues]
    stages: tuple[StageObservation, ...]
    diagnostics: tuple[DiagnosticExample, ...]
    review_reasons: tuple[Reason, ...]

    def insert_chain(self, ref: EntityRef) -> tuple[MatrixValues | None, ...]:
        """Return cumulative block-to-WCS matrices, ordered outermost to innermost."""
        key = insert_key(ref["insertPath"])
        return tuple(self.insert_matrices.get(key[:depth]) for depth in range(1, len(key) + 1))


StageObserver = Callable[[StageObservation], None]
RoleRefiner = Callable[[CadEntity, RoleDecision], RoleDecision]
MAX_EXAMPLES = 20


def elapsed_ms(started: float) -> int:
    return round((perf_counter() - started) * 1000)


def paths_wcs(record: CadEntity) -> tuple[GeometryPath, ...]:
    if record["kind"] == "path":
        return (record["path"],)
    if record["kind"] == "hatch":
        return tuple(record["rings"])
    return ()


def region_status(paths: tuple[GeometryPath, ...], anchor: Point | None, region: Bounds | None) -> str | None:
    if region is None:
        return None
    points = [point for path in paths for point in path["pointsWcs"]]
    if anchor is not None:
        points.append(anchor)
    if not points:
        return None
    inside = [region["min"][axis] <= min(point[axis] for point in points) and
              max(point[axis] for point in points) <= region["max"][axis] for axis in ("x", "y")]
    if all(inside):
        return None
    if any(max(point[axis] for point in points) < region["min"][axis] or
           min(point[axis] for point in points) > region["max"][axis] for axis in ("x", "y")):
        return "outside_region"
    return "region_boundary"


def canonical_path(path: GeometryPath) -> tuple[bool, tuple[XY, ...]]:
    points = tuple(map(xy, path["pointsWcs"]))
    if not path["closed"]:
        return False, min(points, points[::-1])
    # Rebase unique ring minima so equivalent closed polylines can start on different vertices.
    # Repeated minima in malformed rings use exact sequence/reversal only.
    anchor = min(points)
    if points.count(anchor) != 1:
        return True, min(points, points[::-1])
    index = points.index(anchor)
    ordered = points[index:] + points[:index]
    return True, min(ordered, (anchor, *ordered[:0:-1]))


def normalize_record(
    source: CadEntity, details: EntityDetails | None, semantic: RoleDecision,
    transform: CoordinateTransform | None, region: Bounds | None,
) -> EvidenceRecord:
    paths = paths_wcs(source)
    anchor = source["anchorWcs"] if source["kind"] == "text" else details.dimension_anchor_wcs if details else None
    center = source.get("arcCenterWcs") if source["kind"] == "path" else None
    degenerate = any(
        len(set(map(xy, path["pointsWcs"]))) < (3 if path["closed"] else 2)
        for path in paths
    )
    regional = region_status(paths, anchor, region)
    disposition: Disposition
    if source["space"]["kind"] != "model":
        disposition, reason = "excluded", "outside_model_space"
    elif source["kind"] == "ignored" and source["reason"] != "decoration":
        disposition, reason = "rejected", (details.ingestion_code if details else None) or source["reason"]
    elif degenerate or (source["kind"] in ("path", "hatch") and not paths):
        disposition, reason = "rejected", "DEGENERATE_GEOMETRY"
    elif regional == "outside_region" or semantic.reason == "user_excluded" or semantic.role in DECORATIVE_ROLES:
        disposition, reason = "excluded", "outside_region" if regional == "outside_region" else semantic.reason
    elif regional:
        disposition, reason = "unresolved", regional
    elif semantic.role is None:
        disposition, reason = "unresolved", semantic.reason
    else:
        disposition, reason = "accepted", semantic.reason

    metrics = tuple(
        MetricPath(tuple(map(transform.to_mm, path["pointsWcs"])), path["closed"]) for path in paths
    ) if transform else ()
    return EvidenceRecord(
        source, details, disposition, reason, semantic, metrics,
        transform.to_mm(anchor) if anchor is not None and transform else None,
        transform.to_mm(center) if center is not None and transform else None,
    )


def normalize_drawing(
    drawing: IngestedDrawing, overrides: Overrides | None = None, *,
    observe: StageObserver | None = None,
    refine_role: RoleRefiner | None = None,
    recognized_region: Bounds | None = None,
) -> NormalizedEvidence:
    """Build reusable local evidence from a drawing returned by read_dxf."""
    metadata = drawing_metadata(drawing)
    if metadata is None or metadata.artifact is None:
        raise EngineError("ARTIFACT_MISMATCH")
    artifact = metadata.artifact
    source = SourceIdentity(
        artifact["sha256"], artifact["sizeBytes"], artifact["dxfRevision"], artifact["sourceKind"],
        artifact["conversion"]["originalSha256"] if "conversion" in artifact else None,
    )
    choices = overrides or {}
    records = drawing["records"]
    count = len(records["entities"])
    stages: list[StageObservation] = []

    def emit(stage: StageObservation) -> None:
        stages.append(stage)
        if observe:
            observe(stage)

    started = perf_counter()
    layer_roles = choices.get("layerRoles", {})
    architecture = collect_architecture(records, layer_roles)
    unit = resolve_units(drawing, choices.get("unit"), architecture=architecture)
    emit(StageObservation("unit_inference", elapsed_ms(started), count, int(unit.unit is not None),
                          unresolved_count=int(unit.unit is None), candidate_count=len(unit.ranked)))

    started = perf_counter()
    semantics = classify_evidence(records, layer_roles, architecture, unit.unit)
    if refine_role is not None:
        for entity in records["entities"]:
            key = entity["id"]
            semantics[key] = refine_role(entity, semantics[key])
    semantic_counts = Counter(
        "excluded" if decision.reason == "user_excluded" or decision.role in DECORATIVE_ROLES
        else "unresolved" if decision.role is None else "accepted"
        for decision in semantics.values()
    )
    emit(StageObservation("classification", elapsed_ms(started), count, semantic_counts["accepted"],
                          excluded_count=semantic_counts["excluded"], unresolved_count=semantic_counts["unresolved"],
                          candidate_count=architecture.candidate_count))

    started = perf_counter()
    bounds = records["modelBoundsWcs"]
    origin = xy(bounds["min"]) if bounds is not None else (0.0, 0.0)
    transform = CoordinateTransform(unit.unit, MM_PER_UNIT[unit.unit], origin) if unit.unit else None
    region = choices.get("regionWcs", recognized_region)
    output = []
    representatives: dict[tuple, str] = {}
    duplicates: dict[str, list[EntityRef]] = defaultdict(list)
    reasons: Counter[str] = Counter()
    examples: dict[str, list[EntityRef]] = defaultdict(list)
    for entity in sorted(records["entities"], key=lambda row: row["id"]):
        record_id = entity["id"]
        row = normalize_record(entity, metadata.entities.get(record_id), semantics[record_id], transform, region)
        if row.disposition in ("accepted", "unresolved") and (paths := paths_wcs(entity)):
            key = (entity["entityType"], row.semantic.role, row.semantic.reason, row.reason,
                   entity["effectiveLayer"].casefold(), tuple(canonical_path(path) for path in paths),
                   row.arc_center_mm if transform else entity.get("arcCenterWcs") and xy(entity["arcCenterWcs"]))
            primary = representatives.setdefault(key, record_id)
            if primary != record_id:
                duplicates[primary].append(entity["ref"])
                row = replace(row, disposition="excluded", reason="duplicate_geometry", duplicate_of=primary)
        output.append(row)
        if row.disposition != "accepted":
            reasons[row.reason] += 1
            if len(examples[row.reason]) < MAX_EXAMPLES:
                examples[row.reason].append(entity["ref"])
    rows = tuple(replace(row, duplicate_refs=tuple(duplicates[row.id])) if row.id in duplicates else row for row in output)
    counts = Counter(row.disposition for row in rows)
    emit(StageObservation("normalization", elapsed_ms(started), count, counts["accepted"], counts["rejected"],
                          counts["excluded"], counts["unresolved"]))

    review: list[Reason] = []
    if unit.unit is None:
        review.append("AMBIGUOUS_UNITS")
    if region is None or reasons["region_boundary"]:
        review.append("AMBIGUOUS_REGION")
    if counts["unresolved"] > reasons["region_boundary"]:
        review.append("AMBIGUOUS_ROLE")
    if architecture.limited:
        review.append("EVIDENCE_SEARCH_LIMIT")
    diagnostics = tuple(DiagnosticExample(code, reasons[code], tuple(examples[code])) for code in sorted(examples))
    return NormalizedEvidence(
        source, unit, transform, RegionDecision("selected" if region else "unresolved", region),
        rows, metadata.insert_matrices, tuple(stages), diagnostics, tuple(review),
    )


def normalize_dxf(path: Path, request: Request, *, observe: StageObserver | None = None) -> NormalizedEvidence:
    """Verify/read the artifact and build evidence, reporting even a controlled read failure."""
    started = perf_counter()
    try:
        drawing = read_dxf(path, request)
    except EngineError as error:
        if observe:
            observe(StageObservation("read", elapsed_ms(started), 1, 0, rejected_count=1, error_code=error.code))
        raise
    read = StageObservation("read", elapsed_ms(started), 1, len(drawing["records"]["entities"]))
    if observe:
        observe(read)
    result = normalize_drawing(drawing, request.get("overrides"), observe=observe)
    return replace(result, stages=(read, *result.stages))
