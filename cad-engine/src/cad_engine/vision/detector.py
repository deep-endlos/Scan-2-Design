"""Tiled plan-structure detection with ONNX Runtime.

Reproduces the published inference protocol of the floorplan-dfine-str detector: 1920 px
tiles with 25 % overlap, per-tile detection, then per-class NMS across tiles. The exported
graph includes the D-FINE postprocessor, so it returns labels, page boxes and scores.
"""

import hashlib
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ..extraction.vision import VisionHint
from .raster import TILE, Page

OVERLAP = 0.25
SCORE_THRESHOLD = 0.3
NMS_IOU = 0.6
LABELS = {1: "wall", 2: "door", 3: "window", 4: "railing"}


@dataclass(frozen=True, slots=True)
class Detector:
    session: object
    sha256: str

    @classmethod
    def load(cls, path: Path, threads: int = 1) -> "Detector":
        import onnxruntime

        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        # The arena keeps freed tensors mapped; without it one tile stays near 1.3 GB.
        options.enable_cpu_mem_arena = False
        with path.open("rb") as reader:
            digest = hashlib.file_digest(reader, "sha256").hexdigest()
        session = onnxruntime.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
        return cls(session, digest)

    def detect(self, page: Page) -> tuple[VisionHint, ...]:
        hints = [VisionHint(kind, score, page.box_wcs(*bounds)) for kind, score, bounds in self.detect_pixels(page.pixels)]
        return tuple(sorted(hints, key=lambda hint: (-hint.score, hint.kind, hint.bounds_wcs)))

    def detect_pixels(self, pixels: np.ndarray) -> list[tuple[str, float, tuple[float, float, float, float]]]:
        """Boxes in page pixels (x0, y0, x1, y1) for a white page at least one tile wide and high."""
        height, width = pixels.shape[:2]
        boxes, scores, labels = [], [], []
        for y0 in tile_starts(height):
            for x0 in tile_starts(width):
                tile = pixels[y0:y0 + TILE, x0:x0 + TILE]
                images = (tile.astype(np.float32) / 255.0).transpose(2, 0, 1)[None]
                size = np.array([[TILE, TILE]], dtype=np.float32)
                tile_labels, tile_boxes, tile_scores = self.session.run(
                    None, {"images": images, "orig_target_sizes": size})
                keep = tile_scores[0] > SCORE_THRESHOLD
                found = tile_boxes[0][keep].astype(np.float64)
                found[:, [0, 2]] += x0
                found[:, [1, 3]] += y0
                boxes.append(found)
                scores.append(tile_scores[0][keep])
                labels.append(tile_labels[0][keep])
        boxes, scores, labels = np.concatenate(boxes), np.concatenate(scores), np.concatenate(labels)
        found = []
        for label in sorted(set(labels.tolist())):
            if label not in LABELS:
                continue
            mine = labels == label
            for i in nms(boxes[mine], scores[mine], NMS_IOU):
                found.append((LABELS[label], round(float(scores[mine][i]), 4), tuple(boxes[mine][i].tolist())))
        return found


def tile_starts(size: int) -> list[int]:
    """Full tiles only: pages are drawn at least one tile wide and high."""
    stride = round(TILE * (1 - OVERLAP))
    starts = list(range(0, size - TILE + 1, stride))
    return starts if starts[-1] == size - TILE else [*starts, size - TILE]


def nms(boxes: np.ndarray, scores: np.ndarray, threshold: float) -> list[int]:
    order = list(np.argsort(-scores, kind="stable"))
    area = (boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])
    keep = []
    while order:
        i, rest = order[0], np.asarray(order[1:], dtype=int)
        keep.append(int(i))
        if not rest.size:
            break
        w = np.clip(np.minimum(boxes[i, 2], boxes[rest, 2]) - np.maximum(boxes[i, 0], boxes[rest, 0]), 0, None)
        h = np.clip(np.minimum(boxes[i, 3], boxes[rest, 3]) - np.maximum(boxes[i, 1], boxes[rest, 1]), 0, None)
        overlap = w * h / (area[i] + area[rest] - w * h)
        order = list(rest[overlap <= threshold])
    return keep
