"""Local-only reference render using ezdxf 1.4.4 and Matplotlib 3.10.8."""

import argparse
import json
from pathlib import Path

import ezdxf
import matplotlib
import numpy as np
from PIL import Image

from ezdxf.addons.drawing import Frontend, RenderContext
from ezdxf.addons.drawing.config import BackgroundPolicy, Configuration
from ezdxf.addons.drawing.matplotlib import MatplotlibBackend


def load_mask(path):
    pixels = np.asarray(Image.open(path).convert("RGB"), dtype=np.int16)
    background = np.median(pixels.reshape(-1, 3), axis=0)
    return np.max(np.abs(pixels - background), axis=-1) > 27


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("name")
    parser.add_argument("--line", action="append", default=[])
    parser.add_argument("--dimension", action="append", default=[])
    args = parser.parse_args()

    output = Path("cad-benchmark-results/source-viewer")
    metrics = json.loads((output / f"{args.name}-metrics.json").read_text())
    width, height = metrics["width"], metrics["height"]
    camera = metrics["camera"]
    units = camera["drawingUnitsPerCssPixel"]
    cx, cy = camera["centerWcs"]["x"], camera["centerWcs"]["y"]
    doc = ezdxf.readfile(args.input)
    model = doc.modelspace()

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    figure = plt.figure(figsize=(width / 100, height / 100), dpi=100, facecolor="#202830")
    axis = figure.add_axes((0, 0, 1, 1))
    axis.set_axis_off()
    config = Configuration(background_policy=BackgroundPolicy.CUSTOM, custom_bg_color="#202830")
    Frontend(RenderContext(doc), MatplotlibBackend(axis), config=config).draw_layout(model)
    figure.set_size_inches((width + 0.001) / 100, (height + 0.001) / 100)
    axis.set_position((0, 0, 1, 1))
    axis.set_aspect("equal", adjustable="box")
    axis.set_xlim(cx - width * units / 2, cx + width * units / 2)
    axis.set_ylim(cy - height * units / 2, cy + height * units / 2)
    reference = output / f"{args.name}-reference.png"
    figure.savefig(reference, dpi=100, facecolor="#202830")
    plt.close(figure)

    viewer = load_mask(output / f"{args.name}-working.png")
    independent = load_mask(reference)
    assert viewer.shape == independent.shape == (height, width)

    def pixel(point):
        return round(width / 2 + (point.x - cx) / units), round(height / 2 - (point.y - cy) / units)

    def count(mask, point, radius):
        x, y = pixel(point)
        return int(mask[max(0, y - radius): y + radius + 1, max(0, x - radius): x + radius + 1].sum())

    lines = [doc.entitydb[handle] for handle in args.line] or list(model.query("LINE"))[:4]
    score = {"lineLandmarks": [], "dimensionAnchors": []}
    for line in lines:
        samples = [line.dxf.start.lerp(line.dxf.end, weight) for weight in (0.2, 0.5, 0.8)]
        samples = [point for point in samples if 4 <= pixel(point)[0] < width - 4 and 4 <= pixel(point)[1] < height - 4]
        score["lineLandmarks"].append({
            "handle": line.dxf.handle,
            "samples": len(samples),
            "viewerHits": sum(count(viewer, point, 3) > 0 for point in samples),
            "referenceHits": sum(count(independent, point, 3) > 0 for point in samples),
        })
    for handle in args.dimension:
        entity = doc.entitydb[handle]
        anchors = [text.dxf.insert for text in entity.virtual_entities() if text.dxftype() in ("TEXT", "MTEXT")]
        score["dimensionAnchors"].append({
            "handle": handle,
            "references": [
                {"viewerPixels": count(viewer, point, 9), "referencePixels": count(independent, point, 9)}
                for point in anchors if 10 <= pixel(point)[0] < width - 10 and 10 <= pixel(point)[1] < height - 10
            ],
        })
    (output / f"{args.name}-reference.json").write_text(json.dumps(score, indent=2))
    print(json.dumps(score))


if __name__ == "__main__":
    main()
