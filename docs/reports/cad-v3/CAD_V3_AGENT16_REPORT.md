# CAD V3 Agent 16 implementation report

## Delivery

Implemented the local V3 wall producer at `cad_engine.extraction.walls.reconstruct_walls(evidence, budget)`. It fits supported straight centerlines, separates thickness estimates from conflicts, retains incomplete evidence, emits reciprocal junctions and traces potential gaps to the observed terminals. The V2 extraction path still uses its existing implementation. [Algorithm, metric tolerances and handoff](CAD_V3_WALL_RECONSTRUCTION.md)

| Git item | Value |
|---|---|
| Branch | `feat/cad-v3-walls` |
| Verified frozen base | `836c8bc508fb9418b6708035f7fdd72dbf409a0f` |
| Implementation and test commit | `824389f87c4904839bcb381fe57771072692ed9b` |
| Final report commit | `git log -1 --format=%H -- docs/reports/cad-v3/CAD_V3_AGENT16_REPORT.md` resolves the commit containing this report. |
| Worktree status at handoff | Scoped files committed. `cad-v3-docs/` is the pre-existing untracked directory. Fixtures, overlays and isolated dependency output live under ignored paths. |

Source changes are confined to the assigned producer entry point and its wall-specific helper `walls_v3.py`. The focused synthetic cases are in `cad-engine/tests/test_v3_walls.py`. [Producer](../../../cad-engine/src/cad_engine/extraction/walls.py) · [Implementation](../../../cad-engine/src/cad_engine/extraction/walls_v3.py) · [Tests](../../../cad-engine/tests/test_v3_walls.py)

## Verification

The Linux Docker image could not be inspected because both the default Docker endpoint and Docker Desktop Linux named pipe were unavailable. Verification used Windows with Python 3.12.10, ezdxf 1.4.5, Shapely 2.1.2, GEOS 3.13.1, Node 24.22.3 and TypeScript 6.0.3. The full TypeScript build used the same dependency tree referenced by the Agent 15 mount, through a local ignored junction. The Linux container run and POSIX signal test remain unverified. Existing Docker services and live storage received no access or changes.

| Check | Actual result |
|---|---|
| Frozen starting point | Branch and HEAD matched. All four original hashes matched the baseline. All twelve export hashes matched `sourceSha256` for their `sourcePath`. |
| Initial 82-case run | 77 passed, 3 original-fixture raw-inventory cases failed because the Windows Node shim had no active version, and 2 were skipped. Using the installed Node binary resolved the fixture test failures, and the built shared package enabled the wire check. |
| Focused V3 wall cases | 23 passed, including a controlled `LIMIT_EXCEEDED` result and frozen validation of every returned handoff. |
| Frozen wall/opening contract cases | 21 passed against the existing mocks. |
| Full CAD suite with private fixture checks and CAD V1 wire validation | 105 collected. 104 passed in 49.439 s and the POSIX-only SIGTERM test was skipped. The V1 validator parsed the real CLI envelopes and the controlled artifact mismatch response. |
| Full shared TypeScript build | Passed using the existing `tsconfig.build.json`, exit 0. |
| Expanded diagnostic runner | 16 unique fixtures, 18 runs including the two Apartment experiments. All handoffs validated. The ranch returned a controlled intake review with zero metric wall spans. |

The synthetic suite measures authored geometries directly. Cases cover nominal and measured centerlines, fragment joining, partial overlap, competing widths and face pairs, angled and mirrored geometry, nested transformed provenance, curves, input permutations, architectural corroboration and geometric exclusions, budget exhaustion, gap terminals and junctions.

### Commands

Executed from the worktree root in PowerShell. The dependency install wrote to the ignored diagnostic directory. The existing Node dependency directory was read through the junction for the TypeScript build and wire parser.

```powershell
$p = 'C:\Users\marke\AppData\Local\Python\bin\python3.12.exe'
$node = 'C:\Users\marke\AppData\Local\Author Software\nvm\installs\v24.22.3\node.exe'
$deps = 'C:\Users\marke\Workspace\S2D\scan-to-design\shared\node_modules'
$env:UV_CACHE_DIR = Join-Path $PWD 'datasets/cad/.agent16/uv-cache'
uv pip install --python $p --target datasets/cad/.agent16/deps ezdxf==1.4.5 shapely==2.1.2

if (-not (Test-Path shared/node_modules)) {
    New-Item -ItemType Junction -Path shared/node_modules -Target $deps | Out-Null
}
& $node "$deps\typescript\bin\tsc" -p shared/tsconfig.build.json --pretty false

$env:PYTHONPATH = "$PWD\cad-engine\src;$PWD\datasets\cad\.agent16\deps"
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:CAD_TEST_NODE = $node
$env:CAD_REQUIRE_DATASETS = '1'
$env:CAD_EXTRACTION_REAL = '1'
$env:CAD_VALIDATE_WIRE = '1'
& $p -m unittest discover -s cad-engine/tests -p test_v3_walls.py -v
& $p -m unittest discover -s cad-engine/tests -p test_v3_wall_opening_contract.py -v
& $p -m unittest discover -s cad-engine/tests -v

$env:PYTHONPATH = "$PWD\cad-engine\src;$PWD\cad-engine\tests;$PWD\datasets\cad\.agent16\deps"
& $p datasets/cad/.agent16/run_diagnostics.py | Tee-Object datasets/cad/.agent16/results.jsonl
```

The local runner reads the four baseline files and the supplied development CSV. It checks each source digest, validates the returned handoff again on the same budget, writes per-run geometry and provenance under `datasets/cad/.agent16/`, and enforces the control observations below. Export manifest SHA-256 was `a6bfcdee765d8c1e24d8fa6fa38f81b17d948ea71429ee5a73b4a00d082d2821`.

## Sixteen-fixture diagnostic

Timers report one observed run each. Normalization includes source reading. Wall time includes the wall producer and its own frozen validator. Candidate columns show Agent 15's normalization search count, the wall stage's charged spatial query hits and scored face-pair options. Spatial counts include repeated visits to the same indexed object. Outputs list all wall spans, then those with eligible thickness and state, junctions, gaps and promotions. Frame review still controls whether any span can be used for association. All rows returned `review_required`.

| Fixture | Unit | Normalize / walls, ms | Normalization / wall spatial / pair candidates | Wall spans / eligible / junctions / gaps / promotions | Admitted wall records |
|---|---|---:|---:|---:|---:|
| Rectangle | mm | 15.4 / 3.6 | 12 / 92 / 0 | 4 / 4 / 4 / 0 / 0 | 4 |
| House | mm | 42.5 / 28.0 | 243 / 1,602 / 19 | 26 / 26 / 11 / 12 / 0 | 38 |
| 704 | in | 2,250.9 / 25.2 | 871 / 1,367 / 17 | 34 / 19 / 8 / 2 / 0 | 47 |
| Apartment default | Review | 490.8 / 0.6 | 7,320 / 0 / 0 | 0 / 0 / 0 / 0 / 0 | 254 |
| Compact house | mm | 95.2 / 40.4 | 77 / 3,982 / 34 | 64 / 35 / 16 / 13 / 0 | 7 |
| Furnished house | mm | 228.8 / 92.7 | 0 / 5,712 / 3 | 80 / 71 / 25 / 15 / 0 | 96 |
| Studio apartment | mm | 62.3 / 8.8 | 22 / 517 / 0 | 16 / 16 / 6 / 4 / 0 | 10 |
| Two-bedroom apartment | mm | 285.5 / 48.1 | 0 / 4,933 / 4 | 59 / 56 / 19 / 16 / 0 | 74 |
| Three-bedroom apartment | mm | 88.0 / 24.0 | 0 / 1,312 / 1 | 32 / 32 / 14 / 13 / 0 | 44 |
| Multi-unit apartment | mm | 475.5 / 714.8 | 6,648 / 73,628 / 722 | 1,447 / 118 / 46 / 37 / 0 | 1,296 |
| Four-bedroom villa | mm | 412.5 / 86.7 | 40 / 8,632 / 6 | 130 / 92 / 30 / 28 / 0 | 156 |
| Small office | mm | 77.5 / 28.3 | 0 / 1,838 / 2 | 37 / 37 / 16 / 14 / 0 | 50 |
| Larger office | mm | 519.0 / 508.8 | 5,240 / 49,270 / 619 | 1,043 / 132 / 40 / 29 / 0 | 910 |
| Courtyard house diagnostic | mm | 281.7 / 11.0 | 922 / 165 / 0 | 13 / 13 / 6 / 1 / 0 | 7 |
| Native-inch ranch control | in | 35.8 / 0.3 | 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 | 0 |
| Structural beam control | mm | 97.1 / 1.3 | 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 | 0 |
| Apartment with explicit metres | m | 417.0 / 99.3 | 7,320 / 7,053 / 70 | 206 / 70 / 30 / 20 / 0 | 254 |
| Apartment with metres and selected region | m | 535.9 / 163.5 | 7,320 / 7,406 / 70 | 206 / 70 / 30 / 20 / 0 | 254 |

The fast wall times on some rows reflect review or empty input. The densest expanded candidate was the multi-unit apartment, with 73,628 wall spatial hits and 141,570 total budget units including a second validation. The full sightline of the 704 drawing cost more to read and normalize than its observed wall subsets cost to reconstruct. These are single-run observations on this machine. Formal percentile measurement and engineering acceptance require separately repeated runs and independent truth.

### Unresolved evidence

All cases except Apartment with an explicit selected region emitted `AMBIGUOUS_REGION`. The table lists the other issues and the unresolved normalization records. Counts for wall issues are issue instances and can reference multiple source records.

| Fixture | Additional wall issues | Unresolved normalized records |
|---|---|---|
| Rectangle | Centerline interpretation unconfirmed ×4 | 0 |
| House | None | 0 |
| 704 | Missing wall face ×15, unexplained gap ×1 | Missing role evidence ×212 |
| Apartment default | Ambiguous units | Missing role evidence ×525 |
| Compact house | Missing face ×29, unexplained gap ×2 | Missing role evidence ×28 |
| Furnished house | Missing face ×9, unexplained gap ×8 | Missing role evidence ×58 |
| Studio apartment | Unexplained gap ×2 | Missing role evidence ×25 |
| Two-bedroom apartment | Missing face ×3, unexplained gap ×5, unresolved wall role ×17 | Missing role evidence ×54, conflicting roles ×49 |
| Three-bedroom apartment | None | 0 |
| Multi-unit apartment | Competing face pairs ×612, missing face ×717, unexplained gap ×18, unsupported geometry ×12 | Missing role evidence ×127 |
| Four-bedroom villa | Missing face ×38, unexplained gap ×12, unresolved wall role ×25 | Missing role evidence ×111, conflicting roles ×27 |
| Small office | None | 0 |
| Larger office | Competing face pairs ×512, missing face ×399, unexplained gap ×21, unsupported geometry ×7 | Missing role evidence ×184 |
| Courtyard house diagnostic | Unexplained gap ×1 | Missing role evidence ×486 |
| Native-inch ranch | No emitted source records, with 236 unsupported entities in upstream intake | 0 emitted |
| Structural beam control | Unresolved wall role ×12 | Conflicting roles ×62 |
| Both Apartment metre experiments | Missing face ×136, unexplained gap ×4, unsupported geometry ×4 | Missing role evidence ×525 per run |

### Control readings

- **Rectangle.** Four predicted endpoint pairs match the four independent manual references exactly in metric space, with nominal 150 mm width, four L junctions and zero gaps. The source's layer admits walls. The perimeter-based centerline interpretation still requires review. [Rectangle reference](../../../backend/test/cad/fixtures/sample_rectangle_centerline_mm.json)
- **House.** After applying `CoordinateTransform.to_wcs`, all 12 unclassified gap endpoint pairs match the 12 independent aperture locations exactly. The check includes the northern aperture whose terminal meets a transverse junction. The manual reference's 15 logical wall spans cross apertures by design, while the V3 handoff contains 26 observed spans. Gap endpoint matching is the comparable measurement at this stage. [House reference](../../../backend/test/cad/fixtures/sample_house_mm.json)
- **704.** The source's explicit dimension evidence selects inches. Two formerly mispaired source strokes are 369 drawing units apart, giving **9,372.6 mm** at **25.4 mm/unit**. No output span claimed that pair as a wall. Current 704 coverage is provisional and includes 15 unmatched spans and one unexplained gap. [Normalization verification](CAD_V3_AGENT15_VERIFICATION.md)
- **Apartment.** Default scale stays ambiguous and metre ranks first. The separate metre-only experiment retains unresolved region. The controlled metre experiment selected one WCS box spanning both wings, from `(2930.158, 1891.232)` to `(2958.002, 1905.277)`. These are development assumptions. Both experiments yielded 70 paired-face spans, 136 incomplete spans, 30 junctions and 20 gaps. Reflecting supported results about local X = 13,920 mm found counterparts within 20 mm for all 32 left-side eligible spans, all 14 left-side junctions and all 10 left-side gaps. Six eligible spans and two junctions touch or cross the midline. This is consistent with the source audit's single-floor mirrored wings. The overlay shows unresolved breaks near the center and at the ends of multiple wall runs. No independent Apartment wall ground truth was used. [Independent source audit](CAD_V3_AUDIT.md)
- **Courtyard diagnostic.** Overlapping plan and section geometry remains in an unresolved region. The 13 provisional spans cannot establish a verified floor. The source overlay shows both views. The original plan and section INSERTs need source-side disambiguation before any floor scoring.
- **Native-inch ranch.** The original AC1009 control selects **25.4 mm/unit** from its declared header. An independent read counted 236 authored placements and verified 6-inch wall-line strokes, equivalent to 152.4 mm. The V1 verified reader flags 236 `UNSUPPORTED_ENTITY` warnings and emits zero records because the original lacks authored handles. The engine supplies no substitute refs or synthetic wall model. This verifies the unit decision and exposes the ingest compatibility limit.
- **Structural beam control.** 137 records were accepted across semantic roles and zero were accepted as walls. Twelve unresolved wall-role issues remained. The result contained zero walls, junctions or gaps.
- **Nine expanded architectural candidates.** These are development-only observations from the supplied manifest. Dense plans show substantial uncertainty: the multi-unit apartment and larger office are dominated by incomplete and competing lateral hypotheses. No expanded geometry has independent acceptance or precision/recall here.

## Visual review and remaining work for integration

The local runner generated 17 SVGs with original verified WCS paths in gray, measured centerlines and bands in blue, nominal centerlines in violet, incomplete or unsupported evidence in red, gaps in orange and junctions in teal. The SVG titles expose source handle and INSERT path references. Source coordinates come directly from verified ingestion. The output layer uses the frame's `to_wcs` before applying the same viewport transform. The ranch's empty verified geometry has no SVG. Eight raster previews were rendered from the SVG primitives with Pillow and visually checked as a local contact sheet. All detailed results, overlays, source references, and the runner are under the ignored `datasets/cad/.agent16/` directory.

Agent 17 can consume this handoff with the same request budget and select opening associations only after region resolution. Agent 18 owns canonical host materialization, junction reindexing and final topology. The reports define the producer API, unresolved states and what each integration must preserve. Curves, missing face evidence, dense ambiguous alternatives, unresolved source views and the ranch's handle-less intake remain review or unsupported cases. The branch is ready for coordinator review of the wall producer and experimental evidence. [Integration details](CAD_V3_WALL_RECONSTRUCTION.md)
