from dataclasses import replace
import math
import re

from ezdxf.entities import Dimension, MText, Text
from ezdxf.math import Matrix44, Vec3
from ezdxf.tools.text import plain_mtext

from ..contracts.records import DimensionRecord, Record, TextRecord
from .limits import ExpansionBudget
from .metadata import EntityDetails
from .paths import PLANE_TOLERANCE, UnsupportedCoordinates, xy
from .source import is_local_block


def plain_annotation(text: str) -> str:
    # AutoCAD's diagonal stack can use # in place of the fraction bar.
    return plain_mtext(re.sub(r"\\S(\d+)#(\d+);", r"\\S\1/\2;", text))


def text_record(
    entity: Text | MText, common: Record, transform: Matrix44,
    budget: ExpansionBudget, offset: Vec3 = Vec3(),
) -> TextRecord:
    if isinstance(entity, MText):
        anchor = entity.dxf.insert
        raw = budget.annotation(entity.text)
        value = plain_annotation(raw)
    else:
        _, first, _ = entity.get_placement()
        anchor = entity.ocs().to_wcs(first)
        budget.annotation(entity.dxf.text)
        value = entity.plain_text()
    ocs = entity.ocs()
    first_axis = transform.transform_direction(ocs.ux)
    second_axis = transform.transform_direction(ocs.uy)
    if any(abs(axis.z) > PLANE_TOLERANCE * axis.magnitude for axis in (first_axis, second_axis)):
        raise UnsupportedCoordinates
    return {**common, "kind": "text", "anchorWcs": xy(transform.transform(anchor + offset)), "text": value}


def dimension_record(
    entity: Dimension, common: Record, details: EntityDetails, transform: Matrix44,
    budget: ExpansionBudget,
) -> tuple[DimensionRecord, EntityDetails, bool]:
    measurement = entity.get_measurement()
    value = measurement if isinstance(measurement, (int, float)) and math.isfinite(measurement) else None
    span = None
    if value is not None and value > 0 and entity.dimtype in (0, 1, 3, 4):
        if entity.dimtype == 0:
            vector = entity.ocs().to_wcs(Vec3.from_deg_angle(entity.dxf.get("angle", 0)))
        elif entity.dimtype == 1:
            vector = entity.dxf.defpoint3 - entity.dxf.defpoint2
        else:
            vector = entity.dxf.defpoint4 - entity.dxf.defpoint
        if not vector.is_null:
            direction = transform.transform_direction(vector.normalize())
            if abs(direction.z) <= PLANE_TOLERANCE * direction.magnitude:
                span = value * direction.magnitude
                if not math.isfinite(span) or span <= 0:
                    span = None

    text = budget.annotation(entity.dxf.text)
    displayed = plain_annotation(text).strip() if text.strip() and "<>" not in text else None
    block = entity.get_geometry_block()
    external = block is not None and not is_local_block(block)
    graphic_handle = None
    if displayed is None and block is not None and not external:
        texts = []
        for graphic in block:
            budget.visit()
            if isinstance(graphic, MText):
                content = plain_annotation(budget.annotation(graphic.text)).strip()
            elif isinstance(graphic, Text):
                budget.annotation(graphic.dxf.text)
                content = graphic.plain_text().strip()
            else:
                continue
            if content:
                texts.append((content, graphic.dxf.handle))
            if len(texts) > 1:
                break
        if len(texts) == 1:
            displayed, graphic_handle = texts[0]
    override = entity.override()
    anchor = transform.transform((entity.dxf.defpoint2 + entity.dxf.defpoint3) * 0.5) if span and entity.dimtype in (0, 1) else None
    details = replace(
        details,
        dimension_style=entity.dxf.dimstyle,
        graphics_block=entity.dxf.get("geometry"),
        graphics_block_handle=block.block.dxf.handle if block is not None else None,
        graphics_text_handle=graphic_handle,
        dimension_type=entity.dimtype,
        dimension_value=value,
        dimension_vector=measurement.xyz if isinstance(measurement, Vec3) and all(math.isfinite(p) for p in measurement) else None,
        dimension_anchor_wcs=xy(anchor) if anchor is not None and all(map(math.isfinite, anchor)) else None,
        dimension_length_factor=override.get("dimlfac", None),
        dimension_format=override.get("dimlunit", None),
        dimension_precision=override.get("dimdec", None),
    )
    record: DimensionRecord = {**common, "kind": "dimension", "measuredDrawingUnits": span, "displayedText": displayed}
    return record, details, block is None or bool(external)
