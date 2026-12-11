"""Make a fine-tuning dataset: page images plus detector pre-labels in COCO format.

Annotators correct the pre-labels (for example in CVAT or Label Studio, both import COCO) instead
of drawing every box. DXF files are drawn with the engine's own rasterizer, exactly as `detect`
sees them, so training and inference pages match. Raster plans (PNG/JPG) are used as they are
and only padded to one tile; for best results scale them first so a door is about 60-70 px long.

    python prelabel.py --model floorplan-dfine-str.onnx --out dataset plan1.dxf plan2.png ...

Writes dataset/images/*.png and dataset/annotations.json (categories wall, door, window, railing,
ids 1-4 as in the detector). Raster inputs need Pillow. Keep private drawings and their pages
out of version control and external services.
"""

import argparse
import hashlib
import json
import re
import struct
import zlib
from pathlib import Path

import numpy as np

from cad_engine.ingest import read_dxf
from cad_engine.ingest.normalization import normalize_drawing
from cad_engine.vision.detector import LABELS, Detector
from cad_engine.vision.raster import TILE, draw_page


def write_png(path: Path, rgb: np.ndarray) -> None:
    height, width = rgb.shape[:2]
    raw = b"".join(b"\x00" + rgb[y].tobytes() for y in range(height))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 6))
                     + chunk(b"IEND", b""))


def dxf_page(path: Path) -> np.ndarray | None:
    data = path.read_bytes()
    revision = re.search(rb"\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*(AC\d+)", data)
    request = {"schemaVersion": 1, "operation": "extract", "overrides": {}, "context": {
        "projectId": "dataset", "sourceId": "dataset", "jobId": "dataset", "attempt": 1, "baseVersion": None,
        "artifact": {"sourceKind": "dxf", "sha256": hashlib.sha256(data).hexdigest(), "sizeBytes": len(data),
                     "dxfRevision": revision.group(1).decode() if revision else "AC1015"}}}
    drawing = read_dxf(path, request)
    transform = normalize_drawing(drawing, {}).transform
    page = draw_page(drawing, transform.mm_per_drawing_unit) if transform else None
    return None if page is None else page.pixels


def raster_page(path: Path) -> np.ndarray:
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = None
    image = np.asarray(Image.open(path).convert("RGB"))
    height, width = image.shape[:2]
    page = np.full((max(height, TILE), max(width, TILE), 3), 255, np.uint8)
    page[:height, :width] = image
    return page


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("inputs", nargs="+", type=Path)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--min-score", type=float, default=0.4, help="pre-labels below this are left out")
    parser.add_argument("--threads", type=int, default=4)
    args = parser.parse_args()

    detector = Detector.load(args.model, args.threads)
    (args.out / "images").mkdir(parents=True, exist_ok=True)
    coco = {"images": [], "annotations": [], "info": {"preLabelModelSha256": detector.sha256},
            "categories": [{"id": key, "name": name} for key, name in LABELS.items()]}
    ids = {name: key for key, name in LABELS.items()}
    for index, source in enumerate(args.inputs, start=1):
        pixels = dxf_page(source) if source.suffix.lower() == ".dxf" else raster_page(source)
        if pixels is None:
            print(f"skipped {source.name}: no unit or page too large")
            continue
        name = f"{index:05d}-{source.stem}.png"
        write_png(args.out / "images" / name, pixels)
        coco["images"].append({"id": index, "file_name": name, "width": int(pixels.shape[1]),
                               "height": int(pixels.shape[0])})
        found = [row for row in detector.detect_pixels(pixels) if row[1] >= args.min_score]
        for kind, score, (x0, y0, x1, y1) in found:
            coco["annotations"].append({
                "id": len(coco["annotations"]) + 1, "image_id": index, "category_id": ids[kind],
                "bbox": [round(x0, 1), round(y0, 1), round(x1 - x0, 1), round(y1 - y0, 1)],
                "area": round((x1 - x0) * (y1 - y0), 1), "iscrowd": 0, "score": score,
            })
        print(f"{name}: {len(found)} pre-labels")
    (args.out / "annotations.json").write_text(json.dumps(coco, indent=1))


if __name__ == "__main__":
    main()
