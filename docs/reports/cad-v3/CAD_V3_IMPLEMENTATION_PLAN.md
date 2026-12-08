# CAD V3 implementation plan and downstream ownership

Status: Agent 14 proposal frozen for architectural review. No Agent 15–19 work was started.

## Architecture to retain

```text
verified DXF bytes
  ├─ MLightCAD: original source drawing, model/paper view and source selection
  └─ worker CAD CLI: Python ingestion, unit/layer/region decisions and semantic extraction
       └─ immutable canonical floorplan + extraction trace + diagnostics
            ├─ Konva: edit/pick the canonical architectural model
            └─ pure scene model → Babylon.js: render the canonical model
```

MLightCAD source rendering is not semantic extraction. Konva does not parse DXF. Babylon renders the validated scene model and does not infer architectural meaning. Keep these boundaries, the current NestJS/Node/TypeScript + MongoDB + Redis/BullMQ + RustFS application, and the isolated Python CLI. No new service, datastore, frontend renderer or full-engine rewrite is justified by this audit.

## Staged work and dependency DAG

1. **Agent 14 — complete:** audit, immutable evidence, trace/ground-truth/scoring freeze, baseline, ownership and commands. Stop for independent architectural review.
2. **Agent 15 — units, roles and normalized evidence:** implement unit ambiguity/confidence, layer classification and safe normalized provenance within the frozen records interface. Publish parser output and fixtures; do not rebuild walls or rooms.
3. **Agents 16 and 17 — parallel after Agent 15’s accepted output and frozen wall interface.** Agent 16 reconstructs wall centerlines/junctions and emits stable wall IDs plus source refs. Agent 17 consumes that accepted wall output (or the same approved mocks) for opening/structure evidence. They must not edit the same modules. Agent 17’s vertical-elevation schema migration is blocked until the canonical version decision in the contract document is approved.
4. **Agent 18 — after Agents 16 and 17:** room topology over accepted wall/opening output, then job timing/terminal-state/retry/persistence integration. Instrumentation must use the trace and timeout contracts; no infrastructure replacement.
5. **Agent 19 — after accepted 14–18 commits:** independent merge in a separate integration worktree, per-fixture benchmark, browser source→Konva→Babylon checks, Docker/runtime verification and release gate report. Do not merge to main.

Agent 15 and Agent 16 are sequential. Agent 16 and Agent 17 can only overlap after their shared input/output contract and Agent 15 fixtures are accepted. Agent 18’s topology/reliability integration depends on both. Agent 19 is last. No downstream agent is launched or authorized by this report.

## Explicit file ownership

Each downstream agent owns only these source/test paths plus its own isolated report. Shared contracts are edited only by the owner listed here; cross-owner fixes require an explicit coordination note and reviewed patch.

| Owner | Source ownership | Test/fixture ownership | Explicit exclusions |
|---|---|---|---|
| 15 — units/classification | `cad-engine/src/cad_engine/ingest/units.py`, `cad-engine/src/cad_engine/extraction/classification.py`, and agreed normalization helpers in `cad-engine/src/cad_engine/ingest/` | New `cad-engine/tests/test_v3_units_classification.py`; synthetic anonymized test records only | No wall, opening, room or job orchestration changes |
| 16 — walls/topology | `cad-engine/src/cad_engine/extraction/walls.py`, `cad-engine/src/cad_engine/geometry/planar.py` | New `cad-engine/tests/test_v3_walls.py`; synthetic rotated/fragmented/disconnected records | No unit classification, opening association or room polygonization |
| 17 — openings/structure/rendering | `cad-engine/src/cad_engine/extraction/openings.py`, `cad-engine/src/cad_engine/extraction/structure.py`; after coordinator approval only, `shared/src/contracts/floorplan.ts`, `shared/src/geometry/structural.ts`, `shared/src/scene/` and a targeted renderer correction in `frontend/src/editor2d/PlanDrawing.tsx` | New `cad-engine/tests/test_v3_openings_structure.py`, focused shared scene test and/or focused editor spec owned only by Agent 17 | No room topology or queue/persistence orchestration. No guessed structural elevations. No cross-editor redesign. |
| 18 — rooms/reliability/persistence | `cad-engine/src/cad_engine/extraction/rooms.py`, `backend/src/worker/source/cad.ts`, `backend/src/worker/source/processor.ts`, `backend/src/worker/main.ts`, `backend/src/repositories/database.ts`, `backend/src/repositories/scan-repository.ts`; `shared/src/contracts/jobs.ts` and `repositories.ts`; targeted status/review handling in `frontend/src/pages/ProjectPage.tsx` only if needed | New `cad-engine/tests/test_v3_rooms.py`, `backend/src/worker/source/cad-v3.test.ts` or repository-owned tests | No upstream classification/wall/opening algorithms. No schema changes without versioned migration note. |
| 19 — independent acceptance | Own integration report/decision and benchmark result artifacts under `docs/reports/cad-v3/` | Own acceptance harness under `backend/test/cad-v3/` or `cad-engine/tests/acceptance/` | No silent threshold changes; no feature implementation unless a corrective agent is separately assigned |

Agent 14 owns these four foundation documents only. Private source drawings, labels, screenshots and derived outputs stay outside Git and external services.

## Implementation sequence and exit evidence

### 1. Units, normalization and semantic classification

- Respect `$INSUNITS` where valid. With missing units, use independent dimension and geometry evidence and return review when candidates remain ambiguous. Never infer metres only because this apartment’s size is plausible.
- Treat layer names as evidence, support non-English and arbitrary names, and retain user overrides. Furniture, sanitary and annotation geometry must not become walls/openings by accident.
- Preserve source hash, handles, owner path, block transforms, coordinates and classification decisions in the normalized record/trace.
- Exit evidence: exact units and entity provenance on existing synthetic fixtures; renamed/multilingual layers; furniture/plumbing negative cases; safe degenerate handling; no private fixture golden.

### 2. Wall reconstruction

- Use the frozen 20 mm endpoint match and independent thickness error protocol. Bound spatial candidates, keep source groups and rejected candidate counts, preserve openings/gaps, and never fabricate closure to force polygonization.
- Exit evidence: fragment, double-face, collinear, T/L/X, disconnected and angled synthetic cases; candidate counts and per-case precision/recall/error; unchanged CAD V2 contract tests.

### 3. Openings, structures and drawing-order correction

- Reconcile swing arcs, leaves, blocks, wall gaps and window evidence. Keep candidate source refs through host assignment and publication. A true aperture remains an opening in its host wall even if a beam footprint covers it in plan view.
- Preserve beam and opening as separate IDs and pick targets in Konva/Babylon. Run the current actual-source Door 2-under-beam geometry as well as the synthetic two-door case. Establish a source mapping for any product label “Door No. 5” before claiming that exact door passes.
- Unknown structural elevation is an unresolved CAD V1 contract blocker. Do not use a default 2700 mm elevation as source-derived vertical truth. Establish and approve a versioned representation before using a beam to certify 3D door clearance.
- Exit evidence: source handle→opening ID→host wall→version lineage, actual and synthetic 2D selection assertions, actual scene-model vertical mesh assertions when source elevation is known, and explicit unknown-elevation result otherwise.

### 4. Room topology and job reliability

- Reconstruct rooms from accepted walls/openings independently of labels. A stair and multiple apartment units on a single floor do not imply multi-floor input. Keep ambiguous region decisions available to users.
- Add bounded stage timing and counts, terminal failure reasons, retries, stale-job fencing and publication checks. Do not convert a typed review request into an infinite spinner or a generic worker failure.
- Exit evidence: no empty/invalid floorplan publication; timeout/crash/invalid reply and retry tests; no job remains `running` after terminal worker exit; review choices resume; stale attempts cannot publish.

### 5. Integration acceptance

Run legacy contract and geometry suites, each fixture’s independent truth, cold/warm worker runs on the frozen machine profile, Docker revision verification, browser draw-order/hit-testing and actual Babylon geometry. Resolve all limits before any Design Studio decision. Main merge remains a separately approved action.

## Existing complexity and reliability limits to retain and measure

Current parser guards include 500,000 emitted records, 2,000,000 source tags, bounded vertices, depth-32 INSERTs, 500,000 expansion visits, 2,000,000 extractor spatial candidates, an 8 MiB response limit and output-size limits. The worker uses a 30 s wall timeout, 20/21 s CPU limit, 1.5 GiB process address-space limit; the container is capped at 2.25 GiB. These are safety ceilings, not the proposed 15 s typical-drawing performance target. Do not raise them to make one fixture pass without memory/candidate evidence.

The current trace has only inspect/extract elapsed callbacks in Node. Add the frozen internal Python stage rows before tuning. Use separate queue-wait, subprocess startup, stage and total wall times. Do not infer stage-level performance from the 1.2–1.6 s live whole-job durations.

## Exact local commands

Run from `C:\Users\marke\Workspace\S2D\sd-v3-foundation`. The private dataset directory is already ignored. The isolated command uses the existing worker image for locked Python dependencies and does not start or contact persistent services.

```powershell
docker run --rm --network none --user 1000:1000 `
  -v 'C:\Users\marke\Workspace\S2D\sd-v3-foundation:/workspace:ro' `
  -w /workspace `
  --entrypoint /bin/sh sd-cad-local-worker -lc `
  'PYTHONPATH=/workspace/cad-engine/src CAD_EXTRACTION_REAL=1 /opt/sd-cad/bin/python -m unittest discover -s /workspace/cad-engine/tests -p test_extract.py -v'
```

The command above is the focused extraction compatibility suite executed for this foundation. For other Python suites, change only the `-p` pattern to the named `test_ingest_*.py` or `test_cli_ingestion.py`. Do not run a live upload or change project data as a benchmark. For browser suites, use the isolated local frontend harness and documented target test file; do not use the live app as a test fixture.

Read-only runtime inspection, if needed, uses `docker ps -a`, `docker stats --no-stream`, and logs for the verified service names. Do not use Compose commands that rebuild/recreate services or reset volumes in this worktree. The current compose config requires the existing `.env` values, which are intentionally not copied or printed here.
