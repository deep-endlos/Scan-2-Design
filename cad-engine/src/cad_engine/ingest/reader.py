import hashlib
import json
import math
from collections import Counter
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
from typing import Literal, overload

from ezdxf.audit import AuditError
from ezdxf.document import Drawing
from ezdxf.entities import Arc, Dimension, DXFEntity, DXFGraphic, Hatch, Insert, MText, Text
from ezdxf.lldxf.const import DXFError
from ezdxf.math import Matrix44, Vec3
from ezdxf.xclip import XClip
from shapely.errors import GEOSException

from ..contracts.records import (
    Bounds, CadRecords, DimensionRecord, EntityRef, HatchRecord, IgnoredRecord, InsertInstance,
    ModelSpace, PaperSpace, PathRecord, Point, Record, TextRecord, UnknownSpace,
)
from ..contracts.wire import Diagnostic, IngestedDrawing, LayerInventory, Request
from . import limits
from .annotations import dimension_record, text_record
from .limits import ExpansionBudget
from .metadata import AuthoredArc, DrawingMetadata, EntityDetails, EntityStyle, drawing_with_metadata, insert_key
from .paths import (
    PATH_TYPES, UnsupportedCoordinates, UnsupportedPath, entity_path, hatch_footprints, valid_vector, xy,
)
from .source import AuthoredEntity, SourceInventory, decode, is_local_block, verified_bytes

CadEntity = PathRecord | HatchRecord | TextRecord | DimensionRecord | IgnoredRecord
Space = ModelSpace | PaperSpace | UnknownSpace
IngestionCode = Literal[
    "UNSUPPORTED_ENTITY", "UNSUPPORTED_COORDINATES", "UNRESOLVED_BLOCK",
    "DEGENERATE_GEOMETRY", "UNSUPPORTED_HATCH", "IGNORED_DECORATION",
]
IgnoredReason = Literal["decoration", "unsupported", "out_of_plane"]
DECORATION = {"VIEWPORT", "LEADER", "MLEADER", "MULTILEADER", "POINT", "ATTDEF"}
DERIVED_REF_PROFILE = "scan-design/cad-derived-ref/1"


def derived_handle(digest: str, ordinal: int, entity_type: str) -> str:
    """Name an entity that has no authored handle, for example in an R12 file.

    The token depends only on the verified source digest, the entity's file
    order position and its type, so the same bytes always give the same
    token. The "~" prefix is outside the hexadecimal handle grammar, so a
    derived token can never be mistaken for an authored handle.
    """
    seed = f"{DERIVED_REF_PROFILE}\n{digest}\n{ordinal}\n{entity_type}\n"
    return "~" + hashlib.sha256(seed.encode("utf-8")).hexdigest()[:16]
ENTITY_ERRORS = (DXFError, ValueError, TypeError, AttributeError, IndexError, KeyError, ArithmeticError, GEOSException)


def bounded_name(name: str) -> str:
    limits.check_limit(len(name.encode("utf-16-le", errors="surrogatepass")) // 2, limits.MAX_NAME)
    return name


@overload
def header_number(source: SourceInventory, key: str, converter: type[int]) -> int | None: ...


@overload
def header_number(source: SourceInventory, key: str, converter: type[float]) -> float | None: ...


def header_number(source: SourceInventory, key: str, converter: type[int] | type[float]) -> int | float | None:
    try:
        number = converter(source.header[key])
        return number if math.isfinite(number) else None
    except (KeyError, ValueError, OverflowError):
        return None


class Reader:
    def __init__(self, doc: Drawing, source: SourceInventory, digest: str, metadata: DrawingMetadata):
        self.doc = doc
        self.source = source
        self.digest = digest
        self.metadata = metadata
        self.budget = ExpansionBudget()
        self.records: list[CadEntity] = []
        self.diagnostics: dict[str, Diagnostic] = {}
        self.bounds: Bounds | None = None
        self.layer_names: dict[str, str] = {}
        self.layer_counts: dict[str, Counter[str]] = {}
        self.types: dict[str, Counter[str]] = {}
        # ezdxf handle -> source entity, for entities without an authored handle.
        self.derived: dict[str, AuthoredEntity] = {}

    def derive_unhandled(self) -> None:
        """Pair entities that lack an authored handle with ezdxf's loaded entities.

        Pairing is per container (model space, paper space or block) in file
        order and requires the same sequence of entity types. A container
        whose sequences differ keeps the previous behaviour: its entities are
        skipped and counted as unsupported. Drawings whose entities all have
        authored handles are not affected.
        """
        if not self.source.unhandled_entities:
            return
        authored = self.source.entities
        pending: dict[tuple[str, str], list[AuthoredEntity]] = {}
        for raw in self.source.unhandled_entities:
            key = ("block", (raw.block or "").casefold()) if raw.section == "BLOCKS" else (
                "paper" if raw.paper else "model", "")
            pending.setdefault(key, []).append(raw)
        loaded: dict[tuple[str, str], list[DXFEntity]] = {}

        def collect(key: tuple[str, str], container) -> None:
            rows = loaded.setdefault(key, [])
            for entity in container:
                self.budget.visit()
                if (entity.dxf.handle or "").upper() in authored:
                    continue
                rows.append(entity)
                # In the file, an INSERT's attributes follow it in the same container.
                if isinstance(entity, Insert):
                    rows.extend(item for item in entity.attribs if (item.dxf.handle or "").upper() not in authored)

        for layout in self.doc.layouts:
            collect(("model", "") if layout.is_modelspace else ("paper", ""), layout)
        for block in self.doc.blocks:
            if not block.is_any_layout:
                collect(("block", block.name.casefold()), block)
        for key, raws in pending.items():
            entities = loaded.get(key, [])
            if [raw.entity_type for raw in raws] != [entity.dxftype() for entity in entities]:
                continue
            for raw, entity in zip(raws, entities, strict=True):
                self.derived[(entity.dxf.handle or "").upper()] = raw

    def resolve(self, handle: str) -> tuple[AuthoredEntity | None, dict]:
        """Return the source entity and the reference fields for an ezdxf handle."""
        raw = self.derived.get(handle)
        if raw is not None:
            token = derived_handle(self.digest, raw.ordinal, raw.entity_type)
            return raw, {"handle": token, "provenance": "derived", "ordinal": raw.ordinal}
        return self.source.entities.get(handle), {"handle": handle}

    @staticmethod
    def entity_ref(identity: dict, insert_path: list[InsertInstance]) -> EntityRef:
        # Keep the authored key order: record IDs hash the serialized reference.
        ref: EntityRef = {"handle": identity["handle"], "insertPath": insert_path}
        if "provenance" in identity:
            ref["provenance"] = identity["provenance"]
            ref["ordinal"] = identity["ordinal"]
        return ref

    def layer(self, name: str) -> str:
        key = bounded_name(name or "0").casefold()
        canonical = self.layer_names.setdefault(key, name or "0")
        limits.check_limit(len(self.layer_names), limits.MAX_LAYERS)
        return canonical

    def detail(self, entity: DXFGraphic, layer: str, parent: EntityStyle | None) -> EntityDetails:
        base = self.metadata.layer_styles.get(layer, EntityStyle())
        inherited = parent or EntityStyle()
        dxf = entity.dxf
        color = dxf.color
        raw_rgb = dxf.get("true_color")
        color_style = inherited if color == 0 else base
        true_color = raw_rgb if raw_rgb is not None else color_style.true_color if color in (0, 256) else None
        linetype = bounded_name(dxf.linetype)
        weight = dxf.lineweight
        transparency = entity.transparency
        if entity.is_transparency_by_layer:
            transparency = base.transparency
        elif entity.is_transparency_by_block:
            transparency = inherited.transparency
        effective = EntityStyle(
            color=color_style.color if color in (0, 256) else color,
            true_color=true_color,
            linetype={"bylayer": base.linetype, "byblock": inherited.linetype}.get(linetype.casefold(), linetype),
            lineweight={-1: base.lineweight, -2: inherited.lineweight}.get(weight, weight),
            visible=base.visible and inherited.visible and not dxf.invisible,
            transparency=transparency,
        )
        handle = entity.dxf.handle.upper()
        raw = self.derived.get(handle) or self.source.entities[handle]
        return EntityDetails(
            owner_handle=raw.owner, style=effective,
            authored_color=color, authored_linetype=linetype, authored_lineweight=weight, authored_true_color=raw_rgb,
            text_style=bounded_name(dxf.style) if isinstance(entity, (MText, Text)) else None,
        )

    def report(self, code: IngestionCode, ref: EntityRef | None = None, *, count: int = 1) -> None:
        if not count:
            return
        row = self.diagnostics.setdefault(code, {
            "code": code, "stage": "ingestion", "severity": "info" if code == "IGNORED_DECORATION" else "warning",
            "count": 0, "examples": [],
        })
        row["count"] += count
        if ref is not None and len(row["examples"]) < 20 and ref not in row["examples"]:
            row["examples"].append(ref)

    def extend_bounds(self, point: Point) -> None:
        if self.bounds is None:
            self.bounds = {"min": point.copy(), "max": point.copy()}
            return
        for axis in ("x", "y"):
            self.bounds["min"][axis] = min(self.bounds["min"][axis], point[axis])
            self.bounds["max"][axis] = max(self.bounds["max"][axis], point[axis])

    def add(self, record: CadEntity, details: EntityDetails, ordinal: int = 0) -> None:
        limits.check_limit(len(self.records) + 1, limits.MAX_RECORDS)
        identity = json.dumps([self.digest, record["ref"], ordinal], ensure_ascii=True, separators=(",", ":"))
        record["id"] = "entity_" + hashlib.sha256(identity.encode("ascii")).hexdigest()
        self.records.append(record)
        self.metadata.entities[record["id"]] = details
        if record["space"]["kind"] == "model":
            if record["kind"] == "path":
                for point in record["path"]["pointsWcs"]:
                    self.extend_bounds(point)
            elif record["kind"] == "hatch":
                for ring in record["rings"]:
                    for point in ring["pointsWcs"]:
                        self.extend_bounds(point)

    def ignore(self, common: Record, details: EntityDetails, reason: IgnoredReason, code: IngestionCode) -> None:
        self.report(code, common["ref"])
        self.add({**common, "kind": "ignored", "reason": reason}, replace(details, ingestion_code=code))

    def visit(
        self, entity: DXFEntity, space: Space, transform: Matrix44,
        insert_path: list[InsertInstance], active: tuple[str, ...] = (),
        parent_layer: str = "0", parent_style: EntityStyle | None = None, offset: Vec3 = Vec3(),
    ) -> None:
        self.budget.visit()
        handle = (entity.dxf.handle or "").upper()
        raw, identity = self.resolve(handle)
        if raw is None or raw.entity_type != entity.dxftype():
            self.report("UNSUPPORTED_ENTITY")
            return
        if not isinstance(entity, DXFGraphic):
            self.ignore_authored(identity, raw, space, insert_path, parent_layer)
            return

        name = bounded_name(entity.dxf.layer)
        layer = parent_layer if name == "0" and insert_path else self.layer(name)
        common: Record = {
            "id": "", "entityType": raw.entity_type, "ref": self.entity_ref(identity, insert_path),
            "space": space, "authoredLayer": name, "effectiveLayer": layer,
        }
        details = self.detail(entity, layer, parent_style)
        kind = raw.entity_type
        if space["kind"] == "unknown":
            self.ignore(common, details, "unsupported", "UNSUPPORTED_COORDINATES")
        elif isinstance(entity, Insert):
            self.expand(entity, common, details, transform, active)
        else:
            self.leaf(entity, common, details, kind, transform, offset)

    def leaf(
        self, entity: DXFGraphic, common: Record, details: EntityDetails, kind: str,
        transform: Matrix44, offset: Vec3,
    ) -> None:
        try:
            if kind in PATH_TYPES:
                path: PathRecord = {**common, "kind": "path", "path": entity_path(entity, transform, self.budget)}
                if isinstance(entity, Arc):
                    ocs = entity.ocs()
                    center = xy(transform.transform(ocs.to_wcs(entity.dxf.center)))
                    details = replace(details, arc_center_wcs=center, authored_arc=AuthoredArc(
                        entity.dxf.center.xyz, entity.dxf.extrusion.xyz, entity.dxf.radius,
                        entity.dxf.start_angle, entity.dxf.end_angle,
                    ))
                    u, v = transform.transform_direction(ocs.ux), transform.transform_direction(ocs.uy)
                    if math.isclose(u.magnitude, v.magnitude, rel_tol=1e-9) and abs(u.dot(v)) <= 1e-9 * u.magnitude * v.magnitude:
                        path["arcCenterWcs"] = center
                self.add(path, details)
            elif isinstance(entity, Hatch):
                for ordinal, rings in enumerate(hatch_footprints(entity, transform, self.budget)):
                    self.add({**common, "kind": "hatch", "rings": rings}, details, ordinal)
            elif isinstance(entity, (MText, Text)) and kind != "ATTDEF":
                self.add(text_record(entity, common, transform, self.budget, offset), details)
            elif isinstance(entity, Dimension) and kind == "DIMENSION":
                record, details, unresolved = dimension_record(entity, common, details, transform, self.budget)
                if unresolved:
                    self.report("UNRESOLVED_BLOCK", common["ref"])
                if details.dimension_type in (0, 1, 3, 4) and details.dimension_value and record["measuredDrawingUnits"] is None:
                    self.report("UNSUPPORTED_COORDINATES", common["ref"])
                self.add(record, details)
            elif kind in DECORATION:
                self.ignore(common, details, "decoration", "IGNORED_DECORATION")
            else:
                self.ignore(common, details, "unsupported", "UNSUPPORTED_ENTITY")
        except UnsupportedCoordinates:
            self.ignore(common, details, "out_of_plane", "UNSUPPORTED_COORDINATES")
        except ENTITY_ERRORS:
            if kind == "HATCH":
                self.ignore(common, details, "unsupported", "UNSUPPORTED_HATCH")
            elif isinstance(entity, (MText, Text, Dimension)) or (kind == "POLYLINE" and entity.dxf.flags & 86):
                self.ignore(common, details, "unsupported", "UNSUPPORTED_ENTITY")
            else:
                self.ignore(common, details, "unsupported", "DEGENERATE_GEOMETRY")

    def expand(
        self, entity: Insert, common: Record, details: EntityDetails, parent: Matrix44, active: tuple[str, ...],
    ) -> None:
        block_name = bounded_name(entity.dxf.name)
        key = block_name.casefold()
        block = entity.block()
        if key in active or block is None or not is_local_block(block):
            self.ignore(common, details, "unsupported", "UNRESOLVED_BLOCK")
            return
        if XClip(entity).has_clipping_path:
            self.ignore(common, details, "unsupported", "UNSUPPORTED_ENTITY")
            return
        limits.check_limit(len(active) + 1, limits.MAX_INSERT_DEPTH)
        self.metadata.block_units[block.name] = block.units
        row_count = max(1, entity.dxf.row_count)
        column_count = max(1, entity.dxf.column_count)
        limits.check_limit(self.budget.visits + row_count * column_count, limits.MAX_EXPANSION)
        try:
            matrix = entity.matrix44()
            valid_vector(Vec3(matrix.get_row(3)[:3]))
            for axis in range(3):
                valid_vector(Vec3(matrix.get_row(axis)[:3]))
        except ENTITY_ERRORS:
            self.ignore(common, details, "out_of_plane", "UNSUPPORTED_COORDINATES")
            return

        ocs = entity.ocs()
        for row in range(row_count):
            for column in range(column_count):
                self.budget.visit()
                grid = Vec3(column * entity.dxf.column_spacing, row * entity.dxf.row_spacing)
                offset = ocs.to_wcs(grid.rotate_deg(entity.dxf.rotation)) if grid else grid
                instance: InsertInstance = {
                    "handle": common["ref"]["handle"], "block": block_name, "row": row, "column": column}
                if common["ref"].get("provenance") == "derived":
                    instance["provenance"] = "derived"
                path = [*common["ref"]["insertPath"], instance]
                transform = matrix * Matrix44.translate(*offset) * parent if offset else matrix * parent
                matrix_values = tuple(transform)
                if all(map(math.isfinite, matrix_values)):
                    self.metadata.insert_matrices[insert_key(path)] = matrix_values
                for child in block:
                    self.visit(child, common["space"], transform, path, (*active, key), common["effectiveLayer"], details.style)
                # Attached attributes already use the INSERT's containing coordinate
                # system. Only the array-cell offset and ancestor matrices apply.
                for attribute in entity.attribs:
                    self.visit(attribute, common["space"], parent, path, (*active, key), common["effectiveLayer"], details.style, offset)

    def authored_layer(self, raw: AuthoredEntity) -> str:
        return bounded_name(raw.layer.encode("latin-1").decode(self.source.encoding, errors="replace"))

    def ignore_authored(
        self, identity: dict, raw: AuthoredEntity, space: Space, path: list[InsertInstance], parent_layer: str = "0",
    ) -> None:
        name = self.authored_layer(raw)
        layer = parent_layer if name == "0" and path else self.layer(name)
        common: Record = {"id": "", "entityType": raw.entity_type, "ref": self.entity_ref(identity, path),
                          "space": space, "authoredLayer": name, "effectiveLayer": layer}
        details = EntityDetails(owner_handle=raw.owner, style=self.metadata.layer_styles.get(layer, EntityStyle()))
        self.ignore(common, details, "unsupported", "UNSUPPORTED_ENTITY")

    def inventory(self, name: str, entity_type: str, space: Space) -> None:
        layer = self.layer(name)
        label = space["kind"]
        self.layer_counts.setdefault(layer, Counter())[label] += 1
        self.types.setdefault(label, Counter())[entity_type] += 1

    def draw(self) -> IngestedDrawing:
        for layer in self.doc.layers:
            name = self.layer(layer.dxf.name)
            self.metadata.layer_styles[name] = EntityStyle(
                color=layer.color, true_color=layer.dxf.get("true_color"),
                linetype=bounded_name(layer.dxf.linetype), lineweight=layer.dxf.lineweight,
                visible=layer.is_on() and not layer.is_frozen(),
                transparency=layer.transparency,
            )

        ownership: dict[str, Space] = {}
        names: dict[str, Space] = {}
        for layout in self.doc.layouts:
            space: Space = {"kind": "model"} if layout.is_modelspace else {"kind": "paper", "layout": bounded_name(layout.name)}
            ownership[layout.block_record_handle.upper()] = space
            names[layout.name.casefold()] = space
        visited: set[str] = set()
        identity = Matrix44()
        self.derive_unhandled()
        for layout in self.doc.layouts:
            fallback = names[layout.name.casefold()]
            for entity in layout:
                handle = (entity.dxf.handle or "").upper()
                raw = self.derived.get(handle) or self.source.entities.get(handle)
                if raw is None or raw.entity_type != entity.dxftype() or handle in visited:
                    continue
                visited.add(handle)
                space = source_space(raw, ownership, names, fallback)
                self.inventory(self.authored_layer(raw), raw.entity_type, space)
                self.visit(entity, space, identity, [])

        # An orphan root cannot enter topology, even if ezdxf left it in the database.
        lost_roots = 0
        for handle, raw in self.source.entities.items():
            if raw.section != "ENTITIES" or handle in visited or raw.entity_type == "ATTRIB":
                continue
            space = source_space(raw, ownership, names, {"kind": "unknown"})
            self.inventory(self.authored_layer(raw), raw.entity_type, space)
            self.ignore_authored({"handle": handle}, raw, space, [])
            lost_roots += 1

        unsupported_audit = self.metadata.audit_fixes.get(AuditError.REMOVED_INVALID_GRAPHIC_ENTITY, 0)
        unhandled = self.source.unhandled - len(self.derived)
        self.report("UNSUPPORTED_ENTITY", count=unhandled + int(self.metadata.recovered) + max(0, unsupported_audit - lost_roots))
        self.metadata.top_level_types = {space: dict(types) for space, types in self.types.items()}
        for layer in sorted(self.layer_names.values(), key=str.casefold):
            counts = self.layer_counts.get(layer, Counter())
            entry: LayerInventory = {"name": layer, "modelEntityCount": counts["model"], "paperEntityCount": counts["paper"]}
            self.metadata.layers.append(entry)
        insunits = header_number(self.source, "$INSUNITS", int)
        records: CadRecords = {
            "schemaVersion": 1, "coordinateSystem": "wcs_drawing_units",
            "insunits": insunits or None,
            "modelBoundsWcs": self.bounds, "entities": self.records,
        }
        return drawing_with_metadata(records, list(self.diagnostics.values()), self.metadata)


def source_space(
    raw: AuthoredEntity, owners: dict[str, Space], names: dict[str, Space], fallback: Space,
) -> Space:
    explicit = names.get((raw.layout or "").casefold())
    owner = owners.get(raw.owner or "")
    if raw.paper:
        for candidate in (explicit, owner, fallback):
            if candidate is not None and candidate["kind"] == "paper":
                return candidate
        return {"kind": "unknown"}
    if explicit is not None and (owner is None or explicit == owner):
        return explicit
    if owner is not None and (explicit is None or explicit == owner):
        return owner
    if raw.owner in (None, "0") and raw.layout is None:
        return fallback
    return {"kind": "unknown"}


def read_dxf(input_path: Path, request: Request) -> IngestedDrawing:
    artifact = deepcopy(request["context"]["artifact"])
    doc, source, recovered, audit = decode(verified_bytes(input_path, artifact), artifact["dxfRevision"])
    metadata = DrawingMetadata(
        original_revision=source.header["$ACADVER"], decoded_revision=doc.dxfversion,
        length_format=header_number(source, "$LUNITS", int), measurement_system=header_number(source, "$MEASUREMENT", int),
        dimension_length_factor=header_number(source, "$DIMLFAC", float), recovered=recovered, audit_fixes=audit,
        artifact=artifact,
    )
    return Reader(doc, source, artifact["sha256"], metadata).draw()
