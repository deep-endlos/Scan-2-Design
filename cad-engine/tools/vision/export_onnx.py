"""Export a D-FINE plan detector (model + postprocessor) to ONNX for `python -m cad_engine detect`.

Build-time tool, not part of the engine runtime. Needs torch, torchvision, safetensors, onnx and
onnxruntime, plus an unmodified D-FINE checkout at commit 956d170 (Apache-2.0):

    git clone https://github.com/Peterande/D-FINE && git -C D-FINE checkout 956d170
    git clone https://huggingface.co/digitalpresso/floorplan-dfine-str
    python export_onnx.py --dfine-root D-FINE --model-dir floorplan-dfine-str --out floorplan-dfine-str.onnx

A fine-tuned checkpoint exports the same way: point --model-dir at a folder with its config.yml
and model.safetensors. The script checks the ONNX scores against PyTorch on one tile and prints
the file's SHA-256, which the engine records in every trace that used its hints.
"""

import argparse
import hashlib
import sys
from pathlib import Path

TILE = 1920


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dfine-root", type=Path, required=True)
    parser.add_argument("--model-dir", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    import numpy as np
    import onnxruntime
    import torch
    from safetensors.torch import load_file

    sys.path.insert(0, str(args.dfine_root))
    from src.core import YAMLConfig  # upstream D-FINE

    config = YAMLConfig(str(args.model_dir / "config.yml"))
    config.model.load_state_dict(load_file(str(args.model_dir / "model.safetensors")), strict=True)

    class Detector(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.model = config.model.deploy()
            self.postprocessor = config.postprocessor.deploy()

        def forward(self, images, orig_target_sizes):
            return self.postprocessor(self.model(images), orig_target_sizes)

    model = Detector().eval()
    images = torch.rand(1, 3, TILE, TILE)
    sizes = torch.tensor([[float(TILE), float(TILE)]])
    with torch.no_grad():
        reference = model(images, sizes)
    torch.onnx.export(model, (images, sizes), str(args.out), input_names=["images", "orig_target_sizes"],
                      output_names=["labels", "boxes", "scores"], opset_version=17, do_constant_folding=True,
                      dynamic_axes={"images": {0: "N"}, "orig_target_sizes": {0: "N"}})
    session = onnxruntime.InferenceSession(str(args.out), providers=["CPUExecutionProvider"])
    _, _, scores = session.run(None, {"images": images.numpy(), "orig_target_sizes": sizes.numpy()})
    error = float(np.abs(scores - reference[2].numpy()).max())
    if error > 1e-3:
        raise SystemExit(f"ONNX scores differ from PyTorch by {error}")
    with args.out.open("rb") as reader:
        print(f"{args.out} sha256={hashlib.file_digest(reader, 'sha256').hexdigest()} max_score_error={error:.2e}")


if __name__ == "__main__":
    main()
