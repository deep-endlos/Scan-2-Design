# CAD V3 measured baseline

Baseline captured 2026-12-08 (Asia/Kolkata), before any Agent 14 source implementation. No source code, test or private data file was changed.

## Checkout and runtime identity

- Branch: `feat/cad-v3-foundation`
- Base / HEAD at audit start: `2701634a8a7c982ab29ac0a71092255e416d7d80`
- HEAD subject: `(chore): update draw order to render doors over beams in 2d konva editor`
- Starting working tree: only user-supplied untracked `cad-v3-docs/`; that directory was preserved.
- Existing Docker Compose project: `sd-cad-local`; frontend at `http://localhost:8080`.
- Existing frontend/API/worker, MongoDB, Redis, RustFS and storage-init containers were healthy. Worker limit: 2.25 GiB.
- Worker image: `sd-cad-local-worker`, image ID `sha256:c545a0c6ac84397d55b61c6265b32baceacb3a648232416352331aeeb9e12583`; image created `2026-12-08T06:49:11.376137477Z`. API image ID `sha256:09052021a7b2e1dfecac6261feba8624ab4b1fccd6d412c450144c320769b6a5`; frontend image ID `sha256:08ed8e45444ca57a923fe3f56d5cb9a4af68a3bf59f4b9cd76b2a10f4f940fef`.
- Worker runtime reports Node 24.22.3, Python 3.12.16, CAD engine 0.1.0, ezdxf 1.4.5 and Shapely 2.1.2. Current observed `CAD_V2_ENABLED=true`.
- Compose labels identify `C:\Users\marke\Workspace\S2D\scan-to-design` as the source build context but no image contains a source revision label. Image creation precedes the latest commit timestamp, so the containers do not verify commit `2701634a`. No rebuild occurred.
- Snapshot resource sample: MongoDB 0.94% CPU / 235 MiB, worker 0.10% / 80.5 MiB of 2.25 GiB. The earlier ~81% MongoDB CPU observation was not reproduced in this snapshot.

## Private fixture manifest

| File | Bytes | SHA-256 | Local custody |
|---|---:|---|---|
| `sample_rectangle_centerline_mm.dxf` | 15,859 | `4379b022a0dd9ce3a61e68d5d832f510b381a0c67ddbbd84e04192a3c47b4484` | `.gitignore` `/datasets/cad/`, not tracked |
| `sample_house_mm.dxf` | 24,773 | `593dcd633a85fab38684d77cb5be550410a42c213bbbd615637a433d2c5acf7b` | `.gitignore` `/datasets/cad/`, not tracked |
| `704.dxf` | 5,706,041 | `ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759` | `.gitignore` `/datasets/cad/`, not tracked |
| `Apartment-413201.dxf` | 419,536 | `26a237878b7376ac0d0d9c6693b69a3410f7589ccbc61945dcc3cc8f3a8f1414` | `.gitignore` `/datasets/cad/`, not tracked |

All four exist locally. `git check-ignore -v` confirms the directory-wide ignore. The private drawings were not added to the V3 docs, staged, or committed.

## Apartment job baseline

The exact Apartment hash exists as one valid source in the live database. Its project status is `source_review`, has zero floorplan versions, and has two completed CAD jobs. Job 1 completed in 1,155 ms and returned `review_required/AMBIGUOUS_UNITS`; job 2 completed in 1,591 ms and returned `review_required/INCOMPLETE_TOPOLOGY,AMBIGUOUS_ROLE`. Queue wait was 167 ms and 27 ms respectively. No job is queued/running/failed for this source in that snapshot. The source has not reached the normalized editor as a published floorplan.

An isolated current-source CLI run reproduced semantic review, not an execution stall. Inspection without overrides asks for units. With an explicit metre scale and paired walls, the full-bound extraction reports `INCOMPLETE_TOPOLOGY` and `AMBIGUOUS_OPENING`; a no-region call reports `AMBIGUOUS_REGION`. The source remains a single-level planar drawing. A full itemized inventory and interpretation are in `CAD_V3_AUDIT.md`.

## Existing architecture/truth limitations

- Current `shared/src/contracts/cad-engine.ts` version 1 contains request choices, bounded diagnostics, inspection, extraction, review and error unions. It has no per-stage timing/candidate counts or emitted-element lineage map.
- Current canonical `Opening` has no source `ref`; the CAD engine opening association sees refs but does not serialize them into the opening object. Current `Wall.source.ref` is not enough to establish the source opening-to-host relationship after persistence.
- Current structural `elevation` is required numeric. `suggestStructural` applies 2700 mm when ceiling height is absent. This conflicts with the CAD V3 unknown-elevation rule.
- Existing independent synthetic truth/scorer is `backend/test/cad/score.mjs` and the rectangle/house fixture JSON. It uses wall endpoint 15 mm, thickness 5 mm, aperture endpoint 25 mm, structure center/dimensions 25 mm and room IoU 0.95 for those controlled fixtures. Do not silently reuse these as universal release thresholds; V3 thresholds are frozen separately in `CAD_V3_CONTRACTS.md`.
- Existing house truth identifies the aperture geometrically under the continuous horizontal beam as `middle-west`; the fifth truth opening is `divider-south` and does not overlap that beam. No persisted source label establishes the user-facing phrase “Door No. 5.”

## Test commands executed and results

The host has no active Node.js version (`nvm` reports none), no Python launcher executable, and no workspace `node_modules`. Docker was therefore used as an isolated test runtime. The existing image was not rebuilt. The private fixture and repository were mounted read-only.

Exact command:

```powershell
docker run --rm --network none --user 1000:1000 `
  -v 'C:\Users\marke\Workspace\S2D\sd-v3-foundation:/workspace:ro' `
  -w /workspace `
  --entrypoint /bin/sh sd-cad-local-worker -lc `
  'PYTHONPATH=/workspace/cad-engine/src CAD_EXTRACTION_REAL=1 /opt/sd-cad/bin/python -m unittest discover -s /workspace/cad-engine/tests -p test_extract.py -v'
```

Result: **16 tests passed in 22.649 s**. This included 13 extraction mock/regression cases and three real-fixture cases (`test_office_dimensional_evidence_and_exclusions`, `test_office_returns_an_editable_candidate_only_on_explicit_request`, `test_real_rectangle_and_house`). The private 704 fixture was read-only. ezdxf printed a harmless warning that it could not create `/.cache/ezdxf` in the read-only test container; the tests passed.

The complete Python CAD engine suite was also run from the same read-only checkout, with `CAD_REQUIRE_DATASETS=1` and without `CAD_EXTRACTION_REAL=1`:

```powershell
docker run --rm --network none --user 1000:1000 `
  -v 'C:\Users\marke\Workspace\S2D\sd-v3-foundation:/workspace:ro' `
  -w /workspace `
  --entrypoint /bin/sh sd-cad-local-worker -lc `
  'PYTHONPATH=/workspace/cad-engine/src CAD_REQUIRE_DATASETS=1 /opt/sd-cad/bin/python -m unittest discover -s /workspace/cad-engine/tests -v'
```

Result: **46 tests passed, 4 skipped, in 10.817 s**. The skipped cases were the optional TypeScript wire-schema validation (requires building `shared` and setting `CAD_VALIDATE_WIRE=1`) and three optional real-fixture extraction cases (require `CAD_EXTRACTION_REAL=1`); those three real-fixture cases passed in the focused 16-test run above. All exact fixture presence/hash checks were enabled and passed.

Separate manual isolated checks:

- Apartment inspect: typed review `AMBIGUOUS_UNITS`.
- Apartment extract with full region, metre units and explicit layer decisions: typed review `INCOMPLETE_TOPOLOGY, AMBIGUOUS_OPENING`, one run of 2,544 ms including process startup.
- Apartment extract with no chosen region: typed review `AMBIGUOUS_REGION`.
- DXF independent inventory: 1,341 model-space entities, empty paper layout, Z range `[0.0, 0.0]`, 258 open two-vertex `MURO1` polylines; 127 exact mirrored right-side wall segments.
- In-process stage wrapper: cold `read_dxf` 1,562 ms, warm second read 797 ms; explicit full-bounds extract 236 ms after read; auto-region selection 70 ms/1,944 budget candidates; explicit-region wall inference 47 ms/2,614 candidates, opening gap bridging 12 ms/378, room polygonization plus source-room recovery 83 ms/1,816 candidates, no room polygons, structural extraction 1.27 ms/zero accepted elements under that role map. It is diagnostic single-process instrumentation, not a production benchmark; full rows/counts are in `CAD_V3_AUDIT.md`.

Not run: shared/backend npm unit suites, browser Playwright suite, actual Babylon browser capture, CAD V2 full Docker smoke or a rebuilt-image replay. They require an active local Node toolchain or a coordinated rebuild/browser run; none was silently represented as passing. The tests run validate current checkout Python extraction code against the existing image’s locked runtime libraries, not the stale image’s application source revision.

## Stage-level evidence status

| Stage | Evidence | Status |
|---|---|---|
| Upload/source verification | Mongo source hash/size and `validationOk=true` | Measured |
| Queue wait / worker job | Two persisted completed jobs, 167/27 ms queue wait | Measured |
| CLI inspect/extract | Manual typed results and current-source isolated wall time | Measured, single run |
| Ingestion/entity inventory | Independent ezdxf type/layer/elevation inventory | Measured |
| Unit inference | No `$INSUNITS`; metres plausible from dimensions/radii | Ambiguous, user confirmation required |
| Layer classification | Explicit manual role map succeeds to later diagnostics; runtime run reports ambiguous role | Incomplete |
| Candidate generation | 20 ambiguous openings, 146 incomplete topology diagnostics; candidate total not exposed | Partially observed |
| Wall and opening quality | No independently reviewed Apartment truth | Blocked |
| Room topology | Incomplete topology; no published rooms | Fails for selected full region |
| Version persistence | Zero Apartment floorplan versions | No model published |
| Konva source link and picking | Existing synthetic story source checked; actual Apartment browser not tested | Partial / unverified |
| Babylon geometry and pick | Pure scene unit test source checked; actual source-to-3D browser path not tested | Partial / unverified |
| Runtime source revision | No revision labels; image predates HEAD | Unverified |

## Working-tree record

At report authoring, only the four Agent 14 reports under `docs/reports/cad-v3/` are intended additions. User-provided `cad-v3-docs/` remains untouched. Final staged/commit state is recorded in the completion report and Git status.
