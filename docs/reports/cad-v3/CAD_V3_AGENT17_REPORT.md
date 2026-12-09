# CAD V3 Agent 17 verification report

Run date 2026-12-09 (Asia/Kolkata). The starting branch was `feat/cad-v3-openings` at frozen commit `836c8bc508fb9418b6708035f7fdd72dbf409a0f`. The opening detector, associator and structural extractor are available as separate Python callables. The commit adds three private implementation modules behind the two owned entry points, one test file, and these two reports. [Algorithm and Agent 18 integration guide](CAD_V3_OPENINGS_STRUCTURE.md)

## Verification

| Check | Result |
|---|---|
| Frozen baseline snapshot | 82 tests discovered in 50.425 s, 81 passed and the POSIX-only SIGTERM test skipped. An earlier host invocation had three fixture inventory failures because the Windows Node shim had no active version. The snapshot rerun selected the installed Node binary explicitly. |
| Agent 17 suite | 27 passed in 0.835 s, including the opt-in real house check. |
| Frozen handoff contract | 21 passed in 0.068 s. |
| Final full CAD suite | 109 discovered in 39.321 s, 108 passed and the POSIX-only SIGTERM test skipped. This included the original four fixture checks, existing extraction regressions, and CAD V1 response validation against the compiled TypeScript wire schema. |
| Full shared TypeScript compilation | Passed with Node 24.22.3 and TypeScript 6.0.3 using the local dependency tree named in Agent 15's mount instructions. |
| Dataset diagnostic and overlays | All 16 distinct fixture hashes and sizes verified. The Apartment metre probe was run separately. The frozen mock produced one `attached` window and one `gap_supported` door in 8.80 ms, charging 355 budget units including input and result validation. The synthetic suite covers additional hosts and dispositions. |
| Requested Linux worker-image execution | Blocked because the Docker Desktop Linux engine pipe was absent. The fallback used installed Windows Python 3.12.10 and the pinned local ezdxf 1.4.5, Shapely 2.1.2 and NumPy 2.5.5. Linux image behavior and the POSIX SIGTERM test are pending. |

The new suite covers independent detection, source-reference provenance through nested and reflected INSERTs, transformed and segmented swings, paired glazing, sliding rails, single and double leaves, conservative role promotion, alternative-axis and host ambiguity, gaps, invalid intervals, incomplete walls, nominal thickness, junctions, angled walls, structural duplicate suppression, structure overlap, measured and confirmed elevations, datum mismatch, unresolved frame decisions, permutation and shared budget exhaustion.

## Fixture results

The four original SHA-256 digests match the baseline table. All twelve expanded digests and byte counts match the local `DEVELOPMENT_EXPORT_MANIFEST.csv`. Each expanded row was marked development. These results describe evidence generation and coverage. They supply no real-fixture host score or independently reviewed precision or recall. All inputs below retained an unresolved region. The figures for millimetres, inches and metres respectively used factors 1, 25.4 and 1,000. [Original fixture baseline](CAD_V3_BASELINE.md)

| Fixture | Unit | Records | Doors / windows | Axes | Columns / beams | Budget charges, openings / structure | Time in ms, normalize / openings / structure |
|---|---|---:|---:|---:|---:|---:|---:|
| Rectangle | mm | 4 | 0/0 | 0 | 0/0 | 17/4 | 20.89/13.58/7.15 |
| House | mm | 70 | 5/7 | 17 | 2/1 | 1,814/90 | 31.51/6.10/1.26 |
| 704 | in | 877 | 2/5 | 9 | 7/0 | 6,257/997 | 2,750.74/25.74/8.24 |
| Apartment, default | Unresolved | 1,890 | 0/0 | 0 | 0/0 | 1,892/0 | 567.05/0.72/0.06 |
| Apartment, explicit metre | m | 1,890 | 16/1 | 33 | 0/0 | 12,406/1,890 | 452.73/34.86/1.49 |
| Compact house | mm | 264 | 7/0 | 14 | 12/0 | 3,731/336 | 99.02/10.49/3.29 |
| Furnished house | mm | 870 | 6/8 | 20 | 0/0 | 3,240/870 | 246.53/21.96/0.73 |
| Studio apartment | mm | 62 | 2/2 | 6 | 0/0 | 1,038/62 | 52.25/4.84/0.12 |
| Two-bedroom apartment | mm | 1,179 | 7/8 | 22 | 0/0 | 3,779/1,179 | 267.65/17.19/0.90 |
| Three-bedroom apartment | mm | 172 | 6/7 | 19 | 0/0 | 1,294/172 | 56.55/33.65/0.20 |
| Multi-unit apartment | mm | 1,785 | 9/18 | 36 | 0/0 | 9,231/1,785 | 426.56/64.57/1.37 |
| Four-bedroom villa | mm | 1,771 | 11/12 | 34 | 0/0 | 6,075/1,771 | 428.76/28.57/1.58 |
| Small office | mm | 183 | 7/7 | 21 | 0/0 | 1,436/183 | 78.04/11.40/0.21 |
| Larger office | mm | 1,471 | 7/25 | 38 | 0/0 | 10,062/1,471 | 437.71/51.64/1.62 |
| Courtyard diagnostic | mm | 743 | 1/0 | 2 | 0/0 | 26,759/743 | 316.80/33.95/0.63 |
| Native-inch ranch | in | 0 | 0/0 | 0 | 0/0 | 1/0 | 33.99/0.20/0.06 |
| Reinforced concrete beam layout | mm | 352 | 0/0 | 0 | 0/17 | 705/1,654 | 126.98/0.93/13.44 |

The time sample is one sequential run including DXF read and normalization, with hashing, overlay writing and process startup outside the measured stages. Budget charges count spatial hits plus record, path and validation work. The largest opening charge was 26,759 on the courtyard file and the longest opening time was 64.57 ms on the multi-unit apartment. The largest draw, 704, spent 2.75 s in normalization. These are development observations without a latency percentile or peak-memory measurement.

### Specific investigations

- **House**. The ARC `5E` and LINE `5D` survive in one door hypothesis. Its horizontal offered axis maps back to WCS `(1000,4000)–(1900,4000)` and overlaps the beam footprint. The door and beam are both retained, with unknown vertical clearance. The source-to-browser mapping of user-facing Door No. 5 remains unverified. [Original audit](CAD_V3_AUDIT.md#door-beneath-beam-source-to-render-trace)
- **704**. Explicit dimensional evidence selected inches. Both distinct placed swing arcs on the named door layer were retained once the corresponding offset leaf paths were checked against the same block instance and pivot stations. The swing widths are 762 and 1,066.8 mm. The detector reports 22 incomplete window strokes and three incomplete door strokes without creating extra apertures. Seven structural footprints remain incomplete. This samples source support for two doors and leaves real wall-host accuracy for integration.
- **Apartment**. Default scale remains ambiguous and yields no metric hypotheses. The explicit metre probe finds 16 two-axis `PUERTAS` swing assemblies with wall witnesses and one `WINDOW` rail pair about 2,760 mm wide. Eight unused `PUERTAS` strokes remain incomplete. One `HZ` arc remains under review for missing swing/leaf corroboration. Admitted opening provenance consists of the named door and wall layers or the window pair. `LVTRY` plumbing arcs supplied no hypotheses. The region and unresolved architectural roles remain under review.
- **Expanded architectural candidates**. Named segmented polylines with independent leaf strokes account for candidate doors in the furnished house, several apartments, the villa and both offices. The studio has two incomplete opening strokes, the three-bedroom apartment and small office have seven each, and the larger office has two. The villa retains two conflicting-role opening rows. The compact house retains 12 column outlines and reports 12 unsupported structural hatch records. Counts for these unscored candidates are proposals for review.
- **Courtyard**. The one independent plan swing leaves the overlapping-view case in region review. The diagnostic overlay covers the model evidence without selecting a view.
- **Native-inch ranch**. `$INSUNITS=1` resolves to 25.4 mm per drawing unit. An independent raw-tag pass found 236 placed entities and zero authored group-code 5 handles in the ENTITIES section. The frozen reader reported 236 `UNSUPPORTED_ENTITY` findings and emitted zero normalization records. Geometry evaluation is blocked at provenance-aware ingestion for this file.
- **Beam layout**. Seventeen named nested beam outlines survive. The result reports 120 additional strokes with incomplete footprints and 62 rows with unresolved structural roles. All 29 raw polylines in the source beam block have zero entity elevation and thickness. This supplies no physical vertical range for the 17 footprints, which remain at unknown elevation. Clearance requires an authored or confirmed vertical range and compatible datum.

## Commands and artifacts

The following PowerShell commands use the pinned host dependencies already installed locally. The junction in `shared/node_modules` points at Agent 15's verified dependency tree. The run reads both dependency trees and writes build artifacts only in this checkout.

```powershell
$py = 'C:/Users/marke/AppData/Local/Python/pythoncore-3.12-64/python.exe'
$node = 'C:/Users/marke/AppData/Local/Author Software/nvm/installs/v24.22.3/node.exe'
$deps = 'C:/Users/marke/Workspace/S2D/sd-v3-walls/datasets/cad/.agent16/deps'
$sharedDeps = 'C:/Users/marke/Workspace/S2D/scan-to-design/shared/node_modules'
if (-not (Test-Path shared/node_modules)) {
    New-Item -ItemType Junction -Path shared/node_modules -Target $sharedDeps | Out-Null
}
& $node shared/node_modules/typescript/bin/tsc --version
& $node shared/node_modules/typescript/bin/tsc -p shared/tsconfig.build.json --pretty false

$env:PYTHONPATH = "cad-engine/src;$deps"
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:CAD_TEST_NODE = $node
$env:CAD_REQUIRE_DATASETS = '1'
$env:CAD_EXTRACTION_REAL = '1'
$env:CAD_VALIDATE_WIRE = '1'
& $py -m unittest discover -s cad-engine/tests -p test_v3_openings_structure.py -v
& $py -m unittest discover -s cad-engine/tests -p test_v3_wall_opening_contract.py -v
& $py -m unittest discover -s cad-engine/tests -q

$env:PYTHONPATH = "cad-engine/src;cad-engine/tests;$deps"
& $py cad-benchmark-results/agent17/run_agent17.py
```

The baseline reran the same full test command with `cad-engine` from `git archive --format=zip --output="$zip" 836c8bc508fb9418b6708035f7fdd72dbf409a0f cad-engine`. The snapshot used the original fixture directory, backend raw inventory check and built shared code through junctions. The requested runtime was probed with `docker image inspect sd-cad-local-worker --format '{{.Id}}'`. With Docker access available, Agent 15's published no-network, read-only mount commands apply to this checkout with the `sd-v3-openings` path substituted. [Linux verification commands](CAD_V3_CONTRACT_FREEZE.md#verification)

The ignored local directory `cad-benchmark-results/agent17/` contains the diagnostic runner, per-fixture `results.json` and SVGs for the house, 704, Apartment default and metre, compact house, three-bedroom apartment, small office, courtyard and beam layout. It also contains the frozen mock association overlay and a synthetic unsupported-geometry example. Source traces use WCS. Derived axes and polygons map back with `CoordinateTransform.to_wcs`. Green on the mock shows selected axes. Blue and teal show independent door and window axes, with dashed lines for alternatives. Purple and brown show columns and beams. Red and orange show unresolved and unsupported geometry where coordinates exist.

## Coordinator handoff

Agent 18 owns real-wall integration, canonical hosts and topology, publication and browser verification. The V2 functions, frozen handoff, normalized evidence inputs, public schemas and worker path retain their existing interfaces. Reviewed truth is still needed for real-fixture accuracy. Agent 17 used the checkout's ignored dataset and benchmark directories, and the adjacent worktree's pinned dependency directory for the host fallback. No services or adjacent worktree files were modified.

The deliverable is on `feat/cad-v3-openings`. Retrieve this report's exact commit with `git log -1 --format=%H -- docs/reports/cad-v3/CAD_V3_AGENT17_REPORT.md`. The final Git status leaves the pre-existing `cad-v3-docs/` directory untracked. The source drawings, development export and overlays are outside the staged paths.
