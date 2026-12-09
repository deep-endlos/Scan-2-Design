# CAD V3 topology and integration qualification

**Release recommendation: hold V3 automatic publication and production DWG.** The integration branch assembles a verified source into editable single-floor previews in an isolated qualification path. The upload-to-editor product gate remains open. The shared wire and persistence contracts need the frozen trace and structural vertical-evidence sidecars before this path can publish a V3 result.

## Source to canonical geometry

- The starting integration HEAD was `9c55438df7bea5f2238399bc58a8964a33a6f9b3`. It includes the specified wall and openings commits. Both published qualification runners used unresolved regions for most rows. Agent 16's producer returns review when the frame has no selected region, even if wall spans are supported. Its remaining selected Apartment probe also had incomplete wall evidence. The earlier blanket review result does not establish that every wall reconstruction failed.
- `integration_v3.py` calls the frozen verified normalizer, independent opening and structural detectors, wall producer and opening associator. A request uses one shared extraction budget. The existing normalization search retains its own cap and reports charges to that budget as each stage ends. Region selection uses admitted wall strokes and independently detected aperture alternatives with nearby evidence at both ends. Comparable views and explicitly overlapping plan and section placements remain under review. A stair is neither a connector between floors nor a source of room boundaries. Unit decisions are those of the upstream normalizer.
- `topology_v3.py` inserts a gap edge only where independent opening evidence has a unique gap attachment. It rejects conflicting edges and overlapping apertures, keeps exact junction coordinates, and removes degree-two seams only when spans agree in width and direction. Canonical opening stations follow the resulting hosts. Internal handoffs retain source hashes, authored handles, INSERT paths and supporting candidate identities.
- `rooms.py` uses the existing wall-graph polygonizer with a V3 option that rejects room interiors which fold inside wall strips and retains independently valid faces. The V2 call sites keep their existing behavior. Unlabeled rooms stay untyped. The canonical preview uses absolute WCS millimetres for compatibility with V1 registration. A closed room can coexist with localized incomplete topology, and the server's existing geometry validation decides whether that draft can proceed to 3D.
- `backend/src/worker/source/cad.ts` adds a bounded-result content error, rejects success with no editable walls, checks cancellation before result translation, and reports launcher spawn and inspect/extract durations including subprocess failures. `processor.ts` times claims, persistence and total worker execution. Queue waiting still needs the BullMQ enqueue timestamp at the owned queue boundary. The existing attempt and publication fences still govern stale work. Launcher timing measures the Node child spawn event. Python startup and queue wait were not independently measured here.

The local preview uses existing opening-height and sill placeholders. It keeps detected structure and unknown vertical evidence in the qualification result alongside the canonical preview because the V1 structural object requires a numeric vertical range. The current worker's strict response schema also has no trace field, and the repository does not have a published trace lineage location. Inner-pipeline results therefore do not feed the production CAD worker or replace V2. This is a cross-owner interface dependency. The frozen contract provides the path forward for an additive trace, immutable provenance and explicit elevation evidence. The 3D validation steps described below use the available preview geometry and a 2700 mm test ceiling.

## Benchmark

This run checked the byte identity of all four original fixtures and all 12 local development export rows. The export manifest SHA-256 was `a6bfcdee765d8c1e24d8fa6fa38f81b17d948ea71429ee5a73b4a00d082d2821`. Only the rectangle and house have the committed manual geometric references used here. Expanded figures and Office/Apartment counts describe the qualification output. The two controls are development diagnostics; no held-out source or truth was used.

Times are single-run milliseconds measured inside the Linux worker image. Engine total includes verified reading and extraction. It excludes browser, upload, queue, persistence and process startup. Product end-to-end timings and automatic browser arrival are unmeasured for every row because the V3 publication boundary is pending. The isolated browser check below loaded the house preview directly.

| Fixture | Automatic unit / region | Host walls | Hosted D/W | Unresolved D/W | Columns / beams | Rooms | Main issue and 3D review | Extract / engine total ms |
|---|---|---:|---:|---:|---:|---:|---|---:|
| Rectangle | mm / yes | 4 | 0/0 | 0/0 | 0/0 | 1 | Nominal centerline width. Plan review passed. | 114 / 139 |
| House | mm / yes | 15 | 5/7 | 0/0 | 2/1 | 5 | Plan review passed. Vertical beam clearance unknown. | 64 / 92 |
| Office 704 | in / yes, provisional | 10 | 0/1 | 1/1 | 0/0 | 1 | Missing and cropped wall evidence. Open loop blocked 3D. | 94 / 2642 |
| Apartment | Review / unresolved | 0 | 0/0 | — | 0/0 | 0 | Scale needs independent corroboration. No metric preview. | 259 / 778 |
| Compact house | mm / yes | 30 | 5/0 | 2/0 | 12/0 | 1 | Missing faces and unresolved gaps. Open loop blocked 3D. | 126 / 257 |
| Furnished house | mm / review | 0 | 0/0 | 6/8 | 0/0 | 0 | Competing regions. | 122 / 326 |
| Studio apartment | mm / yes | 12 | 2/2 | 0/0 | 0/0 | 0 | Two unexplained wall gaps and no valid enclosed preview. | 33 / 111 |
| Two-bedroom apartment | mm / yes | 42 | 6/8 | 1/0 | 0/0 | 5 | Missing faces and gaps. Plan review passed with dangling-wall warnings. | 193 / 442 |
| Three-bedroom apartment | mm / yes | 19 | 6/7 | 0/0 | 0/0 | 6 | Seven incomplete opening assemblies. Plan review passed. | 82 / 145 |
| Multi-unit apartment | mm / yes | 97 | 9/16 | 0/2 | 0/0 | 0 | 612 competing face pairs and 717 missing faces. Graph validation blocked preview. | 1942 / 2308 |
| Four-bedroom villa | mm / yes | 69 | 11/12 | 0/0 | 0/0 | 8 | Missing faces and gaps. Plan review passed with dangling-wall and room-size warnings. | 532 / 1139 |
| Small office | mm / yes | 23 | 7/7 | 0/0 | 0/0 | 5 | Incomplete opening assemblies. Open loop blocked 3D. | 98 / 176 |
| Larger office | mm / review | 0 | 0/0 | 7/25 | 0/0 | 0 | Competing regions and face pairs. | 1037 / 1492 |
| Courtyard house | mm / review | 0 | 0/0 | 1/0 | 0/0 | 0 | Plan/section model-space overlap. Diagnostic only. | 128 / 354 |
| Native-inch ranch | in / unresolved | 0 | 0/0 | — | 0/0 | 0 | No provenance-addressable placements. Intake control. | 1 / 45 |
| Reinforced-concrete beam layout | mm / unresolved | 0 | 0/0 | — | 0/17 | 0 | Structural evidence only. All 17 vertical extents unknown. | 56 / 191 |
| Apartment, explicit metres | user / review | 0 | 0/0 | 16/1 | 0/0 | 0 | Ambiguous region. Diagnostic override. | 355 / 835 |
| Apartment, explicit metres and region | user / user | 70 | 0/0 | 16/1 | 0/0 | 0 | No eligible door or window attachment and no closed preview. Diagnostic override. | 520 / 1053 |

Counts show local canonical graph hosts even when the graph later fails validation. Unresolved D/W counts exclude generic gap-only evidence and raw primitives that never formed opening hypotheses. In Office 704 the automatic crop retained only part of full-model evidence. Its inch scale follows independent dimensions at 25.4 mm per drawing unit. The crop itself lacks reviewed region and wall truth. The Apartment's previous observed stopped screen corresponded to completed review decisions. The current default also reaches unit review, and the override trials give no automatic success.

### Controls and source fidelity

- Rectangle and house exactly matched 4 and 15 manual wall endpoint and thickness records respectively. Room polygons had exact equality for 1 and 5 rooms. All five house labels matched. All 12 house openings matched aperture endpoints and the intended wall endpoints. The control benchmark does not score the expanded drawings or establish full structural footprint accuracy.
- House ARC `5E` and LINE `5D` remain in the same opening's support set. The attached opening still overlaps the continuous beam in XY. The isolated browser fixture rendered the actual V3 house preview with all 12 selectable opening records. The overlapping door appeared as **Door 4**, at midpoint `(1450, 4000)`. The picker numbers doors and windows by their combined display order; this preview has no item labelled **Door 5**. The fifth door in the manual truth is the separate divider aperture. The user's historical Door No. 5 identity needs a saved-version screenshot or source anchor. The six existing editor stories also passed, including canvas-based independent selection of two synthetic doors and their continuous beam.
- TypeScript parsed all eight preview documents. Five passed review after setting the test ceiling and produced pure scene descriptors: rectangle 30, house 170, villa 443, two-bedroom apartment 272 and three-bedroom apartment 193. These runs establish successful scene construction for the available plan geometry. Beam clearance and Babylon rendering of a V3 published version remain open.
- The native-inch ranch reader reports 236 unsupported entities and emits zero records. The raw audit counted zero group-code 5 authored handles in the entities section. Ezdxf-assigned handles cannot serve as authored references. A compatible remediation is a verified derivative with stable assigned handles and an immutable mapping to original SHA-256, source section, tag offset and INSERT stack. The reader and artifact owners need to approve and qualify that derivative and its lineage before supplying it to the frozen extractors. Original bytes remain the source viewer input.

## Verification and reproduction

The Linux worker image was `sd-cad-local-worker` at `sha256:c545a0c6ac84397d55b61c6265b32baceacb3a648232416352331aeeb9e12583`, with Python 3.12.16 and Node 24.22.3. Commands used disposable no-network containers, read-only worktree mounts and temporary storage. The preview directory below is Git-ignored. Existing application services, volumes and storage received no writes.

```powershell
$node = 'C:/Users/marke/AppData/Local/Author Software/nvm/installs/v24.22.3/node.exe'
& $node shared/node_modules/typescript/bin/tsc -p shared/tsconfig.build.json
& $node backend/node_modules/typescript/bin/tsc -p backend/tsconfig.build.json
$previews = New-Item -ItemType Directory -Force datasets/cad/.agent18-previews
$mount = "type=bind,source=$($PWD.Path),target=/workspace,readonly"
docker run --pull never --rm --network none --read-only --cap-drop ALL `
  --tmpfs /tmp:rw,nosuid,nodev,size=256m --mount $mount `
  --mount "type=bind,source=$($previews.FullName),target=/results" `
  --workdir /workspace --entrypoint /bin/sh sd-cad-local-worker -c `
  'export XDG_CACHE_HOME=/tmp PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=/workspace/cad-engine/src; /opt/sd-cad/bin/python cad-engine/tests/qualify_v3.py --previews /results' |
  Set-Content -Encoding utf8 datasets/cad/.agent18-benchmark.jsonl
& $node cad-engine/tests/fixtures/extraction/verify-v3-preview.mjs $previews.FullName
```

The full Linux Python suite ran **138 tests with zero skips**, with `CAD_REQUIRE_DATASETS=1 CAD_EXTRACTION_REAL=1 CAD_VALIDATE_WIRE=1`. The container copied `cad-engine`, `backend/test/cad/raw-dxf.mjs`, `backend/test/cad/fixtures`, the four original DXFs and the freshly built `shared/dist` into a temporary tree, linked the Linux image's `/app/shared/node_modules` there and ran `/opt/sd-cad/bin/python -m unittest discover -s cad-engine/tests -q`. This includes the POSIX SIGTERM cancellation test, V1 wire validation and the six V3 topology tests. A separate Linux run copied current `backend/dist`, `backend/package.json`, the synthetic rectangle and `backend/test/cad/worker-faults.mjs` to its temporary tree, linked `/app/backend/node_modules`, and ran `node --test backend/test/cad/worker-faults.mjs` with an executable tmpfs. That test passed malformed/empty output rejection, cancellation, wall timeout, subsequent successful retry, timing callbacks and scratch cleanup.

Shared and backend TypeScript builds passed. Windows Vitest ran 63 shared and 28 backend tests, including the existing stale-publication and storage timeout checks. Use `node node_modules/vitest/vitest.mjs run` inside `shared`, and append `--configLoader runner --cache=false` inside `backend` when using the existing read-only junctions. The private runtime stack and connected persistence were not used for this verification, so timed persistence, fault handling and stale publication in live V3 remain open.

For the isolated editor browser check, serve the existing `frontend/src/editor2d/stories/vite.config.mts` on loopback port 4183. When dependencies are read-only, use a local wrapper that sets Vite's `cacheDir` under the ignored dataset directory and `--configLoader runner`. Point `SD_EDITOR_STORIES_URL` and `SD_EDITOR_BROWSER_EXECUTABLE` at the local harness and Chrome, then run

```powershell
& $node frontend/e2e/cad-v3-preview.mjs "$($previews.FullName)/house.json" "$($previews.FullName)/house-editor.png"
```

The checked-in harness passes the derived house document directly to Konva, records selector identities and captures a local screenshot with the audited door selected. The MLightCAD harness built successfully and all eight `frontend/src/cad-source/test/viewer.spec.ts` tests passed in isolated Chrome. This includes the exact original rectangle, house and Office 704 plus annotation, font, nested geometry, digest and viewport regressions. The test used `CAD_TEST_ORIGIN=http://127.0.0.1:4199` against the local Vite preview and left captures under the ignored `cad-benchmark-results/source-viewer/` directory.

The live application upload, V3 stage-to-queue trace, independent dataset scoring, qualified DWG ingress and end-to-end browser acceptance remain open. The branch is `integration/cad-v3`. The pre-existing untracked handover directory and ignored fixtures are outside the deliverable.
