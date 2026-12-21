import math
import re
from typing import Literal, NotRequired, Protocol, TypedDict, cast

from .records import Bounds, CadRecords, EntityRef, Unit, WallMode
from ..diagnostics import EngineError

SCHEMA_VERSION = 1
DXF_MAX_BYTES = 100 * 1024 * 1024
REQUEST_MAX_BYTES = 128 * 1024
RESPONSE_MAX_BYTES = 8 * 1024 * 1024
MM_PER_UNIT: dict[Unit, float] = {"in": 25.4, "ft": 304.8, "mm": 1, "cm": 10, "m": 1000}
Operation = Literal["inspect", "extract"]
LayerRole = Literal["wall", "door", "window", "column", "beam", "ignore"]


class Conversion(TypedDict):
    provider: Literal["libredwg", "libredwg-web", "acadsharp"]
    providerVersion: str
    originalSha256: str
    originalRevision: str


class Artifact(TypedDict):
    sourceKind: Literal["dxf", "dwg"]
    sha256: str
    sizeBytes: int
    dxfRevision: str
    conversion: NotRequired[Conversion]


class Context(TypedDict):
    projectId: str
    sourceId: str
    jobId: str
    attempt: int
    baseVersion: int | None
    artifact: Artifact


class Overrides(TypedDict, total=False):
    manualLayerReview: Literal[True]
    unit: Unit
    wallMode: WallMode
    regionWcs: Bounds
    layerRoles: dict[str, LayerRole]


class Request(TypedDict):
    schemaVersion: Literal[1]
    operation: Operation
    context: Context
    overrides: NotRequired[Overrides]


ReviewCode = Literal[
    "AMBIGUOUS_UNITS", "AMBIGUOUS_REGION", "AMBIGUOUS_WALL_MODE", "AMBIGUOUS_ROLE",
    "AMBIGUOUS_OPENING", "MISSING_DIMENSION", "AMBIGUOUS_ROOM_LABEL", "INCOMPLETE_TOPOLOGY",
]


class Diagnostic(TypedDict):
    code: ReviewCode | Literal[
        "UNSUPPORTED_ENTITY", "UNSUPPORTED_COORDINATES", "UNRESOLVED_BLOCK",
        "DEGENERATE_GEOMETRY", "UNSUPPORTED_HATCH", "IGNORED_DECORATION",
    ]
    stage: Literal["ingestion", "classification", "extraction"]
    severity: Literal["info", "warning", "error"]
    count: int
    examples: list[EntityRef]


class InspectionUnit(TypedDict):
    unit: Unit
    evidence: list[Literal["header", "dimension", "geometry", "user"]]


class LayerInventory(TypedDict):
    name: str
    modelEntityCount: int
    paperEntityCount: int


class Inspection(TypedDict):
    modelBoundsWcs: Bounds | None
    suggestedUnits: list[InspectionUnit]
    suggestedWallMode: WallMode | None
    suggestedRegionWcs: Bounds | None
    # Additive, V3 review only: competing floor regions, best first, the first
    # equal to suggestedRegionWcs.
    candidateRegionsWcs: NotRequired[list[Bounds]]
    layers: list[LayerInventory]


class Measurement(TypedDict):
    unit: Unit
    mmPerDrawingUnit: float


class Registration(TypedDict):
    sourceId: str
    dxfSha256: str
    space: Literal["model"]
    measurement: Measurement


class InspectionReady(TypedDict):
    status: Literal["ok"]
    diagnostics: list[Diagnostic]
    inspection: Inspection


class ExtractionReady(TypedDict):
    status: Literal["ok"]
    diagnostics: list[Diagnostic]
    registration: Registration
    # Canonical validation lives in the TypeScript boundary.
    document: dict


class ReviewRequired(TypedDict):
    status: Literal["review_required"]
    diagnostics: list[Diagnostic]
    inspection: Inspection
    reasons: list[ReviewCode]


class IngestedDrawing(TypedDict):
    records: CadRecords
    diagnostics: list[Diagnostic]


class InspectOperation(Protocol):
    def __call__(self, drawing: IngestedDrawing, request: Request) -> InspectionReady | ReviewRequired: ...


class ExtractOperation(Protocol):
    def __call__(self, drawing: IngestedDrawing, request: Request) -> ExtractionReady | ReviewRequired: ...


def _require(condition: bool) -> None:
    if not condition:
        raise EngineError("INVALID_REQUEST")


def _object(value: object, required: set[str], optional: set[str] | None = None) -> dict:
    _require(isinstance(value, dict))
    value = cast(dict, value)
    _require(required <= value.keys() <= required | (optional or set()))
    return value


def _identifier(value: object) -> bool:
    return isinstance(value, str) and 1 <= len(value.encode("utf-16-le", errors="surrogatepass")) // 2 <= 128


def _matches(value: object, pattern: str) -> bool:
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def _positive_int(value: object, maximum: int = 2**53 - 1) -> bool:
    return type(value) is int and 1 <= value <= maximum


def _valid_point(value: object) -> dict:
    point = _object(value, {"x", "y"})
    for coordinate in point.values():
        _require(type(coordinate) in (float, int))
        _require(abs(coordinate) <= float("1.7976931348623157e308") and math.isfinite(coordinate))
    return point


def parse_request(value: object, operation: Operation) -> Request:
    fields = {"schemaVersion", "operation", "context"}
    if operation == "extract":
        fields.add("overrides")
    request = _object(value, fields)
    _require(type(request["schemaVersion"]) is int and request["schemaVersion"] == SCHEMA_VERSION)
    _require(request["operation"] == operation)
    context = _object(request["context"], {"projectId", "sourceId", "jobId", "attempt", "baseVersion", "artifact"})
    _require(all(_identifier(context[key]) for key in ("projectId", "sourceId", "jobId")))
    _require(_positive_int(context["attempt"]))
    _require(context["baseVersion"] is None or _positive_int(context["baseVersion"]))

    artifact = _object(context["artifact"], {"sourceKind", "sha256", "sizeBytes", "dxfRevision"}, {"conversion"})
    _require(artifact["sourceKind"] in ("dxf", "dwg"))
    _require(_matches(artifact["sha256"], r"[0-9a-f]{64}"))
    _require(_matches(artifact["dxfRevision"], r"AC[0-9]{4}"))
    _require(_positive_int(artifact["sizeBytes"], DXF_MAX_BYTES))
    if artifact["sourceKind"] == "dwg" or "conversion" in artifact:
        conversion = _object(artifact.get("conversion"), {"provider", "providerVersion", "originalSha256", "originalRevision"})
        _require(conversion["provider"] in (("libredwg", "libredwg-web", "acadsharp") if artifact["sourceKind"] == "dwg" else ("ezdxf",)))
        _require(_identifier(conversion["providerVersion"]))
        _require(_matches(conversion["originalSha256"], r"[0-9a-f]{64}") and conversion["originalSha256"] != artifact["sha256"])
        _require(_matches(conversion["originalRevision"], r"AC[0-9]{4}"))
    else:
        _require("conversion" not in artifact)

    if operation == "extract":
        overrides = _object(request["overrides"], set(), {"unit", "wallMode", "regionWcs", "layerRoles", "manualLayerReview"})
        if "manualLayerReview" in overrides:
            _require(overrides["manualLayerReview"] is True)
        if "unit" in overrides:
            _require(overrides["unit"] in tuple(MM_PER_UNIT))
        if "wallMode" in overrides:
            _require(overrides["wallMode"] in ("centerline", "double_line"))
        if "regionWcs" in overrides:
            region = _object(overrides["regionWcs"], {"min", "max"})
            low, high = _valid_point(region["min"]), _valid_point(region["max"])
            _require(low["x"] < high["x"] and low["y"] < high["y"])
        if "layerRoles" in overrides:
            roles = overrides["layerRoles"]
            _require(isinstance(roles, dict))
            _require(all(bool(layer) and role in ("wall", "door", "window", "column", "beam", "ignore") for layer, role in roles.items()))
    return cast(Request, request)
