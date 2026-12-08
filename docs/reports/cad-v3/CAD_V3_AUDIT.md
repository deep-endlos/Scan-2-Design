# CAD V3 architecture and extraction audit

Audit date: 2026-12-08 (Asia/Kolkata)

Checkout: `feat/cad-v3-foundation`, base `2701634a8a7c982ab29ac0a71092255e416d7d80`

Scope: Agent 14 only. No engine rewrite, deployment update, downstream agent launch, merge or private fixture commit.

## Findings and evidence classes

### Apartment-413201 extraction

**Measured live runtime facts.** The existing `sd-cad-local` stack was healthy when inspected. Its worker had a 2.25 GiB cgroup limit. MongoDB was using 235 MiB and 0.94% CPU in the sampled `docker stats` output; this does not reproduce the earlier 81% observation. The application had `CAD_V2_ENABLED=true`. No containers were restarted, rebuilt or changed.

The source record for `Apartment-413201.dxf` in the existing MongoDB database matches the private fixture byte-for-byte: 419,536 bytes, SHA-256 `26a237878b7376ac0d0d9c6693b69a3410f7589ccbc61945dcc3cc8f3a8f1414`. Its project is in `source_review`; it has zero floorplan versions. Two associated jobs are both `done`, progress 100, one attempt each:

| Job order | Queue wait | Worker elapsed | Result |
|---|---:|---:|---|
| inspection | 167 ms | 1,155 ms | `review_required: AMBIGUOUS_UNITS` |
| extraction | 27 ms | 1,591 ms | `review_required: INCOMPLETE_TOPOLOGY, AMBIGUOUS_ROLE` |

The job repository persists `review_required` as a successful `done` result. The worker failure path separately persists errors as `failed`; it has a 30 s wall deadline, 20/21 s CPU limit, 1.5 GiB subprocess address-space limit and explicit `JOB_TIMEOUT` mapping. Queue reconciliation marks a worker that exits before publishing as retryable `JOB_FAILED`. These paths do not support a backend job remaining indefinitely `running` in the observed case.

**Root cause of the observed editor not being reached:** the current stored work stopped at required architectural review. The first decision is unspecified units. The next extraction still has unresolved role assignment and incomplete wall topology. No floorplan is published until extraction returns a complete document or the user chooses the explicit editable-draft route. The UI intentionally keeps the “Extract selected floor” action available for the next review iteration. Calling this an indefinite processing stall is inconsistent with the persisted job states and timings.

This explains the current database state; it does not prove the historical screenshot or an earlier container revision behaved identically. The current UI was not exercised in a browser during this audit.

### Isolated current-source reproduction

The exact ignored Apartment fixture was mounted read-only into an isolated, no-network container using the existing worker image’s Python dependencies and the checkout’s `cad-engine/src` mounted read-only. No MongoDB, Redis or RustFS service was contacted.

1. `inspect` returned `review_required: AMBIGUOUS_UNITS` in a completed CLI call. `$INSUNITS` is absent.
2. With an explicit `m` unit, paired-wall mode, complete source bounds, `MURO1=wall`, `PUERTAS=door`, `WINDOW=window`, and decorative layers ignored, extraction returned in 2,544 ms including Docker process start. Its typed reasons were `INCOMPLETE_TOPOLOGY` and `AMBIGUOUS_OPENING`; diagnostics counted 146 incomplete-topology findings and 20 ambiguous openings. It did not hang, time out, crash or publish a floorplan.
3. A separate run with the same explicit inputs but no explicit region returned `AMBIGUOUS_REGION` in 2.5 s including process start.

The 2,544 ms measurement is one cold isolated run and includes container startup. It is not a warmed worker stage time or a p95 claim. No before/after engine result exists because Agent 14 made no extraction changes.

To separate the Python stages, a read-only wrapper timed the current checkout functions and accumulated `Budget.spend()` candidate charges. This is one diagnostic process, not a production benchmark. The first read (cold imports/cache) took 1,562 ms; the next read in the same process took 797 ms. Explicit full-region extraction took 236 ms after read. The auto-region attempt returned `AMBIGUOUS_REGION` after 93 ms extraction and charged 1,944 spatial candidates in region selection. For the explicit full bounds/role map, measured stages and return counts were:

| Stage | Elapsed ms | Output / candidates |
|---|---:|---|
| classification | 31.57 | 296 features; 0 labels |
| boundary feature selection | 0.09 | 256 features |
| opening hint generation | 5.53 | 44 hints; 66 budget candidates |
| wall run inference | 47.27 | 66 runs; 2,614 budget candidates |
| first run merge | 5.50 | 66 runs; 66 budget candidates |
| opening gap bridging | 11.59 | 76 runs / 44 hints; 378 budget candidates |
| drawn threshold bridging | 9.60 | 76 runs / 44 hints; 0 budget candidates |
| second merge | 5.98 | 56 runs; 116 budget candidates |
| junction splitting | 13.34 | 56 runs; 290 budget candidates |
| opening-to-wall attachment | 4.69 | 10 attached outputs; 64 budget candidates |
| room polygonization | 5.08 | 0 rooms / 0 polygons / incomplete; 0 budget candidates |
| source-room recovery | 78.24 | 0 rooms / 0 polygons; 1,816 budget candidates |
| structural extraction | 1.27 | 0 candidates under the explicit role map |

The explicit map assigns wall/door/window roles and ignores HZ, CC1 and the other non-core layers, so the zero structural result means “none assigned/admitted under this map,” not “the source contains no structural content.” Classification, region selection and bounded wall/opening work are fast at 1,341 authored entities; the observed correctness blocker is topology/review, not measured runaway candidate growth. Python stage rows are not currently emitted by the CLI, so this diagnostic wrapper is not retained as a committed measurement harness.

### Independent Apartment DXF inspection

The file is ASCII DXF revision AC1014, 419,536 bytes, and is ignored by Git at `/datasets/cad/`. The SHA-256 is recorded above. An independent `ezdxf 1.4.5` model-space scan reproduced:

| Entity type | Model-space count |
|---|---:|
| LINE | 647 |
| LWPOLYLINE | 270 |
| ARC | 265 |
| CIRCLE | 144 |
| INSERT | 11 |
| ATTDEF | 4 |
| **Total** | **1,341** |

The only populated layout is Model (1,341 entities); `Layout1` is empty. Every inspected planar entity elevation is Z=0. `$INSUNITS` is unset. `MURO1` contains 258 open two-vertex LWPOLYLINEs. `PUERTAS` contains 24 LINE and 16 ARC entities; its 16 arc radii are 0.665, 0.760 or 0.855 drawing units. Model bounds are 27.84 by 14.04 drawing units. The entity counts and layer counts match the supplied historical observations.

The 258 wall segments divide around the model-bounds centerline at X=2944.079749807425: 129 lie left, 127 lie right and two cross/straddle the center. Reflecting left-side segments about that centerline produces 127 exact endpoint matches on the right. This is strong geometric evidence for two mirrored apartment wings on the same single plan, with a small central connector/stair region. It is not evidence of multiple floors. Metres are plausible from the 28 m overall span and sub-unit door swing radii, but remain an inference; the source has no explicit unit marker or independently read dimension that settles scale. User confirmation remains required.

Layer inventory from the independent scan:

| Layer | Count | Layer | Count |
|---|---:|---|---:|
| LVTRY | 763 | MURO1 | 258 |
| FURNITURE | 137 | HZ | 58 |
| PUERTAS | 40 | STAIR | 34 |
| LT1 | 33 | XX | 8 |
| PUB_DIM | 6 | CC1 | 2 |
| WINDOW | 2 | | |

### Candidate and topology behavior

The recorded raw inventory is 1,341 authored model entities. The current engine expands block content and the extraction run reported 1,586 decorative/ignored records, 20 ambiguous opening candidates and 146 incomplete-topology findings for the manually selected full region. The values are diagnostic counts, not precision/recall. The final response is bounded and typed as review-required. The inspection payload exposes layers, bounds, units and wall-mode hints, but not per-stage candidate totals or per-stage elapsed time.

The ingestion boundary enforces source tag, record, vertex, annotation and block-expansion budgets. The extractor uses Shapely STRtree queries and a shared 2,000,000-candidate budget. It therefore has bounded candidate work rather than an unrestricted all-pairs loop at the inspected boundaries. Room polygonization still depends on the wall graph being sufficiently closed; this Apartment run demonstrates the present topology limitation.

The current API and worker image has no revision label. Its worker image was created at 2026-12-08 06:49:11Z, before the checked-out head commit timestamp 2026-12-08 09:30:54Z; the image therefore cannot verify the head’s door-order correction. The Compose labels identify the main checkout as build context, not a source commit. No rebuild was performed.

### Door beneath beam: source-to-render trace

The supplied CAD V2 report described a door under a beam, but the current committed house truth does not assign a textual “Door No. 5” label. By the truth fixture’s ordering, its fifth door is `divider-south`, a vertical aperture at X=5000, Y=1000–1900 mm. The continuous beam is on the horizontal shared wall near Y=4000 mm. Those two are not the overlapping pair. The aperture geometrically under that beam is the second truth opening, `middle-west`, on the shared wall at Y=4000 mm. The “No. 5” label therefore cannot be mapped to a stable source entity from the committed fixture alone.

For the geometrically overlapping shared-wall door, the confirmed path is:

1. The DXF fixture has five door swing arcs; the second swing group is source ARC handle `5E` with its leaf LINE `5D` and lies at the shared wall `y=4000`, from `x=1000` to `x=1900` mm. The committed truth’s second door is `middle-west`. The current-source isolated CLI extraction returned `status=ok`, 15 walls, 12 openings, five rooms and three structural candidates. It emitted door `open_96a7c10466ea0e62af76a06b`, attached to `wall_d8fdc7204bba962adfed0924`, whose centerline runs from `(0,4000)` to `(5000,4000)`, with offset 1000 mm and width 900 mm. The source swing/leaf geometry and emitted opening align spatially; the current CLI output does not encode that entity-to-opening identity.
2. `attach_apertures` has the hint refs while matching/bridging apertures, but its returned canonical opening omits them. `Opening` in `shared/src/contracts/floorplan.ts` also has no source reference field. The immutable version therefore cannot identify which DXF arc/leaf produced a particular opening. This is the first broken provenance link in the requested end-to-end trace.
3. A read-only query of the live database found the exact same source hash persisted in two sample-house projects. One immutable version (v6, `ready_for_design`) retains the overlapping opening as `open_f75298db79fefcc50c2f308d`, hosted on `wall_3a7487653f525cf0d9bc12c7`, along `(0,4000)` to `(5000,4000)`, offset 1000 mm, width 900 mm. The same saved version retains the beam plan footprint centered at `(2500,4000)`, 4700×300 mm. The fifth truth opening is separately persisted at X=5000, Y=1000–1900 mm and does not overlap the beam.
4. `PlanDrawing` reads openings by `wallId`, cuts the wall stroke to leave the opening and draws opening marks after structural footprints. The latest commit moved those marks above the beam and added an independent opening group/hit target. Its Playwright story verifies two synthetic openings are independently selectable while a continuous synthetic beam remains selectable between them. The actual persisted source project was not rendered in a browser.
5. The pure Babylon scene builder cuts wall surfaces using the opening’s sill/height interval, emits opening/reveal meshes, and separately creates a structural beam box. The new unit test verifies one synthetic door cut under a continuous beam whose bottom elevation is 2400 mm while the door top is 2100 mm. In the current canonical output, the opening height is defaulted to 2100 mm and the beam interval to 2400–2700 mm, so the generated mesh intervals do not intersect. Neither vertical interval is measured source evidence. No browser or actual-DXF Babylon acceptance test was run, so visible 3D selection and source-to-mesh identity are not yet verified.

**Door correction verdict:** the Apartment extraction stall is unrelated. The actual house extraction preserves the geometry-based beam-overlap door in the canonical model, and the head correction makes that already-present aperture visible and independently selectable in 2D. It does not prove the user’s “Door No. 5” label maps to this opening; the committed truth calls the fifth door `divider-south`, while the overlap is `middle-west` (second in truth order). Nor does the correction establish persisted source lineage or browser-verified Babylon selection. The unit test’s door and beam elevations are synthetic. The extracted beam candidate has plan footprint center `(2500,4000)` and dimensions 4700×300 mm; `suggestStructural` gives it 2400–2700 mm elevations by default without source Z evidence. This conflicts with the CAD V3 requirement to report unknown elevations rather than invent them and blocks vertical-clearance claims.

## Existing stack and fixture custody

| Fixture | Bytes | SHA-256 | Git status |
|---|---:|---|---|
| `sample_rectangle_centerline_mm.dxf` | 15,859 | `4379b022a0dd9ce3a61e68d5d832f510b381a0c67ddbbd84e04192a3c47b4484` | ignored, untracked |
| `sample_house_mm.dxf` | 24,773 | `593dcd633a85fab38684d77cb5be550410a42c213bbbd615637a433d2c5acf7b` | ignored, untracked |
| `704.dxf` | 5,706,041 | `ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759` | ignored, untracked |
| `Apartment-413201.dxf` | 419,536 | `26a237878b7376ac0d0d9c6693b69a3410f7589ccbc61945dcc3cc8f3a8f1414` | ignored, untracked |

`.gitignore` excludes `/datasets/cad/`; none of these files is tracked. The original architectural files were never staged or committed.

Observed services: frontend, API, worker, MongoDB 8.0.32, Redis 8.4.6, RustFS 1.0.7 and successful storage-init. They were healthy. A direct Compose invocation from this worktree could not resolve Compose secrets because it has no `.env`; Docker daemon access required the approved read-only escalation. Existing infrastructure was reused; no duplicate database, Redis or RustFS was created.

## Known limitations and blockers

- No API/UI/browser replay was made against the live project. The database evidence shows completed review decisions; browser-only presentation defects remain untested.
- The live images do not attest a source commit and predate this head. Rebuilding is a separate, coordinated action; this report does not authorize a rebuild.
- Unit scale remains an inference until the drawing author/user confirms it.
- No independently reviewed Apartment ground truth exists. Geometry accuracy is blocked even though single-floor, mirrored-wing interpretation is strongly supported.
- Opening source lineage is lost before persistence. The project cannot currently prove source handle → opening ID → host wall → saved version → Konva group → Babylon opening mesh.
- There is no source-derived vertical elevation in the Apartment plan. The present default beam elevation cannot establish the actual clearance above a door.
- The 2D correction has a synthetic selection test. A real source/browser 2D and actual Babylon geometry assertion/capture remains outstanding.
- Agent 14 did not change extraction algorithms or claim CAD V3 acceptance.
