# Plan detector: instructions to start

Copy-paste commands for Windows PowerShell, run from the repo root (`scan-to-design`). Nothing here needs Python on the host; everything runs in Docker. Private drawings stay on your disk, and every container runs with `--network none` unless a step says it needs the internet.

Background and design: [CAD_VISION_HINTS.md](CAD_VISION_HINTS.md). Status: experimental, off by default, and the AI-Hub licence gate in that file is still open, so use it for local evaluation only.

Steps 0, 2, 3 and 5 were run end to end on this machine, and the pre-labelling command in step 4 and the export in step 7 were run on the released model. Not run: step 1 (rebuilding the live stack, which is left to you), the CVAT labelling in step 4, and real training in step 6. For step 6 the config loaded, the data pipeline produced samples and training started, then the container was killed for lack of memory on CPU, which is expected at 1920 px. Those parts are marked.

## 0. One-time setup

```powershell
$W = "C:\Users\marke\Workspace\S2D\vision-work"      # outside the repo; keep private drawings here
New-Item -ItemType Directory -Force "$W\models","$W\data","$W\out" | Out-Null

# Put the current model somewhere durable (it is not in git).
Copy-Item <path-to>\floorplan-dfine-str.onnx "$W\models\"
(Get-FileHash "$W\models\floorplan-dfine-str.onnx").Hash      # expect 5CBBC5E55D0BD47CA1B7D7884B7C70770CEA5C00DF99D215A1696C958596A0BC

# Your drawings (DXF, PNG or JPG) go in $W\data
```

Build the tools image once. It is a separate image and does not touch the running stack:

```powershell
docker build -f deploy/backend.Dockerfile --target cad-worker --build-arg CAD_VISION=true -t sd-vision-tools .
```

A helper so the later commands stay short (paste it in each new PowerShell window):

```powershell
function Run-Vision($script, [string[]]$more) {
  docker run --rm --network none -e HOME=/tmp -e PYTHONPATH=/repo/cad-engine/src -e PYTHONDONTWRITEBYTECODE=1 `
    --entrypoint /opt/sd-cad/bin/python `
    --mount "type=bind,source=$PWD,target=/repo,readonly" `
    --mount "type=bind,source=$W\models,target=/models,readonly" `
    --mount "type=bind,source=$W\data,target=/data,readonly" `
    --mount "type=bind,source=$W\out,target=/out" `
    sd-vision-tools $script @more
}
```

## 1. Turn it on in the app

```powershell
$env:CAD_VISION_MODEL_DIR = "$W\models"
docker compose -f compose.yaml -f compose.vision.yaml up -d --build
```

This rebuilds the worker with the model runtime and restarts it. Upload a DXF as usual. Jobs that used the model record `vision: {modelSha256, hintCount}` in their trace. To turn it off, run `docker compose up -d --build` without the second file.

## 2. Does the model change anything on a drawing? (no labelling needed)

```powershell
Run-Vision /repo/cad-engine/tools/vision/compare.py @(
  "--model","/models/floorplan-dfine-str.onnx","--out","/out/results.json",
  "/data/plan1.dxf","/data/plan2.dxf")
```

Prints one row per drawing: detections found, then status and walls/openings/rooms without and with the model. Full detail is in `$W\out\results.json`. Run on the repo samples it gave `sample_house_mm.dxf  34  ok 15/12/5  ok 15/12/5`. The model changes nothing on drawings that draw doors as plain gaps.

## 3. Check the numbers against what you know is true

Count by hand, from the drawing, the walls, openings and rooms of a few drawings. Save them as `$W\data\truth.json`:

```json
{ "plan1.dxf": { "walls": 21, "openings": 9, "rooms": 5 } }
```

Any of the three keys can be left out. Then:

```powershell
Run-Vision /repo/cad-engine/tools/vision/compare.py @(
  "--model","/models/floorplan-dfine-str.onnx","--truth","/data/truth.json",
  "/data/plan1.dxf")
```

The last two columns, `miss w/o` and `miss with`, are the absolute count errors without and with the model. This checks counts only, not positions, so also open the same drawings in the app and look at the 2D and 3D views.

Do not use the validation drawings or the blind holdout for this. Use your own drawings.

## 4. Build a labelled dataset (not run here)

1. Make pre-labelled pages from your drawings:

   ```powershell
   Run-Vision /repo/cad-engine/tools/vision/prelabel.py @(
     "--model","/models/floorplan-dfine-str.onnx","--out","/out/dataset",
     "/data/plan1.dxf","/data/plan2.dxf")
   ```

   This writes `$W\out\dataset\images\*.png` and `annotations.json` (COCO; categories 1 wall, 2 door, 3 window, 4 railing). Tested on the sample house: 26 pre-labels.
2. Open the images in CVAT, import `annotations.json` as "COCO 1.0", and correct the boxes: add the missing doors and windows, delete wrong ones. Export as COCO 1.0.
3. Put the export in two folders: `train` and `val`. Split by drawing, so no house appears in both. Keep `val` to drawings that fit one 1920 px tile, which is most single apartments.

   ```
   $W\dataset\train\images\...   $W\dataset\train\annotations.json
   $W\dataset\val\images\...     $W\dataset\val\annotations.json
   ```

Raster plans (PNG/JPG) work too, but scale them first so a door is about 60 to 70 px long.

## 5. Score the detector on your validation set

One-time training image and code (needs the internet once):

```powershell
docker build -f cad-engine/tools/vision/export.Dockerfile -t sd-vision-export cad-engine/tools/vision
git clone https://github.com/Peterande/D-FINE "$W\D-FINE"; git -C "$W\D-FINE" checkout 956d170
git clone https://huggingface.co/digitalpresso/floorplan-dfine-str "$W\floorplan-dfine-str"
Copy-Item cad-engine\tools\vision\dfine_plan_finetune.yml "$W\D-FINE\configs\dfine\custom\"
```

Convert the released weights to the format the trainer reads, then score:

```powershell
function Run-Train($cmd) {
  docker run --rm --network none -e HOME=/tmp -e PYTHONDONTWRITEBYTECODE=1 `
    --mount "type=bind,source=$W,target=/work" -w /work/D-FINE sd-vision-export sh -c $cmd
}
Run-Train 'python -c "import torch; from safetensors.torch import load_file; torch.save({\"model\": load_file(\"/work/floorplan-dfine-str/model.safetensors\")}, \"/work/models/start.pth\")"'

Run-Train 'python train.py -c configs/dfine/custom/dfine_plan_finetune.yml -r /work/models/start.pth --test-only -d cpu --output-dir /work/out/eval -u val_dataloader.dataset.img_folder=/work/dataset/val/images val_dataloader.dataset.ann_file=/work/dataset/val/annotations.json'
```

The printed `Average Precision` and `Average Recall` lines are the detector's score on your corrected boxes. Record the numbers for the released model before training. They are the baseline a fine-tuned model must beat. (Tested on CPU with one image; a model scored against its own pre-labels gives AP 1.000, which only proves the pipeline runs.)

## 6. Fine-tune (needs an NVIDIA GPU; not run to completion here)

The same config was started on CPU here: it parsed, loaded the data and began the first training step, then Docker killed it for lack of memory. Training steps at 1920 px need GPU memory, so run this on a GPU machine. If you only have a small test set, use `-u train_dataloader.total_batch_size=1`; with fewer images than the batch size the trainer divides by zero.

The CPU image above is for scoring and export. Train on a machine with an NVIDIA GPU and the same folder layout, using the D-FINE repo's own Dockerfile or a CUDA PyTorch environment, then:

```bash
python train.py -c configs/dfine/custom/dfine_plan_finetune.yml -t models/start.pth --use-amp --seed 0 \
  --output-dir out/train
```

[dfine_plan_finetune.yml](../../../cad-engine/tools/vision/dfine_plan_finetune.yml) fine-tunes at the run-time scale (1920 px tiles, 75 px per metre) with low rates and 24 epochs. Those numbers are starting points, not tuned values; watch the validation AP each epoch and stop when it stops improving. The best checkpoint is `out/train/best_stg1.pth` or `best_stg2.pth`.

Training data rules: only your development drawings and new files you supply; never the validation drawings or the blind holdout.

## 7. Turn the new checkpoint into the app's model file

Put the checkpoint's weights where `export_onnx.py` expects them: a folder with `config.yml` and `model.safetensors`.

```powershell
# in the training container: save the weights as safetensors next to the released config.yml
Run-Train 'mkdir -p /work/mymodel && cp /work/floorplan-dfine-str/config.yml /work/mymodel/ && python -c "import torch; from safetensors.torch import save_file; s=torch.load(\"/work/out/train/best_stg1.pth\",map_location=\"cpu\"); s=s[\"ema\"][\"module\"] if \"ema\" in s else s[\"model\"]; save_file(s, \"/work/mymodel/model.safetensors\")"'

docker run --rm --network none -e HOME=/tmp -e PYTHONDONTWRITEBYTECODE=1 `
  --mount "type=bind,source=$PWD\cad-engine\tools\vision,target=/tools,readonly" `
  --mount "type=bind,source=$W,target=/work" sd-vision-export `
  python /tools/export_onnx.py --dfine-root /work/D-FINE --model-dir /work/mymodel --out /work/models/my-model.onnx
```

The export checks the ONNX scores against PyTorch and prints the file's SHA-256. The same command on the released weights reproduces the current model's fingerprint exactly, so the export route is trustworthy. The conversion line in this step has not been run on a trained checkpoint.

## 8. Compare old and new models, then switch

```powershell
Run-Vision /repo/cad-engine/tools/vision/compare.py @("--model","/models/my-model.onnx","--truth","/data/truth.json","/data/plan1.dxf")
```

Repeat step 3 with the new model and compare the `miss with` column to the old model's. If it is better, replace the file in `$W\models` with the same name `floorplan-dfine-str.onnx` and run `docker compose -f compose.yaml -f compose.vision.yaml up -d` to restart the worker (no rebuild needed).

## Before shipping

- The released weights were partly trained on AI-Hub 71465, whose terms for commercial use are not reviewed. Either confirm the terms or train from the COCO-only checkpoint on CC BY data plus your own drawings. See the licence section in [CAD_VISION_HINTS.md](CAD_VISION_HINTS.md).
- Anything that stays at `AMBIGUOUS_ROLE` or `INCOMPLETE_TOPOLOGY` after region and layer review should go to manual tracing, which is the product fallback and is not built yet.
