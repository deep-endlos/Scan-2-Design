"""Optional raster detector that corroborates CAD evidence (see extraction/vision.py).

Requires the `vision` extra (ONNX Runtime) and a model file; without either the engine runs
unchanged. Detection runs as its own CLI operation because one tile needs about 11 s of CPU
and 1.3 GB of memory, beyond the extraction limits.
"""

from pathlib import Path

from ..contracts.wire import IngestedDrawing, Request
from ..extraction.vision import VisionHint
from ..ingest.normalization import normalize_drawing


def detect_hints(drawing: IngestedDrawing, request: Request, model: Path, threads: int = 1) -> dict:
    from .detector import Detector
    from .raster import draw_page

    evidence = normalize_drawing(drawing, request.get("overrides", {}))
    result = {"status": "skipped", "hints": []}
    if evidence.transform is None:
        return {**result, "reason": "AMBIGUOUS_UNITS"}
    page = draw_page(drawing, evidence.transform.mm_per_drawing_unit, request.get("overrides", {}).get("regionWcs"))
    if page is None:
        return {**result, "reason": "PAGE_LIMIT"}
    detector = Detector.load(model, threads)
    hints = detector.detect(page)
    return {"status": "ok", "modelSha256": detector.sha256, "pxPerUnit": page.px_per_unit,
            "hints": [{"kind": h.kind, "score": h.score, "boundsWcs": list(h.bounds_wcs)} for h in hints]}


def parse_hints(value: dict) -> tuple[VisionHint, ...]:
    if value.get("status") != "ok":
        return ()
    return tuple(VisionHint(row["kind"], float(row["score"]), tuple(map(float, row["boundsWcs"])))
                 for row in value["hints"])


__all__ = ["detect_hints", "parse_hints"]
