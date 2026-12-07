"""Resolve source scale without using drawing extents as a unit heuristic."""

from dataclasses import dataclass
from fractions import Fraction
from math import isclose
import re
from typing import Literal

from ..contracts.records import EntityRef, Unit
from ..contracts.wire import IngestedDrawing, InspectionUnit, MM_PER_UNIT
from .metadata import drawing_metadata

HEADER_UNITS: dict[int, Unit] = {1: "in", 2: "ft", 4: "mm", 5: "cm", 6: "m"}
Evidence = Literal["header", "dimension", "geometry", "user"]
Confidence = Literal["confirmed", "high", "medium", "low", "conflicting", "unknown"]
NUMBER = r"(?:\d{1,9}(?:[.,]\d{1,8})?(?:[ -]\d{1,6}/\d{1,6})?|\d{1,6}/\d{1,6})"
IMPERIAL = re.compile(rf"(?:(\d{{1,8}}(?:[.,]\d{{1,8}})?)\s*'\s*(?:-\s*)?)?(?:({NUMBER})\s*\")?")
SUFFIX = re.compile(rf"({NUMBER})\s*(mm|cm|m|in|ft)", re.IGNORECASE)


@dataclass(frozen=True, slots=True)
class UnitDecision:
    unit: Unit | None
    confidence: Confidence
    candidates: list[InspectionUnit]
    dimension_refs: list[EntityRef]


def quantity(token: str) -> tuple[float, float]:
    """Return the displayed magnitude and last displayed increment."""
    token = token.replace(",", ".")
    if "/" in token:
        parts = token.replace("-", " ").split()
        fraction = Fraction(parts[-1])
        return float(Fraction(parts[0]) + fraction) if len(parts) == 2 else float(fraction), 1 / int(parts[-1].split("/")[1])
    return float(token), 10 ** -len(token.partition(".")[2])


def displayed_length(text: str) -> tuple[float, float] | None:
    text = text.strip().replace("′", "'").replace("″", '"').replace("’", "'").replace("”", '"')
    try:
        match = SUFFIX.fullmatch(text)
        if match:
            value, step = quantity(match[1])
            factor = MM_PER_UNIT[match[2].lower()]
            return value * factor, step * factor
        match = IMPERIAL.fullmatch(text)
        if match and (match[1] or match[2]):
            feet, feet_step = quantity(match[1]) if match[1] else (0, 0)
            inches, inch_step = quantity(match[2]) if match[2] else (0, 0)
            return feet * 304.8 + inches * 25.4, inch_step * 25.4 if match[2] else feet_step * 304.8
    except (ValueError, ZeroDivisionError):
        pass
    return None


def resolve_units(drawing: IngestedDrawing, override: Unit | None = None) -> UnitDecision:
    if override is not None:
        return UnitDecision(override, "confirmed", [{"unit": override, "evidence": ["user"]}], [])

    metadata = drawing_metadata(drawing)
    raw = drawing["records"]["insunits"]
    declared = HEADER_UNITS.get(raw) if raw is not None else None
    evidence: dict[Unit, list[Evidence]] = {declared: ["header"]} if declared else {}
    formatting = metadata is not None and metadata.length_format in (3, 4)
    dimension_units: set[Unit] = set()
    refs: list[EntityRef] = []
    for entity in drawing["records"]["entities"]:
        if entity["kind"] != "dimension" or entity["space"]["kind"] != "model" or entity["ref"]["insertPath"]:
            continue
        details = metadata.entities.get(entity["id"]) if metadata is not None else None
        if details is not None and details.dimension_format in (3, 4):
            formatting = True
        factor = details.dimension_length_factor if details is not None else None
        if factor is None and metadata is not None:
            factor = metadata.dimension_length_factor
        if factor is not None and not isclose(factor, 1, rel_tol=0, abs_tol=1e-9):
            continue
        text, measured = entity["displayedText"], entity["measuredDrawingUnits"]
        if not text or not measured or measured <= 0:
            continue
        displayed = displayed_length(text)
        if displayed is None:
            continue
        length, increment = displayed
        # Allow formatter rounding without counting nearby alternative unit factors.
        matches = [unit for unit, mm in MM_PER_UNIT.items()
                   if abs(measured * mm - length) <= min(increment * 0.5, length * 0.05) + 1e-5]
        if len(matches) == 1 and length > 0:
            unit = matches[0]
            if unit not in dimension_units:
                evidence.setdefault(unit, []).append("dimension")
                dimension_units.add(unit)
            if len(refs) < 20:
                refs.append(entity["ref"])

    unsupported_header = raw not in (None, 0) and declared is None
    if len(evidence) > 1 or (unsupported_header and evidence):
        unit, confidence = None, "conflicting"
    elif declared is not None:
        unit, confidence = declared, "high"
    elif dimension_units and not unsupported_header:
        unit = next(iter(dimension_units))
        confidence = "high" if len(refs) > 1 else "medium"
    elif formatting and not unsupported_header:
        evidence["in"] = ["header"]
        unit, confidence = None, "low"
    else:
        unit, confidence = None, "unknown"
    candidates: list[InspectionUnit] = [{"unit": candidate, "evidence": values} for candidate, values in evidence.items()]
    return UnitDecision(unit, confidence, candidates, refs)
