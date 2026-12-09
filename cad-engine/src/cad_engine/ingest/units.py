"""Resolve source scale without using drawing extents as a unit heuristic."""

from dataclasses import dataclass
from fractions import Fraction
from math import isclose
import re
from typing import Literal

from ..contracts.records import EntityRef, Unit
from ..contracts.wire import IngestedDrawing, InspectionUnit, MM_PER_UNIT
from .architecture import ArchitecturalObservations, collect_architecture
from .metadata import drawing_metadata

HEADER_UNITS: dict[int, Unit] = {1: "in", 2: "ft", 4: "mm", 5: "cm", 6: "m"}
Evidence = Literal["header", "dimension", "geometry", "user"]
Confidence = Literal["confirmed", "high", "medium", "low", "conflicting", "unknown"]
Family = Literal[
    "header", "dimension", "door_width", "wall_thickness", "repeated_layout", "extents", "imperial_format", "user",
]
UNITS: tuple[Unit, ...] = ("mm", "cm", "m", "in", "ft")
MAX_EXAMPLES = 20
NUMBER = r"(?:\d{1,9}(?:[.,]\d{1,8})?(?:[ -]\d{1,6}/\d{1,6})?|\d{1,6}/\d{1,6})"
IMPERIAL = re.compile(rf"(?:(\d{{1,8}}(?:[.,]\d{{1,8}})?)\s*'\s*(?:-\s*)?)?(?:({NUMBER})\s*\")?")
SUFFIX = re.compile(rf"({NUMBER})\s*(mm|cm|m|in|ft)", re.IGNORECASE)


@dataclass(frozen=True, slots=True)
class UnitSample:
    lengths_drawing_units: tuple[float, ...]
    supports: tuple[Unit, ...]
    source_refs: tuple[EntityRef, ...] = ()
    displayed_mm: float | None = None


@dataclass(frozen=True, slots=True)
class UnitObservation:
    family: Family
    supports: tuple[Unit, ...]
    count: int
    source_refs: tuple[EntityRef, ...] = ()
    strong: bool = False
    samples: tuple[UnitSample, ...] = ()


@dataclass(frozen=True, slots=True)
class ScaleCandidate:
    unit: Unit
    mm_per_drawing_unit: float
    score: int
    support: tuple[Family, ...]
    conflicts: tuple[Family, ...]


@dataclass(frozen=True, slots=True)
class UnitDecision:
    unit: Unit | None
    confidence: Confidence
    candidates: list[InspectionUnit]
    dimension_refs: list[EntityRef]
    ranked: tuple[ScaleCandidate, ...] = ()
    observations: tuple[UnitObservation, ...] = ()
    reason: str = "insufficient_evidence"
    search_limited: bool = False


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


def dimension_observations(drawing: IngestedDrawing) -> tuple[tuple[UnitObservation, ...], list[EntityRef], bool]:
    metadata = drawing_metadata(drawing)
    formatting = metadata is not None and metadata.length_format in (3, 4)
    examples: dict[Unit, list[UnitSample]] = {}
    counts: dict[Unit, int] = {}
    refs: list[EntityRef] = []
    for entity in sorted(drawing["records"]["entities"], key=lambda row: row["id"]):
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
            counts[unit] = counts.get(unit, 0) + 1
            samples = examples.setdefault(unit, [])
            if len(samples) < MAX_EXAMPLES:
                samples.append(UnitSample((measured,), (unit,), (entity["ref"],), length))
            if len(refs) < MAX_EXAMPLES:
                refs.append(entity["ref"])
    return tuple(
        UnitObservation("dimension", (unit,), counts[unit],
                        tuple(sample.source_refs[0] for sample in examples[unit]), strong=True, samples=tuple(examples[unit]))
        for unit in UNITS if unit in counts
    ), refs, formatting


def geometric_observation(
    family: Family, patterns: list[tuple[float, tuple[str, ...]]], interval: tuple[float, float],
    refs: dict[str, EntityRef], *, strong: bool = False,
) -> UnitObservation | None:
    if not patterns:
        return None
    distinct: list[tuple[float, tuple[str, ...]]] = []
    for value, ids in sorted(patterns):
        # Mirrored or repeated instances of one measured size count once.
        if not distinct or value > 1.02 * distinct[-1][0]:
            distinct.append((value, ids))
    def matching_units(value: float) -> tuple[Unit, ...]:
        return tuple(unit for unit in UNITS if interval[0] <= value * MM_PER_UNIT[unit] <= interval[1])

    votes = dict.fromkeys(UNITS, 0)
    samples = []
    for index, (value, ids) in enumerate(distinct):
        accepted = matching_units(value)
        for unit in accepted:
            votes[unit] += 1
        if index < MAX_EXAMPLES:
            samples.append(UnitSample((value,), accepted, tuple(refs[key] for key in ids)))
    supports = tuple(unit for unit in UNITS if 3 * votes[unit] >= 2 * len(distinct))
    examples = tuple(dict.fromkeys(record_id for _, ids in distinct[:MAX_EXAMPLES] for record_id in ids))[:MAX_EXAMPLES]
    return UnitObservation(family, supports, len(distinct), tuple(refs[key] for key in examples), strong, tuple(samples))


def geometry_observations(
    drawing: IngestedDrawing, architecture: ArchitecturalObservations,
) -> tuple[UnitObservation, ...]:
    refs = {record["id"]: record["ref"] for record in drawing["records"]["entities"]}
    matched = [
        (swing.radius, (key, architecture.leaves[key]))
        for key, swing in architecture.swings.items() if swing.named and key in architecture.leaves
    ]
    swing_patterns = matched or [(swing.radius, (key,)) for key, swing in architecture.swings.items() if swing.named]
    wall_patterns = [(pair.width, pair.ids) for pair in architecture.wall_pairs if pair.named and pair.overlap >= 5 * pair.width]
    repeat_patterns = [(spans[0], ids) for spans, ids in architecture.repeated_spans.items()]
    observations = [row for row in (
        geometric_observation("door_width", swing_patterns, (600, 1200), refs, strong=bool(matched)),
        geometric_observation("wall_thickness", wall_patterns, (75, 450), refs, strong=bool(wall_patterns)),
        geometric_observation("repeated_layout", repeat_patterns, (2400, 15000), refs),
    ) if row is not None]
    if (bounds := architecture.bounds) is not None:
        width = bounds["max"]["x"] - bounds["min"]["x"]
        depth = bounds["max"]["y"] - bounds["min"]["y"]
        if min(width, depth) > 0:
            supports = tuple(unit for unit in UNITS if 1800 <= min(width, depth) * MM_PER_UNIT[unit]
                             and max(width, depth) * MM_PER_UNIT[unit] <= 200_000)
            observations.append(UnitObservation("extents", supports, 1, samples=(UnitSample((width, depth), supports),)))
    return tuple(observations)


def rank_scales(observations: tuple[UnitObservation, ...]) -> tuple[ScaleCandidate, ...]:
    def weight(row: UnitObservation) -> int:
        if row.family == "user":
            return 200
        if row.family in ("header", "dimension"):
            return 100
        return 4 if row.strong else 1

    ranked = []
    for unit in UNITS:
        support = [row for row in observations if unit in row.supports]
        conflicts = [row for row in observations if row.supports and unit not in row.supports]
        ranked.append(ScaleCandidate(
            unit, MM_PER_UNIT[unit], sum(map(weight, support)) - sum(weight(row) for row in conflicts if row.strong),
            tuple(dict.fromkeys(row.family for row in support)),
            tuple(dict.fromkeys(row.family for row in conflicts)),
        ))
    return tuple(sorted(ranked, key=lambda row: -row.score))


def resolve_units(
    drawing: IngestedDrawing, override: Unit | None = None, *,
    architecture: ArchitecturalObservations | None = None,
) -> UnitDecision:
    # A V1 override is authoritative and needs no geometric sweep for its wire projection.
    if override is not None and architecture is None:
        observations = (UnitObservation("user", (override,), 1, strong=True),)
        return UnitDecision(override, "confirmed", [{"unit": override, "evidence": ["user"]}], [],
                            rank_scales(observations), observations, "user_override")

    raw = drawing["records"]["insunits"]
    declared = HEADER_UNITS.get(raw) if raw is not None else None
    unsupported = raw not in (None, 0) and declared is None
    dimensions, refs, formatting = dimension_observations(drawing)
    architecture = architecture if architecture is not None else collect_architecture(drawing["records"], {})
    geometry = geometry_observations(drawing, architecture)
    observations = (*dimensions, *geometry)
    if declared:
        observations = (UnitObservation("header", (declared,), 1, strong=True), *observations)
    elif formatting:
        observations = (*observations, UnitObservation("imperial_format", ("in", "ft"), 1))
    if override:
        observations = (UnitObservation("user", (override,), 1, strong=True), *observations)
    ranked = rank_scales(observations)

    direct = {unit for row in observations if row.family in ("header", "dimension") for unit in row.supports}
    strong_geometry = [row for row in geometry if row.strong and row.supports]
    consensus = set.intersection(*(set(row.supports) for row in strong_geometry)) if strong_geometry else set()
    corroborated = len(strong_geometry) == 2 and len(consensus) == 1 and not architecture.limited
    extents = next((set(row.supports) for row in geometry if row.family == "extents"), set())
    layout = next((set(row.supports) for row in geometry if row.family == "repeated_layout"), set())
    thickness_diversity = next((row.count for row in strong_geometry if row.family == "wall_thickness"), 0)
    door_width_diversity = next((row.count for row in strong_geometry if row.family == "door_width"), 0)
    unit: Unit | None = None
    confidence: Confidence
    if override:
        unit, confidence, reason = override, "confirmed", "user_override"
    elif unsupported:
        confidence, reason = "conflicting" if direct else "unknown", "unsupported_header"
    elif len(direct) > 1:
        confidence, reason = "conflicting", "conflicting_metadata"
    elif direct:
        selected = next(iter(direct))
        if corroborated and selected not in consensus and (not extents or extents & consensus):
            confidence, reason = "conflicting", "metadata_conflicts_with_geometry"
        else:
            unit = selected
            confidence = "high" if declared or len(refs) > 1 else "medium"
            reason = "declared_unit" if declared else "explicit_dimension"
    elif len(strong_geometry) == 2 and not consensus:
        confidence, reason = "conflicting", "conflicting_geometry"
    elif corroborated and extents & consensus and (
            layout & consensus or thickness_diversity >= 2 or door_width_diversity >= 3):
        unit, confidence, reason = next(iter(consensus)), "medium", "corroborated_geometry"
    elif corroborated:
        confidence, reason = "low", "geometry_needs_corroboration"
    elif architecture.limited:
        confidence, reason = "low", "search_limit"
    else:
        confidence = "low" if any(row.support for row in ranked) else "unknown"
        reason = "insufficient_evidence"

    candidates: list[InspectionUnit] = []
    for candidate in ranked:
        if unit is not None and candidate.unit != unit:
            continue
        evidence: list[Evidence] = [kind for kind in ("user", "header", "dimension") if kind in candidate.support]
        if not evidence and any(family in candidate.support for family in ("door_width", "wall_thickness", "repeated_layout", "extents")):
            evidence.append("geometry")
        if not evidence and candidate.unit == "in" and "imperial_format" in candidate.support:
            evidence.append("header")
        if evidence:
            candidates.append({"unit": candidate.unit, "evidence": evidence})
    return UnitDecision(unit, confidence, candidates, refs, ranked, observations, reason, architecture.limited)
