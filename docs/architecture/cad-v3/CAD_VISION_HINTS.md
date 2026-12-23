# CAD V3 plan-detector hints

**Historical V3.5 experiment.** The [V3.6 direct import worker](DIRECT_3D_IMPORT.md) no longer runs the detector. The worker activation instructions below apply only to V3.5. Keep detector evaluation offline pending the licensing review.

## What it does

An object detector looks at a drawing of the plan and boxes walls, doors, windows and railings. The engine uses confident boxes only as **corroboration** for evidence it has already drawn from the CAD file:

| Where | Without hints | With a confident box |
|---|---|---|
| Building context (`Recognizer.require_building_context`) | A wall group needs a drawn door swing or an enclosed room label | A door box touching the group also counts |
| Plan-view test (`Recognizer.views`) | 2 room labels, 1 label and 2 swings, or 3 swings | Door boxes count as swings (the larger count is used, never the sum) |
| Door swing (`_opening_evidence._swing`) | An unnamed arc needs a drawn leaf, jamb or wall witness | A door box around the arc and its hinge stands in; both radials are offered as terminal spans and association keeps one only if exactly one fits |

Hints never create geometry. Every published wall, door and window is still made of authored entities and cites them as `sourceRefs`. When hints were used, the trace records `vision: {modelSha256, hintCount}`.

Thresholds: door 0.8, other classes 0.6 (`extraction/vision.py: MIN_SCORE`). Boxes are grown by 60 mm for stroke width and box jitter.

## How it runs

1. `python -m cad_engine detect <dxf> --request <extract request> --output hints.json --model <onnx> --threads N`
   - Draws model-space linework at 75 px/m: paths and hatch outlines only. Text and exploded dimensions are left out, because dimension lines look like walls. This is `vision/raster.py`, in numpy, with no matplotlib or Pillow.
   - With `overrides.regionWcs`, only that region is drawn. A plan the user picks from a multi-plan sheet therefore fits the page limit.
   - The page limit is 4 tiles of 1920 × 1920 px. A larger page, or unresolved units, gives `status: skipped` and no hints.
   - Uses the published protocol: 1920 px tiles with 25 % overlap, score > 0.3, per-class NMS at IoU 0.6 (`vision/detector.py`).
2. `python -m cad_engine extract ... --v3 --hints hints.json`
   - Hints are accepted only for the same artifact SHA-256 (`INVALID_REQUEST` otherwise).
   - Skipped detection leaves the output byte-identical (test `test_skipped_detection_leaves_extraction_unchanged`).

Worker (`backend/src/worker/source/cad.ts: detectHints`):
- Runs only when `CAD_VISION_MODEL` is set and V3 is enabled.
- Uses its own limits: 3 GiB address space, 300 s CPU, 180 s deadline.
- Any detection failure other than cancellation falls back to extraction without hints. Assistance never fails a job.

Measured on CPU:
- One tile takes about 11 s single-threaded, 5.4 s with 4 threads.
- Peak RSS is 1.3 GB with the arena off.
- A single-plan house takes 7–15 s in total.

## Deployment

```
docker build --platform linux/amd64 --target cad-worker --build-arg CAD_VISION=true -f deploy/backend.Dockerfile .
# then mount the folder with the .onnx at /models and set CAD_VISION_MODEL=/models/floorplan-dfine-str.onnx
```

- The image build argument `CAD_VISION=true` adds ONNX Runtime 1.32.0 (MIT, about 80 MB) and its hash-pinned dependencies from `cad-engine/requirements-vision.txt`: flatbuffers (Apache-2.0), packaging (Apache-2.0 or BSD-2-Clause) and protobuf (BSD-3-Clause).
- numpy is already in the engine.
- The default build is unchanged.

## Model and provenance

- `digitalpresso/floorplan-dfine-str`: D-FINE-M, 19.9 M parameters, Apache-2.0 weights, inference through unmodified D-FINE at commit 956d170 (Apache-2.0).
- Exported to ONNX with `cad-engine/tools/vision/export_onnx.py`. The script checks scores against PyTorch.
- On the reference house the ONNX output matched all 80 PyTorch boxes at IoU > 0.9.
- The `.onnx` file is not in version control. Its SHA-256 is recorded per trace.

### License gate (open, blocks enablement beyond local evaluation)

- The weights are Apache-2.0.
- They were trained partly on **AI-Hub dataset 71465** (Korea, NIA). Its terms of use, including commercial use and use outside Korea, have **not been reviewed**.
- The other sources are CC BY 4.0: Swiss Dwellings, SYNBUILD-3D and Floorplan Synthetic 2500. They need attribution, which is in the model's NOTICE.
- Before enabling this for users, either:
  1. confirm the AI-Hub terms permit our use of weights trained on that data, or
  2. train our own weights from the COCO-only D-FINE-M checkpoint on CC BY sources plus our own drawings, using the same export and the same engine code.

## Fine-tuning

`cad-engine/tools/vision/prelabel.py` turns DXF files and raster plans into a COCO dataset:
- page images, drawn by the same rasterizer the worker uses, so training and inference pages match;
- detector pre-labels to correct in CVAT or Label Studio instead of drawing every box.

Train with D-FINE's own trainer from the current weights, or from the COCO-only checkpoint (see the license gate). Then re-export with `export_onnx.py`.

Rules for the training data:
- Training data must not include validation or blind-holdout drawings.
- Keep private pages out of version control and external services.

## Current effect (development drawings, engine v3.5)

See the results of the measurement in the change that introduced this note. Briefly:
- On the reference house, detector-corroborated swings attach 1 door and close 1 room that the engine could not close without them.
- Restoring the room-label clause of the plan-view test matters more on the development set than the detector does.
- Most development drawings draw doors as plain gaps, which this detector rarely boxes.

## Fallback: manual tracing

Product direction: when a drawing is too complex for automatic CAD-to-3D, the user traces it by hand instead. This applies when it stays at `AMBIGUOUS_ROLE` or `INCOMPLETE_TOPOLOGY` after region and layer review.

- The existing raster path already has underlay, calibration and tracing.
- The rasterizer here can provide that underlay for a DXF with an exact, known scale (px per drawing unit), so no two-point calibration is needed.
- Wiring that into the review screen is the next product step and is not part of this change.
