# CAD V3 wall-to-opening contract freeze

The approved handoff is materialized on `feat/cad-v3-normalization` from accepted base `10cb473bcab062724e900a02e19768e9fae74bda`. Agents 16 and 17 can branch from the verification commit and develop against the same Python types and deterministic fixtures. [Interface and validation rules](CAD_V3_WALL_OPENING_INTERFACE.md)

## Imports and shared mocks

| Import path | Public types or functions |
|---|---|
| `cad_engine.extraction.wall_opening_contract` | `Frame`, `Support`, `GeometryIssue`, `Promotion`, `Thickness`, `ThicknessBasis`, `WallEnd`, `WallCandidate`, `Junction`, `WallGap`, `WallEvidence`, `OpeningKind`, `OpeningHypothesis`, `OpeningHypotheses`, `OpeningAttachment`, `OpeningAssociations`, `Decision`, `Role` |
| Same module | `WallProducer`, `OpeningDetector`, `OpeningAssociator` protocols |
| Same module | `frame_for`, `region_identity`, `metric_axis`, `validate_axis`, `wall_candidate_id`, `junction_id`, `wall_gap_id`, `opening_hypothesis_id`, `gap_hypothesis_id`, `support_for`, `merge_support` |
| Same module | `validate_wall_evidence`, `validate_opening_hypotheses`, `validate_association_inputs`, `validate_opening_associations` |
| Same module | `VerticalEvidence`, `MeasuredElevation`, `UserConfirmedElevation`, `UnknownElevation`, `validate_elevation`, `clearance_mm` |
| `cad_engine.extraction.model` | Existing `Axis`, `Budget`, `XY` |
| `cad_engine.ingest.normalization` | Existing `NormalizedEvidence`, `EvidenceRecord`, `SourceIdentity`, `CoordinateTransform`, `RegionDecision` |
| `cad_engine.contracts.records` | Existing `EntityRef` |

The executable fixture is `fixtures.extraction.wall_opening_mocks.contract_example` when `cad-engine/tests` is on the Python import path. Its bundle contains the original normalized evidence, mock walls, independent aperture hypotheses and expected result records. The fixture includes a continuous host, fragmented spans with a door-sized gap, alternative axes, an incomplete span and coincident nested INSERT provenance. Tests add unexplained gaps, nominal or disputed thickness, ambiguous hosts and invalid handoffs. [Fixture](../../../cad-engine/tests/fixtures/extraction/wall_opening_mocks.py) · [Contract tests](../../../cad-engine/tests/test_v3_wall_opening_contract.py)

The approved amendments are enforced in the executable contract. IDs include the complete normalization frame, use six decimal places for metric identity and reject collisions at validation. Artifact and frame compatibility, graph reciprocity, wall/gap eligibility and source refs are checked before or after association as appropriate. Result rows keep selected aperture alternatives, distinguish generic gap-only hypotheses from independent detections, and retain reasons on unresolved or unsupported results. Missing scale and region decisions remain review outcomes. The presence of a nominal thickness or a user-confirmed elevation preserves the basis of that evidence. Shared candidate charging uses the existing request-scoped `Budget`.

## Downstream ownership

| Owner | Files and responsibility |
|---|---|
| Agent 16 | `cad-engine/src/cad_engine/extraction/walls.py`, `cad-engine/src/cad_engine/geometry/planar.py`, and `cad-engine/tests/test_v3_walls.py`. Produce observed wall spans, junctions and gap hypotheses with source refs. |
| Agent 17 | `cad-engine/src/cad_engine/extraction/openings.py`, `cad-engine/src/cad_engine/extraction/structure.py`, and `cad-engine/tests/test_v3_openings_structure.py`. Detect aperture hypotheses independently, associate them to eligible hosts or supported gaps, and preserve the original wall records. Maintain the internal elevation states. |
| Agent 18 | `cad-engine/src/cad_engine/extraction/rooms.py`, the designated CAD worker integration in `backend/src/worker/source/cad.ts`, `backend/src/worker/source/processor.ts`, `backend/src/worker/main.ts`, and the repository and shared job contracts named in the implementation plan. Own canonical host materialization, aperture preservation, affected junction reindexing, final topology, and wire and persistence projection. |

The shared contract and mock bundle are common inputs for Agents 16 and 17. Proposed changes to the frozen interfaces belong in coordinator review. Other downstream file and schema ownership follows the implementation plan. [CAD V3 implementation plan](CAD_V3_IMPLEMENTATION_PLAN.md)

## Verification

The focused contract suite passed all **21 tests**. The full shared TypeScript build passed with Node **24.22.3**, TypeScript **6.0.3** and the verified dependency mount at `/opt/agent15/node_modules`. The final CAD suite passed **82 tests in 35.396 s**, including CAD V1 wire validation, the original four CAD fixtures, the Apartment metre experiment, and all contract mocks. Tests exercise the handoff and structural invariants against predetermined evidence. Architectural reconstruction accuracy remains a downstream acceptance gate.

Run from the Agent 15 worktree in PowerShell. This uses the existing image `sd-cad-local-worker` with networking disabled, read-only checkout and dependency mounts, and ephemeral build output.

```powershell
docker run --rm --network none --user 1000:1000 `
  -v 'C:\Users\marke\Workspace\S2D\sd-v3-normalization:/workspace:ro' `
  -w /workspace --entrypoint /bin/sh sd-cad-local-worker -lc `
  'XDG_CACHE_HOME=/tmp PYTHONPATH=/workspace/cad-engine/src /opt/sd-cad/bin/python -m unittest discover -s /workspace/cad-engine/tests -p test_v3_wall_opening_contract.py -v'
```

```powershell
$cadTest = @'
set -eu
mkdir /tmp/agent15
cp -R /checkout/cad-engine /checkout/shared /tmp/agent15/
ln -s /checkout/backend /checkout/datasets /tmp/agent15/
ln -s /opt/agent15/node_modules /tmp/agent15/shared/node_modules
cd /tmp/agent15
node --version
node /opt/agent15/node_modules/typescript/bin/tsc --version
node /opt/agent15/node_modules/typescript/bin/tsc -p shared/tsconfig.build.json --pretty false
XDG_CACHE_HOME=/tmp PYTHONPATH=/tmp/agent15/cad-engine/src CAD_REQUIRE_DATASETS=1 CAD_EXTRACTION_REAL=1 CAD_VALIDATE_WIRE=1 /opt/sd-cad/bin/python -m unittest discover -s cad-engine/tests -v
'@
docker run --rm --network none --user 1000:1000 `
  -v 'C:\Users\marke\Workspace\S2D\sd-v3-normalization:/checkout:ro' `
  -v 'C:\Users\marke\Workspace\S2D\scan-to-design\shared\node_modules:/opt/agent15/node_modules:ro' `
  --entrypoint /bin/sh sd-cad-local-worker -lc $cadTest
```

## Boundaries and Git state

The validators check identity, provenance, metric shape and handoff consistency. Agent 16 owns geometric fitting and junction inference. Agent 17 owns lateral fit, competing-host assessment and aperture detection. Gap-supported results await Agent 18's canonical host decision, and unknown elevations leave clearance unresolved. Reviewed ground truth is still required to score the Apartment and 704 drawings.

The commit consists of the contract module, deterministic mocks, contract tests, updated interface documentation and this freeze report. The tracked worktree is clean after that commit. The original `cad-v3-docs/` remains untracked, and local DXFs remain ignored. Retrieve the commit hash with `git log -1 --format=%H -- docs/reports/cad-v3/CAD_V3_CONTRACT_FREEZE.md`.
