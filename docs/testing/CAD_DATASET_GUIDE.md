# CAD benchmark dataset guide

Use the exact supplied files under `datasets/cad/`. The directory and `cad-benchmark-results/` are ignored. Preserve group content, header, units and handles. A differently exported drawing is a new fixture. Keep the confidential original, derived vectors, local browser captures and human office reference outside version control. Keep comparison offline and do not paste drawing content into issue trackers or public reports.

| Input | Use | Reference |
| --- | --- | --- |
| `datasets/cad/sample_rectangle_centerline_mm.dxf` | Declared mm, 6,000 × 4,000 mm centerline smoke, four walls and one 22.5225 m² room after default 150 mm thickness. | [Independent rectangle reference](../../backend/test/cad/fixtures/sample_rectangle_centerline_mm.json) |
| `datasets/cad/sample_house_mm.dxf` | Declared mm, aperture gaps, both thickness families, five rooms, five doors, seven windows, two columns, one beam and five text labels. | [Independent house reference](../../backend/test/cad/fixtures/sample_house_mm.json) |
| `datasets/cad/704.dxf` | 5,706,041 bytes, SHA-256 `ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759`. Compare the default guess with dimension-supported inches. | [Evidence and exclusions](../reports/cad-v2/CAD_EXTRACTION_AUDIT.md) |
| `shared/fixtures/dxf/simple-centerline.dxf` | Existing normalization golden. Run the ordinary backend tests unchanged. | [Existing reference](../../backend/src/dxf/fixtures/simple-centerline.json) |
| Equivalent DWGs | No matching DWG supplied. Obtain approved source-equivalent local files or independently authored controls with known revision and export provenance. | [Provider acceptance](../architecture/decisions/DWG_ADAPTER_EVALUATION.md) |

## Local commands

Use the package lockfiles with Node 24 and npm. From the checkout root:

```powershell
npm --prefix shared ci
npm --prefix shared run build
npm --prefix backend ci
npm --prefix backend run build
npm --prefix frontend ci
New-Item -ItemType Directory cad-benchmark-results -Force

node backend/test/cad/run.mjs --expected backend/test/cad/fixtures/sample_rectangle_centerline_mm.json --detailed datasets/cad/sample_rectangle_centerline_mm.dxf > cad-benchmark-results/rectangle.json
node backend/test/cad/run.mjs --expected backend/test/cad/fixtures/sample_house_mm.json --detailed datasets/cad/sample_house_mm.dxf > cad-benchmark-results/house.json
node backend/test/cad/run.mjs --mode double_line --detailed datasets/cad/704.dxf > cad-benchmark-results/office-guess.json
node backend/test/cad/run.mjs --mode double_line --units in --detailed datasets/cad/704.dxf > cad-benchmark-results/office-inch.json
npm --prefix backend test
node --test backend/test/cad/benchmark.test.mjs
```

Use PowerShell 7 for UTF-8 redirection, or on Windows PowerShell pipe to `Set-Content -Encoding utf8`. The browser harness accepts UTF-8 with or without BOM. Add `--isolated` to cross-check inspection and normalization against the compiled, resource-limited worker without connecting to infrastructure. Run the same command from a built baseline and candidate checkout and compare the JSON with `node backend/test/cad/compare.mjs baseline.json candidate.json`. The comparator checks input/reference digests and normalization options. A failing normalization stage emits its error code in the report. The benchmark prints observations and scores, so a known baseline failure remains executable. Product acceptance checks belong in Agent 13’s gate. The report captures process RSS snapshots and heap deltas, which depend on prior stages and garbage collection. Use repeated fresh processes and median/p95 on representative hardware for release performance.

```powershell
node frontend/cad-benchmark/capture.mjs --model cad-benchmark-results/office-guess.json cad-benchmark-results/office-guess
```

The capture uses installed Playwright Chromium or accepts `--chrome '<path to Chrome>'`. It serves preview primitives and the canonical level over a temporary loopback server with external page requests blocked. It uses the actual source picker, editor and optional Babylon viewer, with in-memory state and no production API. The 3D capture deliberately visualizes failed baseline geometry off the normal navigation path. Keep images in the ignored output directory.

## Reference authoring and human review

The synthetic references were derived from original group coordinates and text, including opposite face centerlines, explicit apertures, footprint dimensions and inset room corners. They were authored before scoring against the implementation. The rectangle’s 150 mm wall thickness is the prototype default for its centerline representation. The house reference splits logical walls at expected junctions. Authority for an office acceptance reference must come from a CAD author or domain reviewer using an approved offline CAD reader:

1. Confirm the dimension evidence for inches and the intended model-space working region. Record known main-plan and excluded sheet, viewport and standalone detail handles.
2. Annotate verified wall centerline endpoints, thickness, junctions and door/window apertures with host IDs. Resolve partial, overlapping and off-sheet elements explicitly.
3. Mark structural footprints, repeated hatch/outline refs, beams and reviewable room polygons. Distinguish semantic room labels from other annotations, and verify representative dimensions and nested block details at working zoom.
4. Store a private JSON reference with the schema from `score.mjs` and the exact digest. Use millimetres and keep native source refs for source checks. Use a fully reviewed area or complete plan and clearly identify its bounds before scoring. The current scorer treats expected collections as exhaustive and counts extra actual entities as false positives. Agent 13 must introduce a consistent spatial mask before scoring a partial reference.

The benchmark leaves office precision and recall unscored until that review is complete. [Fixture schema](../../backend/test/cad/score.mjs)
