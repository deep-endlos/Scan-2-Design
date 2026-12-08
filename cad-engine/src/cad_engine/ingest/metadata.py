"""Local inspection details, kept outside the frozen version 1 dictionaries."""

from dataclasses import dataclass, field
from typing import cast

from ..contracts.records import CadRecords, InsertInstance, Point
from ..contracts.wire import Artifact, Diagnostic, IngestedDrawing, LayerInventory

InsertKey = tuple[tuple[str, int, int], ...]
MatrixValues = tuple[float, ...]


def insert_key(path: list[InsertInstance]) -> InsertKey:
    return tuple((step["handle"], step["row"], step["column"]) for step in path)


@dataclass(frozen=True, slots=True)
class EntityStyle:
    color: int = 7
    true_color: int | None = None
    linetype: str = "Continuous"
    lineweight: int = -3
    visible: bool = True
    transparency: float = 0


@dataclass(frozen=True, slots=True)
class AuthoredArc:
    center_ocs: tuple[float, float, float]
    extrusion: tuple[float, float, float]
    radius: float
    start_angle_deg: float
    end_angle_deg: float


@dataclass(frozen=True, slots=True)
class EntityDetails:
    owner_handle: str | None
    style: EntityStyle
    authored_color: int = 256
    authored_true_color: int | None = None
    authored_linetype: str = "BYLAYER"
    authored_lineweight: int = -1
    text_style: str | None = None
    arc_center_wcs: Point | None = None
    dimension_style: str | None = None
    graphics_block: str | None = None
    graphics_block_handle: str | None = None
    graphics_text_handle: str | None = None
    dimension_type: int | None = None
    dimension_value: float | None = None
    dimension_vector: tuple[float, float, float] | None = None
    dimension_anchor_wcs: Point | None = None
    dimension_length_factor: float | None = None
    dimension_format: int | None = None
    dimension_precision: int | None = None
    authored_arc: AuthoredArc | None = None
    ingestion_code: str | None = None


@dataclass(slots=True)
class DrawingMetadata:
    original_revision: str
    decoded_revision: str
    length_format: int | None
    measurement_system: int | None
    dimension_length_factor: float | None
    recovered: bool
    audit_fixes: dict[int, int]
    layers: list[LayerInventory] = field(default_factory=list)
    layer_styles: dict[str, EntityStyle] = field(default_factory=dict)
    block_units: dict[str, int] = field(default_factory=dict)
    top_level_types: dict[str, dict[str, int]] = field(default_factory=dict)
    entities: dict[str, EntityDetails] = field(default_factory=dict)
    artifact: Artifact | None = None
    insert_matrices: dict[InsertKey, MatrixValues] = field(default_factory=dict)


class _Drawing(dict):
    def __init__(self, records: CadRecords, diagnostics: list[Diagnostic], metadata: DrawingMetadata):
        super().__init__(records=records, diagnostics=diagnostics)
        self.metadata = metadata


def drawing_with_metadata(
    records: CadRecords, diagnostics: list[Diagnostic], metadata: DrawingMetadata,
) -> IngestedDrawing:
    return cast(IngestedDrawing, _Drawing(records, diagnostics, metadata))


def drawing_metadata(drawing: IngestedDrawing) -> DrawingMetadata | None:
    """Return reader metadata. Frozen plain-dict test doubles have no metadata."""
    return drawing.metadata if isinstance(drawing, _Drawing) else None
