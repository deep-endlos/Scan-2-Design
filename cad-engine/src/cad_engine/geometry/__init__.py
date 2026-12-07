"""Coordinate registration shared by ingestion controls and extraction."""

from ..contracts.records import Point, Unit
from ..contracts.wire import MM_PER_UNIT


def wcs_to_mm(point: Point, unit: Unit) -> Point:
    """Plan Y points up. The model WCS origin maps to plan (0, 0)."""
    factor = MM_PER_UNIT[unit]
    return {"x": point["x"] * factor, "y": point["y"] * factor}
