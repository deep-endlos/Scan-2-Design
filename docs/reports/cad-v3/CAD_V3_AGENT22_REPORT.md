# CAD V3 integration and acceptance

## Release decision

**Hold the full CAD release and production DWG.** The integrated DXF flow is suitable for limited, local Design Studio development with the exact rectangle control and individually reviewed, server-validated DXF versions. Keep V3 opt-in. The coordinator owns activation and any merge decision.

Twelve of 16 automatic browser uploads opened an editable V3 draft. Four reached explicit review, including Apartment-413201. All 18 matrix trials reached a terminal job, including the two explicit Apartment probes. Only rectangle and house have committed manual geometry. Each initial V3 draft required an explicit ceiling confirmation. The live rectangle passed after confirmation and reached Babylon and the existing Design Studio. Real-world geometry accuracy, house vertical clearance, representative DWG fidelity and broad production readiness remain open.

## Integration and interfaces

- The requested `integration/cad-v3` started at `f87c51879f303639f04e985a633a17e84fe7163e`. Agent 19 publication `73961dd813598da03343a4e8281a2f384fd175ba` is its ancestor. Agent 20 `6e90373fdd52eda75de771c1955423b3ec35d5be` descends through correction `a8071cc78ea9ce06ee02cdbda40226ef3f654557`. Agent 21 `577fa5db522cab928b4fc99d1b9d3cc3ea2483a1` is the other parent of integration merge `14e5700cb55b076d4165d8d808e43119dbbcfa50`. The frontend, API and worker app source was built from that merge. Subsequent commits record acceptance tests, remove the unused intermediate preview, and deliver this report.
- The three conflict resolutions retain Agent 20's metric wall-only drafts and partition-at-aperture warnings, Agent 21's wall-thickness lineage through seam coalescing and publication, and Agent 20's native Konva editor with Agent 21's automatic publication-to-editor instrumentation. The producer release advanced to `0.1.0-v3.2` in Python and TypeScript because the effective producer changed. The existing configuration profile, trace schema, request budget, response byte limits, cancellation and source/attempt/dispatch/version fences remain in use.
- `CAD_V3_ENABLED` opts both API and worker in. The queued attempt pins the engine and verified artifact. `POST /projects/:id/sources/:sourceId/cad-extract` accepts an explicit V3 retry or V2 fallback. V3 app results carry either review evidence or a current immutable draft. The additive `cadV3` floorplan sidecar carries registration, draft and origin trace reference. The scoped `cad-draft/versions` route saves edits against the base version. The corresponding `cad-draft/versions/:floorplanVersionId/trace` route reads immutable extraction evidence. Validation uses the exact saved version, including known or explicitly confirmed opening and structural elevations. The native Babylon scene reads supported V3 structural outlines and holes.
- MLightCAD continues to verify and render the original DXF bytes. The source-to-Konva camera registration is independent of extraction success. V2 and Phase 3A continue to use the existing configuration selection. V3 uses the frozen schema versions, production flag defaults, dependency locks and DWG allowlist.

## Live fixture matrix

Four baseline SHA-256 values matched [the measured baseline](CAD_V3_BASELINE.md). All 12 export source hashes and byte lengths matched the approved development CSV. The CSV SHA-256 was `a6bfcdee765d8c1e24d8fa6fa38f81b17d948ea71429ee5a73b4a00d082d2821`. Source bytes were opened read-only in the producer and uploaded unchanged from the browser. The ranch and beam drawings are intake controls, and courtyard is an overlapping-view diagnostic. The denominator includes all 16 originals and excludes overrides.

**Editor** means a queue-produced V3 draft became current and opened in editable Konva without any input after upload. **Review** means actionable V3 review in the browser with no published version. Every matrix case also reached the ready MLightCAD state. Wall, room and opening counts describe observed geometry. The geometry probe is an offline topology diagnostic with the existing synthetic ceiling/aperture test values and does not establish 3D readiness or accuracy. “Open” records the server geometry rule's open-loop count from that probe. Worker data and browser captures came from the isolated Compose run. Engine time includes file read and extraction from a separate Linux measurement. Browser time is upload click to the visible editor in a single observation.

| Automatic fixture | Units / live result | Walls / rooms | Doors / windows | Geometry probe | Engine ms | Browser ms |
| --- | --- | ---: | ---: | --- | ---: | ---: |
| Rectangle | mm / Editor | 4 / 1 | 0 / 0 | Pass, exact | 152 | 1,785 |
| House | mm / Editor | 15 / 5 | 5 / 7 | Pass, exact planar truth | 105 | 2,598 |
| Office 704 | in / Editor | 18 / 1 | 0 / 1 | Open 2 | 2,845 | 6,365 |
| Apartment-413201 | m / Review, ambiguous region | 0 / 0 | 0 / 0 | — | 973 | — |
| Compact house | mm / Editor | 24 / 4 | 5 / 6 | Open 1 | 241 | 2,907 |
| Furnished house | mm / Editor | 60 / 5 | 5 / 8 | Open 1 | 473 | 2,960 |
| Studio apartment | mm / Editor | 12 / 0 | 2 / 2 | Open 2 | 94 | 2,600 |
| Two-bedroom apartment | mm / Editor | 42 / 5 | 6 / 8 | Pass with unresolved evidence | 536 | 2,827 |
| Three-bedroom apartment | mm / Editor | 19 / 6 | 6 / 7 | Pass with unresolved evidence | 177 | 2,478 |
| Multi-unit apartment | mm / Editor | 50 / 7 | 9 / 16 | Pass with unresolved evidence | 844 | 2,847 |
| Four-bedroom villa | mm / Editor | 69 / 8 | 11 / 13 | Pass with unresolved evidence | 926 | 3,622 |
| Small office | mm / Editor | 23 / 5 | 7 / 7 | Open 2 | 211 | 2,598 |
| Larger office | mm / Editor | 33 / 4 | 6 / 16 | Pass with unresolved evidence | 710 | 3,313 |
| Courtyard house | mm / Review, ambiguous region | 0 / 0 | 0 / 0 | — | 467 | — |
| Native-inch ranch | in / Review, no provenance-addressable wall role | 0 / 0 | 0 / 0 | — | 52 | — |
| Reinforced concrete beam layout | mm / Review, structure-only control | 0 / 0 | 0 / 0 | — | 143 | — |

| Explicit Apartment probe | Live result | Walls / rooms | Doors / windows | Geometry probe | Engine ms | Browser ms |
| --- | --- | ---: | ---: | --- | ---: | ---: |
| Metres only | Review, ambiguous region | 0 / 0 | 0 / 0 | — | 840 | — |
| Metres and full-floor WCS region | Editor | 116 / 0 | 12 / 0 | Open 2 | 841 | 5,698 |

The two probes upload the original bytes in the browser, wait for automatic review, and submit the diagnostic override to the same scoped extraction route. The full-floor rectangle ran from approximately `(2930.158, 1891.232)` to `(2958.002, 1905.277)`. The reopened draft has zero rooms, four unresolved door hypotheses, one unresolved window hypothesis and 25 unexplained gaps in the producer run. Neither result is an automatic or 3D-ready success. Unitless-rectangle fallback was a separate V2 browser test. It required an explicit millimetre choice and a V2 action, and returned a V2 version with no V3 trace.

## Geometry and browser evidence

- Rectangle and house exact comparison used committed manual DXF truth. The offline check required identical endpoint pairs and thicknesses for all 4 and 15 walls, identical aperture intervals and host wall endpoints for all 12 house openings, and equal interior polygons for all 1 and 5 rooms. Scoring the exact versions saved from browser uploads independently reproduced zero wall endpoint and thickness error, seven exact house junctions, all 12 matching house openings and hosts, and room IoU 1.00 with all five house labels. The three house structural outlines match their reference centers and dimensions, including the 4700 × 300 mm beam. The rectangle's centerline width is the documented nominal fixture width. These two controls are the accuracy denominator.
- House LINE `5D` and ARC `5E` identify the middle-west opening at `(1450, 4000)`. The continuous beam is separately selectable at `(2500, 4000)`. The real browser clicked both positions in Konva, verified separate stable IDs, then edited a room type and reloaded. Comparison after reload showed identical aperture and beam IDs, geometry and unknown elevations, and identical parsed trace responses. The browser shows five numbered door options and seven windows. The historical Door No. 5 identity requires a source handle or saved-version anchor. The live house 3D gate remained closed pending explicit confirmation of vertical dimensions, including beam clearance. A separate Babylon fixture rendered and picked a polygon beam using explicitly supplied synthetic test elevation and kept its hole open.
- Office 704 raw DIMENSION `7A9495` measured 1023 drawing units, corresponding to 85 ft 3 in at 25.4 mm per unit. Raw TEXT `7A9351` identifies the office. Opening evidence `861DE8/861DE9/861DEB` gives a 24 in or 609.6 mm hosted span. The south glazing and unhosted door evidence recorded by Agent 20 remain incomplete. The observed room is provisional. [Agent 20 source audit](CAD_V3_AGENT20_REPORT.md)
- Apartment-413201 raw pairs `1492/1493`, `1472/1473`, and `149C/149D` agree at 0.665, 0.760 and 0.855 drawing units. Raw wall faces `15B2/15B3` are 0.240 units apart. These corroborate metre scale independently of region. The source spans two plausible wings and central circulation. The known unsupported window run `10C1/10C2` still needs wall-host evidence. The live automatic job completed with `AMBIGUOUS_REGION`.
- Studio `A9` lies on the exact 2,000 mm window centerline from `(7900, 2000)` to `(7900, 4000)`. Its bath partition ends at the inside of that glazing. Small office `AB/AC` are two 1,500 mm rails straddling x=11900, and `7E/7F` and `82/83` identify the WC partition that reaches their interval. Both browser traces show `WALL_TERMINATES_AT_OPENING` and incomplete topology. The observed geometry alone cannot close the intended bath or WC without resolving that intersection.
- The two-bedroom source `B3/B4` has two 2,000 mm glazing rails 250 mm apart, carried to WCS x=1295 by its insertion. Three-bedroom `3E/3F` yields a 1,500 mm slot at y=9900. Villa `105/106` has 2,200 mm source rails 250 mm apart and its WCS aperture matches those lengths. These are spot checks of observed glazing and transform, with full wall, opening and room truth pending. Villa still logged 63 trace findings, two with incomplete topology. Two-bedroom logged 15 and three-bedroom eight.
- The courtyard has overlapping plan and section INSERTs. The ranch lacks authored entity handles required for original source lineage. The beam control retained 17 beam hypotheses with unknown vertical extents. Review is appropriate on those controls.

The native rectangle control explicitly confirmed the existing suggested 2700 mm test ceiling and assigned a room type through Konva, then saved, reloaded, passed review, and rendered a WebGL Babylon canvas. Final validation and the existing Design Studio route used the saved version.

| Live case | Queue wait ms | Verified read ms | Extract subprocess ms | Persistence ms | Worker ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Rectangle | 1 | 24 | 832 | 27 | 968 |
| House | 1 | 33 | 1,309 | 40 | 1,486 |
| Office 704 | 1 | 135 | 4,728 | 76 | 5,089 |
| Apartment, automatic review | 1 | 40 | 2,277 | 22 | 2,442 |
| Apartment, metre and region override | 0 | 24 | 1,478 | 38 | 1,626 |

Queue wait is from BullMQ timestamps. The API job timestamps in the local capture use a different claim boundary. Extract includes subprocess startup, verified CLI read and wire output. The house interaction sample showed 722 ms from publication timestamp to its first layout frame. House interaction trace job `6984b4ed-1afe-49e6-8363-f57c66f0dc3c-inspect`, origin version `44b1f847-756e-4b25-92d7-f3aeff154c49`, opening `opening_hypothesis_c8fb23ea464574e07838d3f6`, beam `beam_51b37ec6a84d4848ede36bac`. Matrix Office 704 job `41200d1d-aa56-4700-9b14-de00ff20df43-inspect`; automatic Apartment job `e72b64be-223a-4b65-b49f-0d425a44285f-inspect`; explicit metre-plus-region job `991c1e58-320a-47d8-b55d-8777269c5868`. Per-fixture trace IDs, counters, timings, browser captures, and SVG WCS overlays are in the local ignored evidence directory.

During browser source replacement the Office attempt was running at 45%. Job `784717cd-f804-4b00-aef8-7182b19d0373-inspect` ended `STALE_JOB` and non-retryable. The fresh rectangle published under a new source and origin version. Separately the existing fault harness paused only the isolated RustFS service during a queued V3 read. The attempt failed recoverably. After resuming storage, retry completed at attempt 2 and retained the original hash.

## Linux and browser verification

| Verification | Result |
| --- | --- |
| Python CAD with real fixtures, POSIX cancellation, and TypeScript wire validation | 138 passed, zero skipped |
| Linux Node worker subprocess faults | 2 passed, including cancellation, wall timeout, retry, forged configuration and cleanup |
| Linux shared | 63 unit and 2 property tests passed |
| Linux backend | 28 unit, 7 review, 7 infrastructure and 9 CAD publication tests passed |
| Frontend typecheck and Linux editor unit | Type checks passed, 10 editor unit tests passed |
| Chrome Konva editor, Babylon, MLightCAD | 7 editor, 9 Babylon, 8 MLightCAD passed on Windows host against local harnesses |
| Edge live CAD V3 | 23 passed on both the offline worker and the standard pinned build, including 16 originals, both Apartment probes, house overlap/edit/reload, rectangle 3D/Studio, V2 fallback, open draft and running stale attempt |
| Edge live CAD V2 | 4 passed under V2 settings, including 704 and correction of an open CAD plan |
| Edge live Phase 3A | 8 passed, including DXF/PNG/PDF design readiness, cancellation, worker retry without SSE and full isolated stack restart |

The first Linux shared harness lacked the committed CAD test fixture mount. The first Chrome source harness selected absent Playwright Chromium. Both completed after correcting the test environment. Frontend builds retain existing large MLightCAD and Babylon bundle warnings.

## DWG qualification

Production DWG stays disabled. The actual LibreDWG 0.15 converter ran 12 generated DWG round trips offline. The four AC1021/AC1032 rectangle and house controls passed strict verification with identical compared planar inventories. AC1014/AC1015 lost model entities in both controls. All four Office 704 round trips were rejected with 438–447 diagnostics and failed strict verification. These DWGs were generated from the known DXFs and only measure round trips. The prior custodian qualification of two representative AC1021 originals stopped with `DWG_INVALID_DXF` and zero published derivatives. The AC1027 originals remain outside the qualification allowlist. Real production ingress, author-issued paired-source fidelity and representative release coverage remain blocked. [Provider qualification and controls](../../../deploy/cad/DWG_QUALIFICATION.md)

## Runtime and reproduction

The existing Docker Desktop stack remained healthy at port 8080. The verification project was `sd-agent22-v3-8082` on `127.0.0.1:8082` with project-scoped Mongo data/config, Redis and RustFS volumes, its internal network and unique disposable credentials. Compose rendered the frontend as the only normal published port. The standard stack is available for local handoff at 127.0.0.1:8082. A temporary loopback fault proxy was used for Phase 3A browser recovery. The API and frontend were freshly built from the integration revision using the existing lockfiles. For the live worker a fresh offline image copied the fresh API's built output, inherited the hash-identified locked Linux Python environment from `sha256:c545a0c6ac84397d55b61c6265b32baceacb3a648232416352331aeeb9e12583`, installed the integrated Python checkout offline, ran `pip check` and imported the engine. There were no live worker source mounts. The standard Dockerfile build also completed with hash-checked dependency downloads. The initial offline worker run let verification proceed during the slow downloads. The verified runtime identities are:

| Image | Manifest digest |
| --- | --- |
| Frontend | `sha256:44332224b1c225ea6dd9cb349d4019f231519b5bd5d97b413151fd8746d196e1` |
| API | `sha256:dde21c39de629354ad8a297626bd58938285a04275d523111f96cc85474eceff` |
| Standard worker | `sha256:92bc2fffccdd4938fbd648a862f7fa06c22a865df30f5dc7c4c53d30c7db5d1d` |
| Offline worker | `sha256:2f0f6b198d8449932510373a33e56e169779fd47038cf5ae6e4ec6079032ee51` |

Reproduce from the retained isolated checkout using PowerShell. The ignored directory contains local-only `.env.agent22`, Compose overrides, offline Worker and Linux QA Dockerfiles, and the matrix input list assembled from verified fixture specs. Keep it outside version control. For a fresh verification project, choose a free loopback port and generate a separate env file with credentials as in `.env.compose.example`.

```powershell
$out = 'C:/Users/marke/Workspace/S2D/sd-v3-final/datasets/cad/.agent22'
Set-Location "$out/source"
$compose = @('-p','sd-agent22-v3-8082','--env-file','../.env.agent22','-f','compose.yaml','-f','../compose.verify.yaml')
docker compose @compose config --images
docker compose @compose build frontend api worker
docker compose @compose up -d --no-build --pull never --wait
# When the locked Linux Python environment is already available:
$rev = '14e5700cb55b076d4165d8d808e43119dbbcfa50'
docker build --pull=false -f ../worker-cache.Dockerfile -t "sd-agent22/worker-cache:$rev" .
$offline = $compose + @('-f','../compose.cached-worker.yaml')
docker compose @offline up -d --no-build --pull never --wait

npm --prefix shared ci
npm --prefix shared run build
npm --prefix frontend ci
$env:SD_PRODUCT_URL = 'http://127.0.0.1:8082'
$env:SD_PRODUCT_BROWSER = 'msedge'
$env:SD_CAD_ACCEPTANCE = '1'
$env:SD_CAD_V3_ACCEPTANCE = '1'
$env:SD_CAD_V3_MATRIX = "$out/matrix.trials.json"
$env:SD_PRODUCT_OUTPUT_DIR = "$out/browser-replay"
Push-Location frontend
npx playwright test --config e2e/playwright.config.ts --grep '@cad-v3'
Pop-Location

$repo = $PWD.Path
$fixtures = (Resolve-Path ../..).Path
docker run --rm --pull never --network none --read-only --cap-drop ALL --tmpfs /tmp:rw,nosuid,nodev,size=256m --mount "type=bind,source=$repo,target=/workspace,readonly" --mount "type=bind,source=$fixtures,target=/workspace/datasets/cad,readonly" --mount "type=bind,source=$out,target=/results" --workdir /workspace --env PYTHONPATH=/workspace/cad-engine/src --env XDG_CACHE_HOME=/tmp --entrypoint /bin/sh "sd-agent22/worker-cache:$rev" -c '/opt/sd-cad/bin/python -B cad-engine/tests/qualify_v3.py --previews /results/previews --audit /results/audit > /results/benchmark.jsonl'
node cad-engine/tests/fixtures/extraction/verify-v3-preview.mjs ../previews

docker build -f ../linux-tests.Dockerfile -t sd-agent22/linux-tests:14e5700c .
docker run --rm --pull never --network none --mount "type=bind,source=$repo/cad-engine/tests,target=/app/cad-engine/tests,readonly" sd-agent22/linux-tests:14e5700c sh -c 'npm --prefix shared test && npm --prefix backend test && npm --prefix backend run test:review && npm --prefix frontend run typecheck && npm --prefix frontend test'
$env:SD_EDITOR_BROWSER_EXECUTABLE = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
$env:CAD_CHROME = $env:SD_EDITOR_BROWSER_EXECUTABLE
npm --prefix frontend run test:editor
npm --prefix frontend run test:viewer
npm --prefix frontend run test:cad-source
docker run --pull never --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,size=256m --mount "type=bind,source=$fixtures,target=/datasets,readonly" --entrypoint python sd-cad-dwg-qualification:agent12 /opt/sd-dwg/equivalence.py --datasets /datasets
```

For the Linux Python and worker adapter suites, the disposable container used `CAD_REQUIRE_DATASETS=1 CAD_EXTRACTION_REAL=1 CAD_VALIDATE_WIRE=1`, a read-only source mount and executable tmpfs. It copied the source tests, committed wire fixtures and four baseline DXFs into tmpfs, linked the current image's `/app/{shared,backend}/{dist,node_modules}`, then ran `/opt/sd-cad/bin/python -B -m unittest discover -s cad-engine/tests -q` and `node --test backend/test/cad/worker-faults.mjs`. The persistence and infra suites ran in the Linux QA image on `sd-agent22-v3-8082_sd`, using the isolated service settings via process environment. Commands were `node --test backend/test/cad/publication-contract.mjs` and `npm --prefix backend run test:infra`. The storage fault test used `runCadFaults(origin, compose, true)` from `scripts/cad-live-faults.mjs` with the same Compose arguments.

The saved-version scorer is retained locally as `verify-persisted.mjs`. It reads the two browser-recorded version IDs, their API responses retrieved through loopback and the existing committed manual reference files. The check validates that each native V3 structural polygon is an exact four-sided axis-aligned rectangle before passing its bounds to the existing planar scorer. The saved API responses and screenshot captures are private local verification outputs.

For the V2 browser run set `CAD_V3_ENABLED=false` and `CAD_V2_ENABLED=true` for the isolated API and worker and rerun the CAD Playwright config with `--grep '@cad '`. For Phase 3A set both flags false, `PRESIGN_TTL_SECONDS=25`, use the ignored `compose.phase3a-fault.yaml` override, and set `SD_E2E_STORAGE_FAULT_URL=http://127.0.0.1:18082/agent22-fault` and `SD_COMPOSE_CHECKPOINT` to an ignored JSON path. Unset `SD_CAD_ACCEPTANCE`, then run the same Playwright config with `--grep-invert '@compose-resume'`. Stop and start only the verification Compose project, retain the test volumes, and rerun with `--grep '@compose-resume'`. Return the isolated stack to V3 using the standard build and `docker compose @compose up -d --no-build --pull never --wait --remove-orphans` after restoring the V3 flags. Preserve the existing 8080 stack independently.

## Ranked handoff

1. **Independent development truth and held-out acceptance.** Review full wall, aperture, room and region accuracy for Office 704, Apartment-413201, studio, small office, villa and the two-/three-bedroom apartments. Approve source-linked geometry and score against frozen tolerances. Add qualified residential coverage including 1 BHK, 4 BHK, villas/bungalows and the supported scale categories before a general release decision.
2. **Repair real topology and coverage.** Prioritize Apartment automatic floor-region selection and the unsupported door/window hosts, the office's missing geometry, and the studio and small-office partition/glazing conflicts. Keep the 3D gate tied to the exact saved version and retain the evidence for unresolved geometry.
3. **House vertical and identity review.** Obtain confirmed vertical dimensions and the historical Door No. 5 anchor. Replay the actual house through Babylon with explicitly confirmed values, preserving the detected beam and all apertures. Independently measure clearance.
4. **DWG conversion and fidelity.** Obtain custodian-approved representative samples and independently exported equivalents, qualify revisions on the constrained provider, and verify exact source-to-derivative lineage and fidelity before requesting a production change.
5. **Release reproduction.** Measure release concurrency and representative cold/warm timing. Keep the revision-labeled images and local evidence for replay.
