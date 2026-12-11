"""Draw model-space linework as a black-on-white page for the plan detector.

The detector was trained on plan drawings where a door is roughly 60-70 px long, so pages are
drawn at a fixed 75 px per metre. Only authored linework is drawn: paths and hatch boundaries.
Text and exploded dimensions are left out, because dimension lines read as thin walls.
"""

from dataclasses import dataclass
from math import ceil

import numpy as np

from ..contracts.records import Bounds
from ..contracts.wire import IngestedDrawing
from ..ingest.normalization import paths_wcs

PX_PER_METRE = 75.0
TILE = 1920
MARGIN_PX = 40
# Pages beyond this many pixels are not drawn; the engine then runs without hints.
MAX_PIXELS = 4 * TILE * TILE


@dataclass(frozen=True, slots=True)
class Page:
    pixels: np.ndarray            # uint8, height x width x 3, white background
    px_per_unit: float            # page pixels per drawing unit
    origin_wcs: tuple[float, float]   # WCS point drawn at pixel (0, 0): minimum x, maximum y

    def box_wcs(self, x0: float, y0: float, x1: float, y1: float) -> tuple[float, float, float, float]:
        ox, oy = self.origin_wcs
        k = self.px_per_unit
        return ox + x0 / k, oy - y1 / k, ox + x1 / k, oy - y0 / k


def _drawn(entity: dict) -> bool:
    if entity["space"]["kind"] != "model" or entity["kind"] not in ("path", "hatch"):
        return False
    return not any(step["block"].startswith("*D") for step in entity["ref"]["insertPath"])


def draw_page(drawing: IngestedDrawing, mm_per_unit: float, region: Bounds | None = None) -> Page | None:
    """Return the page, or None when nothing is drawn or the page exceeds MAX_PIXELS.

    With a confirmed region only that part of the sheet is drawn, so one plan on a large
    multi-plan sheet still fits the pixel limit.
    """
    rings = []
    for entity in drawing["records"]["entities"]:
        if not _drawn(entity):
            continue
        for path in paths_wcs(entity):
            points = [(p["x"], p["y"]) for p in path["pointsWcs"]]
            if path["closed"] and points:
                points.append(points[0])
            if len(points) > 1:
                ring = np.asarray(points, dtype=np.float64)
                if region is None or (
                    ring[:, 0].max() >= region["min"]["x"] and ring[:, 0].min() <= region["max"]["x"]
                    and ring[:, 1].max() >= region["min"]["y"] and ring[:, 1].min() <= region["max"]["y"]
                ):
                    rings.append(ring)
    if not rings:
        return None
    every = np.concatenate(rings)
    lo, hi = every.min(axis=0), every.max(axis=0)
    if region is not None:
        lo = np.maximum(lo, (region["min"]["x"], region["min"]["y"]))
        hi = np.minimum(hi, (region["max"]["x"], region["max"]["y"]))
        if (hi <= lo).any():
            return None
    k = PX_PER_METRE * mm_per_unit / 1000.0
    width = max(TILE, ceil((hi[0] - lo[0]) * k) + 2 * MARGIN_PX)
    height = max(TILE, ceil((hi[1] - lo[1]) * k) + 2 * MARGIN_PX)
    if width * height > MAX_PIXELS:
        return None
    origin = (float(lo[0] - MARGIN_PX / k), float(hi[1] + MARGIN_PX / k))
    ink = np.zeros((height, width), dtype=bool)
    for ring in rings:
        px = (ring[:, 0] - origin[0]) * k
        py = (origin[1] - ring[:, 1]) * k
        a, b = np.stack([px[:-1], py[:-1]], 1), np.stack([px[1:], py[1:]], 1)
        steps = np.maximum(1, np.ceil(np.abs(b - a).max(axis=1) * 2)).astype(int)
        t = np.concatenate([np.linspace(0, 1, n + 1) for n in steps])
        start = np.repeat(a, steps + 1, axis=0)
        delta = np.repeat(b - a, steps + 1, axis=0)
        samples = np.rint(start + delta * t[:, None]).astype(int)
        # Linework leaving a cropped page is cut at the edge, not piled onto it.
        x, y = samples[:, 0], samples[:, 1]
        inside = (x >= 0) & (x < width) & (y >= 0) & (y < height)
        ink[y[inside], x[inside]] = True
    # Two-pixel strokes, close to a 0.25 mm pen at this scale.
    ink[:, 1:] |= ink[:, :-1].copy()
    ink[1:, :] |= ink[:-1, :].copy()
    pixels = np.where(ink, 0, 255).astype(np.uint8)
    return Page(np.repeat(pixels[:, :, None], 3, axis=2), k, origin)
