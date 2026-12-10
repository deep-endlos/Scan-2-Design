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
    # Present only when the INSERT has no authored handle. See EntityRef.
    provenance: NotRequired[Literal["derived"]]


class EntityRef(TypedDict):
    # An authored DXF handle, or for an entity without one a derived token
    # "~" + 16 hex digits that never matches the authored handle grammar.
    handle: str
    insertPath: list[InsertInstance]
    provenance: NotRequired[Literal["derived"]]
    # File-order position of a derived entity among BLOCKS and ENTITIES records.
    ordinal: NotRequired[int]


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
