# Final CAD integration report

December 11, 2026

## Branch and application

- Primary worktree `C:/Users/marke/Workspace/S2D/scan-to-design` on `integration/scan-to-design-unified`.
- Deployed application commit `7a11abcbc9ccce8d24191d8ba7dfe80f94815bbb`. The commit was pushed and its SHA was verified on `origin`. The report and browser test adjustments are published on the same branch.
- [Scan To Design](http://localhost:8080/scan-design) and the readiness endpoint returned HTTP 200. An existing project also returned HTTP 200 after the restart.

## Integrated workflow

- The accepted Step 1 baseline brings the app shell, Phase 3A upload and assisted tracing, CAD V2 compatibility, CAD V3 normalization and publication, MLightCAD source viewing, Konva editing, Babylon 3D and the Design Studio handoff into one branch.
- The V3.4 worker runs Step 1 first. An ambiguous role or wall coverage below 60% of a recognized plan can enter Candidate D. Reliable named layers contribute alongside geometric evidence. Competing plans use the existing single-floor region confirmation. Users can decline an assisted draft and return to the layer picker while retaining earlier versions and extraction evidence.
- Terminal-gap doors require evidence of the closed axis. A transverse wall split preserves all existing openings and rejects the continuation if it cannot reassign them. The trace retains gap lineage and verified source references. Spanish room terms use accent folding and exclude ambiguous standalone labels.
- The fallback excludes unsupported site geometry and surfaces demoted furniture and casework as review suggestions. It preserves recognized window spans as fitted openings or unresolved gaps. Assisted walls carry geometry provenance. The editor lists every blocking open-room-loop correction and the existing validation gates control 3D and Design Studio.

## Verification

| Check | Result |
| --- | --- |
| Compose builds and frontend type checks | Frontend, API and worker built. Frontend type checks passed. |
| Shared contracts and geometry | 86 suite tests and 2 property tests passed. |
| Python engine | 159 passed with real fixture and TypeScript wire checks enabled. |
| Backend, worker and persistence | 43 backend tests, 2 worker fault tests and 11 publication and MongoDB tests passed. |
| Konva editor | 10 unit tests passed. |
| LibreDWG | 10 isolated conversion, sandbox, provenance and rejection tests passed, including generated AC1032. Direct DWG upload remains disabled under the existing qualification gate. |
| Live browser | 8 CAD checks and 3 real-drawing validation rechecks passed. PNG signed underlay renewal and PNG and PDF assisted tracing reached Design Studio. |

| Live drawing | Extraction and 2D editor | Save and reload | Babylon 3D | Design Studio |
| --- | --- | --- | --- | --- |
| Rectangle | Step 1. MLightCAD and Konva verified. | Passed | Reached | Reached |
| Residential house | Step 1. MLightCAD and Konva verified. | Passed | Reached | Reached |
| Office 704 | Step 1. MLightCAD and Konva verified. | Passed | Blocked by open room loops and unresolved structure | Pending validation |
| Spanish apartment | Step 1 after region confirmation. MLightCAD and Konva verified. | Passed | Blocked by open room loops | Pending validation |
| Complex residential development drawing | Geometry-first assisted draft after region confirmation. MLightCAD and Konva verified. | Passed | Blocked by open room loops | Pending validation |

The assisted draft rejection test returned to layer review and verified that the original trace remained accessible. Recognition still needs corrections on complex plans. Some unsupported drawings remain in drawing review, and recognized glazing can require manual opening repair. Architectural accuracy and the five-minute and ten-correction targets were outside this smoke measurement.

## Workspace and local services

The physical S2D listing was checked with hidden entries included. Eight obsolete directories were removed from S2D. The six former worktree shells contained only empty folders and npm directory junctions. The junctions were removed individually with their targets preserved. The independent review and Step 1 local evidence were relocated under `handoff/final-cad-integration-recovery/physical-workspace-archive`. SHA-256 verification matched all 380 independent review files and all 145 Step 1 local files. The previously archived benchmark results remain in the same recovery area. The inspected directories contained no nested repositories. Relevant implementation history is reachable from the unified branch, and the experiment branch and working-copy stash remain available.

The verified top-level listing contains `scan-to-design`, `cad-dataset-intake`, `cad-dataset-private`, `cad-v3-datasets`, `handoff`, `cad-v3-datasets.zip`, and the empty `sd-cad-experiment` directory. Only `scan-to-design` is registered as a Git worktree. Stale worktree metadata was pruned.

Windows is holding the last empty directory through the VS Code window titled **FINAL_CAD_INTEGRATION_REPORT.md - sd-cad-experiment - Visual Studio Code**. Confirmed open working-directory handles belong to VS Code PIDs 7224, 7728, 13488 and 17748, the Codex Node child PID 16088, and the integrated PowerShell PID 18224. To release them without affecting Scan To Design, save and close that VS Code window and its integrated terminal, then reopen `scan-to-design` directly. The empty directory can then be removed nonrecursively from a separate shell. The physical cleanup remains pending until the directory is gone.

The Compose configuration and running stack were left untouched during this cleanup. The latest probe found a listener at `127.0.0.1:8080`, but both HTTP probes timed out and Docker Desktop returned HTTP 500 to the read-only container status query. The table records the last verified healthy deployment.

| Container in `sd-cad-local` | Final state |
| --- | --- |
| `sd-cad-local-frontend-1` | Healthy at `127.0.0.1:8080` |
| `sd-cad-local-api-1` | Healthy |
| `sd-cad-local-worker-1` | Healthy |
| `sd-cad-local-mongo-1` | Healthy |
| `sd-cad-local-redis-1` | Healthy |
| `sd-cad-local-rustfs-1` | Healthy |
| `sd-cad-local-storage-init-1` | Completed successfully |

The 8082 and 8083 experiment containers and networks were removed. All eight experiment volumes remain, along with the primary MongoDB, Redis and RustFS volumes. The main branch remains at `2701634a`.

Start the application from the primary worktree using the existing `.env.compose`.

```powershell
Set-Location 'C:/Users/marke/Workspace/S2D/scan-to-design'
docker compose -p sd-cad-local --env-file .env.compose -f compose.yaml -f compose.desktop.yaml up -d --build --wait
```
