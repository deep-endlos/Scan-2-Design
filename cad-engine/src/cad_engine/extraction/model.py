"""Metric features and provenance used only during architectural extraction."""

import hashlib
import json
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from math import dist
from typing import Literal

from shapely import LineString, STRtree, box
from shapely.geometry.base import BaseGeometry

from ..contracts.records import EntityRef, Point
from ..contracts.wire import Diagnostic, ReviewCode
from ..diagnostics import EngineError

XY = tuple[float, float]
BoundsTuple = tuple[float, float, float, float]
SNAP = 10.0  # Canonical wall-graph endpoint tolerance.
THICKNESS_TOLERANCE = 5.0
MIN_WALL_THICKNESS = 50.0
MAX_WALL_THICKNESS = 600.0
DEFAULT_WALL_THICKNESS = 150.0
PARALLEL_SINE = 0.015


def point(xy: XY) -> Point:
    return {"x": xy[0], "y": xy[1]}


def rounded(xy: XY) -> XY:
    return round(xy[0], 6) or 0.0, round(xy[1], 6) or 0.0


def vector(a: XY, b: XY) -> XY:
    return b[0] - a[0], b[1] - a[1]


def cross(a: XY, b: XY) -> float:
    return a[0] * b[1] - a[1] * b[0]


def dot(a: XY, b: XY) -> float:
    return a[0] * b[0] + a[1] * b[1]


@dataclass(frozen=True)
class Axis:
    a: XY
    b: XY
    length: float = field(init=False)
    direction: XY = field(init=False)

    def __post_init__(self) -> None:
        length = dist(self.a, self.b)
        object.__setattr__(self, "length", length)
        delta = vector(self.a, self.b)
        object.__setattr__(self, "direction", (delta[0] / length, delta[1] / length))

    def at(self, station: float, offset: float = 0) -> XY:
        dx, dy = self.direction
        return self.a[0] + station * dx - offset * dy, self.a[1] + station * dy + offset * dx

    def along(self, p: XY) -> float:
        return dot(self.direction, vector(self.a, p))

    def across(self, p: XY) -> float:
        return cross(self.direction, vector(self.a, p))

    def interval(self, other: "Axis") -> tuple[float, float]:
        first, last = self.along(other.a), self.along(other.b)
        return min(first, last), max(first, last)

    def intersection(self, other: "Axis") -> tuple[float, float] | None:
        determinant = cross(self.direction, other.direction)
        if abs(determinant) <= PARALLEL_SINE:
            return None
        delta = vector(self.a, other.a)
        return cross(delta, other.direction) / determinant, cross(delta, self.direction) / determinant

    def geometry(self) -> LineString:
        return LineString((self.a, self.b))


def ordered_axis(a: XY, b: XY) -> Axis:
    return Axis(min(a, b), max(a, b))


def ref_key(ref: EntityRef) -> str:
    steps = [f'{item["handle"]}[{item["row"]},{item["column"]}]' for item in ref["insertPath"]]
    return "/".join([*steps, ref["handle"]])


def refs_union(*groups: Iterable[EntityRef]) -> tuple[EntityRef, ...]:
    refs = {ref_key(ref): ref for group in groups for ref in group}
    return tuple(refs[key] for key in sorted(refs))


def geometry_id(prefix: str, *seed: object) -> str:
    key = json.dumps(seed, separators=(",", ":"), ensure_ascii=True)
    return prefix + hashlib.sha256(key.encode()).hexdigest()[:24]


class SpatialIndex:
    """Budget spatial candidates as well as the ingestion record count."""

    def __init__(self, geometries: Sequence[BaseGeometry], budget: "Budget") -> None:
        self.tree = STRtree(geometries)
        self.budget = budget

    def nearby(self, geometry: BaseGeometry, margin: float) -> list[int]:
        x0, y0, x1, y1 = geometry.bounds
        candidates = self.tree.query(box(x0 - margin, y0 - margin, x1 + margin, y1 + margin))
        self.budget.spend(len(candidates))
        return sorted(map(int, candidates))


@dataclass
class Budget:
    remaining: int = 2_000_000

    def spend(self, amount: int = 1) -> None:
        self.remaining -= amount
        if self.remaining < 0:
            raise EngineError("LIMIT_EXCEEDED")


DiagnosticCode = ReviewCode | Literal[
    "UNSUPPORTED_ENTITY", "UNSUPPORTED_COORDINATES", "UNRESOLVED_BLOCK",
    "DEGENERATE_GEOMETRY", "UNSUPPORTED_HATCH", "IGNORED_DECORATION",
]


class Diagnostics:
    def __init__(self, initial: list[Diagnostic]) -> None:
        self.rows: dict[tuple, Diagnostic] = {}
        self.examples: dict[tuple, set[str]] = {}
        for row in initial:
            self.add(row["code"], row["examples"], stage=row["stage"], severity=row["severity"], count=row["count"])

    def add(
        self, code: DiagnosticCode, refs: Iterable[EntityRef] = (), *,
        stage: Literal["ingestion", "classification", "extraction"] = "extraction",
        severity: Literal["info", "warning", "error"] = "warning", count: int = 1,
    ) -> None:
        key = stage, severity, code
        row = self.rows.setdefault(key, {"code": code, "stage": stage, "severity": severity, "count": 0, "examples": []})
        examples = self.examples.setdefault(key, set())
        row["count"] += count
        for ref in refs:
            if len(examples) == 20:
                break
            token = ref_key(ref)
            if token not in examples:
                row["examples"].append(ref)
                examples.add(token)

    def result(self) -> list[Diagnostic]:
        return [self.rows[key] for key in sorted(self.rows)[:128]]
