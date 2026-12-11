"""Optional detector hints that corroborate CAD evidence.

A hint is an axis-aligned box from a raster object detector (wall, door, window, railing)
in drawing WCS units. Hints never create geometry: every hypothesis they help keep is still
made of authored CAD entities and cites them as support. They only stand in for a missing
second piece of drafting evidence, such as the leaf line of a door swing.
"""

from dataclasses import dataclass
from typing import Literal

from shapely import Polygon, STRtree, box
from shapely.geometry.base import BaseGeometry

from ..ingest.normalization import CoordinateTransform

HintKind = Literal["wall", "door", "window", "railing"]
# Detector confidence a hint needs before it may corroborate CAD geometry.
MIN_SCORE = {"wall": 0.6, "door": 0.8, "window": 0.6, "railing": 0.6}
# Boxes are fitted to raster strokes; allow for stroke width and box jitter.
BOX_MARGIN_MM = 60.0


@dataclass(frozen=True, slots=True)
class VisionHint:
    kind: HintKind
    score: float
    bounds_wcs: tuple[float, float, float, float]   # x0, y0, x1, y1 in drawing units


@dataclass(frozen=True, slots=True)
class LocalHint:
    kind: HintKind
    score: float
    area: Polygon   # local millimetres, grown by BOX_MARGIN_MM


class Hints:
    """Confident hints in the local millimetre frame of one normalization."""

    def __init__(self, hints: tuple[VisionHint, ...], transform: CoordinateTransform | None):
        local = []
        if transform is not None:
            for hint in hints:
                if hint.score < MIN_SCORE.get(hint.kind, 1.0):
                    continue
                x0, y0, x1, y1 = hint.bounds_wcs
                a = transform.to_mm({"x": min(x0, x1), "y": min(y0, y1)})
                b = transform.to_mm({"x": max(x0, x1), "y": max(y0, y1)})
                local.append(LocalHint(hint.kind, hint.score, box(*a, *b).buffer(BOX_MARGIN_MM, join_style="mitre")))
        self.items = tuple(local)
        self._tree = STRtree([hint.area for hint in self.items]) if self.items else None

    def __bool__(self) -> bool:
        return bool(self.items)

    def covering(self, kind: HintKind, geometry: BaseGeometry) -> LocalHint | None:
        """The most confident hint of a kind whose box covers the geometry."""
        if self._tree is None:
            return None
        found = [self.items[i] for i in self._tree.query(geometry, predicate="covered_by")]
        return max((hint for hint in found if hint.kind == kind), key=lambda hint: hint.score, default=None)


NO_HINTS = Hints((), None)
