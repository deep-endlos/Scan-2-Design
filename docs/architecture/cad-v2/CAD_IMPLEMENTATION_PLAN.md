# CAD V2 implementation plan

The approved architecture and version 1 contract are frozen by Agent 8. Preserve the baseline audit and the existing regression harness. Use the current application as the compatibility path while V2 is isolated. Feature exposure, dependency substitution and shared contract changes require coordinator approval. [Decision](../decisions/CAD_TECHNOLOGY_DECISION.md) · [Contracts](CAD_CONTRACTS.md)

## File ownership

| Agent and branch | Exclusive write paths and handoff |
| --- | --- |
| 8 · `feat/cad-foundation` | Foundation docs, `shared/src/contracts/cad-engine{,.test}.ts`, `shared/src/contracts/index.ts`, initial Python scaffold and `cad-engine/tests/fixtures/contract-v1.json`. The coordinator is the only subsequent writer for frozen shared contracts, public API/queue schemas and cross-language vectors, with a serialized handoff to 13 for any approved API/job schema wiring. |
| 9 · `feat/cad-viewer` | `frontend/src/cad-source/**`, including viewer-specific tests and CSS, and `frontend/public/cad-fonts/**` for approved fonts and notices. Owns `frontend/package.json` and `frontend/package-lock.json`. Provide a React component loading bytes and implementing `CadSourceViewport`. Keep 13's application flow files untouched. |
| 10 · `feat/cad-python` | `cad-engine/{pyproject.toml,README.md,requirements*.txt}`, `cad-engine/src/cad_engine/{__init__,__main__,cli}.py`, `ingest/**`, `geometry/**`, `diagnostics/**`, `cad-engine/tests/test_ingest*.py` and `cad-engine/tests/test_cli*.py`. Owns Python manifests and locks. `contracts/**`, existing cross-language vectors and `test_contract.py` remain frozen under the coordinator. Supply the real reader and inspect operation, emit stable diagnostics and preserve CLI extraction dispatch. |
| 11 · `feat/cad-extraction` | `cad-engine/src/cad_engine/extraction/**`, `cad-engine/tests/test_extract*.py` and `cad-engine/tests/fixtures/extraction/**`. Owns architectural interpretation, including semantic labels. Supply the pure extraction callable. Use the frozen records and existing geometry helpers. Ask 10 for generic geometry or dependency changes and the coordinator for contract changes. |
| 12 · `feat/cad-dwg` | `backend/src/cad/dwg/**`, `backend/test/cad/dwg/**` and `deploy/cad/**`. Supply an isolated converter interface, verified derivative/provenance, Linux provider build and equivalence evidence. Request backend manifests or common orchestration changes from 13. |
| 13 · `integration/cad-v2` | `backend/src/{api,repositories,queues,storage,worker}/**`, `backend/package.json`, `backend/package-lock.json`, approved shared API/job schema wiring, `frontend/src/{api,flow,pages,state,editor2d}/**`, `frontend/e2e/**`, V2 benchmark adapters and acceptance reports, `README.md`, deployment-wide `compose.yaml` and `deploy/{backend.Dockerfile,frontend.Dockerfile,nginx.conf.template}`. Wire artifact delivery and viewer, isolated jobs, Python, conversion, registration and canonical publication. Keep independent expected fixture values frozen. Any frontend manifest changes go through 9's explicit handoff. |

Single writers manage each manifest and lockfile. Existing Phase 3A DXF parser, benchmarks and goldens remain baseline inputs. Introduce V2 benchmark adapters alongside them. Work in the assigned branch and leave other paths to their owners, including changed shared artifacts. Keep private CAD references, generated outputs and captures in ignored local directories.

## Worktrees and dependency order

After the coordinator approves branch creation, run from the `sd-cad-foundation` root. Pin the same full foundation hash for every worktree and record it in handoffs.

```powershell
$cadFoundationCommit = git rev-parse feat/cad-foundation
git worktree add -b feat/cad-viewer ../sd-cad-viewer $cadFoundationCommit
git worktree add -b feat/cad-python ../sd-cad-python $cadFoundationCommit
git worktree add -b feat/cad-extraction ../sd-cad-extraction $cadFoundationCommit
git worktree add -b feat/cad-dwg ../sd-cad-dwg $cadFoundationCommit
git worktree add -b integration/cad-v2 ../sd-cad-v2-integration $cadFoundationCommit
```

1. Agents 9, 10, 11 and 12 can start from the same frozen commit. Agent 11 develops against neutral internal records without waiting for 10. Agents 9 and 12 can use verified local fixture bytes. Agent 13 prepares private references and integration checks.
2. With completed owner handoffs, merge on `integration/cad-v2` in order `feat/cad-python`, `feat/cad-extraction`, `feat/cad-dwg`, `feat/cad-viewer`. Verify contract and fixture gates after each merge. Agent 11 needs 10's reader for real CAD acceptance. Agent 12 needs the same reader and extractor for release parity. Legacy DXF and assisted raster remain available until acceptance.
3. Agent 13 activates the route and pipelines behind the reviewed compatibility transition. Verify isolated API/worker/browser operations with separate loopback ports, Mongo database, Redis prefix and RustFS bucket or prefix. The running deployment and its project data are outside that work.
4. Finish independent evidence and obtain approval before merging to main or changing the live deployment. Agent 13 publishes `CAD_V2_INTEGRATION_REPORT.md`, `CAD_V2_ACCEPTANCE_REPORT.md`, `CAD_V2_BENCHMARK_COMPARISON.md` and `CAD_V2_KNOWN_LIMITATIONS.md`.

## Acceptance gates

- Existing simple-centerline golden and assisted JPG/PNG/PDF flow pass unchanged. Confirm scale calibration, page selection, trace, reload and immutable save behavior.
- The supplied rectangle automatically selects centerline and matches four wall runs and one room. The house reaches 15 logical wall runs, seven degree ≥3 junctions, five doors, seven windows, two columns, one beam and five room polygons and labels without reconstruction. Keep the existing benchmark thresholds and exact independent fixture digest. Check review with explicit ceiling confirmation and final validation with the existing structural and room requirements.
- The supplied office file uses the measured inch scale and excludes the demonstrated false pair. Exclude confirmed sheet/viewport/furniture geometry and deduplicate structural footprints in the reviewed region. Agree with the independent reviewer on the expected office geometry and the thresholds before scoring candidate output. Inspect actual MLightCAD annotations, fractions, fonts, block transforms and contrast at useful zoom separately from extraction.
- Equivalent real DWG and DXF controls establish per-revision conversion, layout, annotation and geometry parity on Linux and show the same derived DXF was rendered and extracted. Exercise failures, limits, cancellation and stale attempts. Audit browser assets and licenses before enabling DWG.
- Verify source replacement, selection fencing, ownership, signed access renewal, extracted/source alignment, registered compare, Konva snapping and undo/redo, immutable publication, version conflicts, SSE resume and Babylon walls, apertures and floors. Measure dense browser performance and worker time/memory. Keep baseline-only or fallback behavior visibly identified.
