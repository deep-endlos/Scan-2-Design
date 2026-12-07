from typing import Literal, NotRequired, TypedDict

Unit = Literal["in", "ft", "mm", "cm", "m"]
WallMode = Literal["centerline", "double_line"]


class Point(TypedDict):
    x: float
    y: float


class Bounds(TypedDict):
    min: Point
    max: Point


class InsertInstance(TypedDict):
    handle: str
    block: str
    row: int
    column: int


class EntityRef(TypedDict):
    handle: str
    insertPath: list[InsertInstance]


class ModelSpace(TypedDict):
    kind: Literal["model"]


class PaperSpace(TypedDict):
    kind: Literal["paper"]
    layout: str


class UnknownSpace(TypedDict):
    kind: Literal["unknown"]


class Record(TypedDict):
    id: str
    entityType: str
    ref: EntityRef
    space: ModelSpace | PaperSpace | UnknownSpace
    authoredLayer: str
    effectiveLayer: str


class GeometryPath(TypedDict):
    pointsWcs: list[Point]
    closed: bool


class PathRecord(Record):
    kind: Literal["path"]
    path: GeometryPath
    arcCenterWcs: NotRequired[Point]


class HatchRecord(Record):
    kind: Literal["hatch"]
    rings: list[GeometryPath]


class TextRecord(Record):
    kind: Literal["text"]
    anchorWcs: Point
    text: str


class DimensionRecord(Record):
    kind: Literal["dimension"]
    measuredDrawingUnits: float | None
    displayedText: str | None


class IgnoredRecord(Record):
    kind: Literal["ignored"]
    reason: Literal["decoration", "unsupported", "out_of_plane"]


class CadRecords(TypedDict):
    schemaVersion: Literal[1]
    coordinateSystem: Literal["wcs_drawing_units"]
    insunits: int | None
    modelBoundsWcs: Bounds | None
    entities: list[PathRecord | HatchRecord | TextRecord | DimensionRecord | IgnoredRecord]
