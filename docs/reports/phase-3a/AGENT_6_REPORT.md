# Agent 6 — Phase 3A application shell

**Verdict — READY FOR FINAL INTEGRATION WITH DOCUMENTED ACCEPTANCE LIMITATIONS**

The standalone application now runs at `/scan-design`. It connects the existing Express API, production worker, MongoDB, Redis/BullMQ, RustFS, React-Konva editor, shared geometry and Babylon.js viewer. The synthetic DXF, PNG and multi-page PDF flows reached the Design Studio placeholder in Chromium. Architecture, accuracy and operational checks that need additional evidence remain open.

## Implementation and delivery

| Area | Delivered |
| --- | --- |
| Dashboard and routing | Create, list, rename, open and resume projects. The dashboard presents persisted status, updated time and a thumbnail drawn from current saved wall geometry when available. |
| Upload and source processing | File selection and drag-and-drop, validated signed RustFS PUT, measured upload progress, client cancellation, interrupted completion recovery, persisted job progress, retry and confirmed source reset. |
| Source review | DXF units, layer roles and vector preview from inspection. Normalization uses the production worker and exposes its extraction summary. The raster path supports PNG, JPEG and PDF, signed previews, PDF page selection, calibration and manual tracing. |
| Layout | React-Konva editing with the shared room and structural derivation, ceiling confirmation, structural decisions, room types, undo/redo and review issue navigation. |
| Model and validation | Shared scene generation from the saved canonical version, Babylon picking linked to the editor, version-bound review and final validation and guarded server transitions. |
| Design Studio | A placeholder with the saved model and passing final report for the exact version confirmed ready by the API. Editing and saving the model returns the project to model review. |

The application shell lives under `frontend/src/api`, `src/flow`, `src/pages` and `src/state`. `frontend/e2e` runs the compiled services and product checks. [Startup guide](../../../frontend/README.md) · [Integration handoff](../../agent-6.md)

## Run the application

Use Node 24.22.3 or another version supported by the package manifests. Supply the active loopback MongoDB replica-set, Redis and RustFS settings through the ignored root `.env`. Give the deployment its own database, queue prefix and object prefix. Configure the RustFS browser endpoint and CORS for uploads and signed previews. The existing services were reused, and the worktree's ignored local configuration uses its own app-shell namespaces. [Infrastructure](../../deployment/INFRASTRUCTURE.md) · [Service environment](../../sd/ENV.md)

```powershell
npm --prefix shared ci
npm --prefix shared run build
npm --prefix backend ci
npm --prefix frontend ci
npm --prefix backend run build
```

Run `npm --prefix backend run infra:init` if the configured bucket needs initialization. Start each process in a separate terminal.

```powershell
npm --prefix backend start
npm --prefix backend run start:worker
npm --prefix frontend run dev
```

Open [the local project dashboard](http://127.0.0.1:5173/scan-design). For the compiled frontend, run `npm --prefix frontend run build` and `npm --prefix frontend run preview -- --port 5173`. Vite's default upstream is the local API on port 4100. The README covers overrides, Chrome and Lighthouse setup, and all browser test commands.

## Versioning and project recovery

Autosave debounces and serializes writes using the last acknowledged base version. An older reply advances the base while the latest local document stays visible. When the reply acknowledges the current draft, the editor receives the exact emitted draft object together with the canonical response and preserves its undo and redo history. The server derives and publishes geometry using the existing API.

An HTTP 409 stops autosave, fetches the current version, and leaves the unsaved document available to download. The user can then explicitly load the server version and reapply any changes using the JSON backup as a reference. Source replacement resets editor history and selection. Browser navigation warns when edits are unsaved.

SSE notifications prompt a persisted-state refresh. Reconnect and a polling fallback recover the current project, job and version without applying an event payload as state. A signed upload that finished its PUT can resume API completion from the pending source ID in session storage. Validation, model transitions and Design Studio wait for the authoritative current version.

## Targeted editor corrections

- **Aligned node moves.** The independent probe was copied into the editor suite with its original assertions and reproduced the rejection before the fix. The node-move guard now evaluates both directly connected and alignment-affected walls with the shared endpoint alignment. The regression test accepts the 3 mm valid move, rejects direct and adjacent moves that displace an opening outside a wall, and checks that walls and opening stations survive an accepted move. The original independent review suite retains blob `8a3f8341bee6f25a071db2bdf9f6b44e5067bc53`.
- **Tracing viewport.** The first PNG and PDF browser runs showed a 22.5 CSS-pixel canvas shift when the live length caption appeared, which left gaps between walls. The caption now shares a reserved row with the endpoint instructions. The editor browser regression checks the viewport position while the caption appears. Product acceptance also checks that four browser-traced walls close one room and reach final validation.

## Verification results

| Check | Result |
| --- | --- |
| Clean lockfile installs | Shared, backend and frontend passed on Node 24.22.3. |
| Production build and strict TypeScript | Shared, compiled backend and Vite frontend passed. The editor and viewer harness builds also passed. Vite reported its large-chunk warning for the editor and Babylon code. |
| ESLint and formatting | Shared, backend and frontend ESLint passed. Shared Prettier passed. |
| Shared unit and property tests | 54 unit tests and two property checks passed. |
| Backend tests | 28 standard tests, seven unchanged independent regressions and seven infrastructure tests passed. |
| Validation worker | Seven checks passed, including the BullMQ check against the existing Redis service. |
| Production API and worker smoke | DXF, PNG and multi-page PDF reached `ready_for_design`. Version races, room identity, stale delivery generations and scoped RustFS reclamation passed. |
| Editor | Nine unit tests and five Chromium component tests passed. |
| Viewer | Seven Chromium component tests passed, including the three screenshots, picking, disposal and 60-wall plan. |
| Product Chromium | Six cases passed against compiled production processes and real MongoDB, Redis/BullMQ and RustFS. |
| Lighthouse accessibility | Dashboard **100/100** and upload **100/100**, with Lighthouse 13.7.0 on the loaded mobile-width states. The required score was 90. |

The product browser suite completed DXF extraction and structural review, a signed PNG calibration and manual trace, and PDF page change, calibration and manual trace through saved versions, 3D and Design Studio. It also covered JPEG upload and inspection, project rename and dashboard resume, refresh, SSE interruption and reconnect, browser upload cancellation and completion recovery, an actual worker failure and retry, guarded reset, signed URL renewal, undo/redo, delayed acknowledgement, conflict backup, validation issue navigation, 3D-to-2D selection and readiness invalidation. The normal-path browser checks reported no unexpected console errors or failed requests. The tests deliberately injected a connection failure, a temporary worker-only RustFS read failure and a concurrent save conflict in the recovery cases.

## Decisions and open acceptance gates

- Dashboard thumbnails use current saved geometry because the frozen API has no signed thumbnail read endpoint. Layout editing keeps one canonical document and supports the existing level-aware contracts. The Phase 3A UI operates on one source floor.
- The product uses a local Vite proxy by default and shares the frozen API contracts and existing pinned runtime dependencies. The suite uses Chrome and runs Lighthouse as an optional local verification tool.
- Final validation uses append-only reports bound to the submitted version. Optional validation-triggered room-version publication remains deferred.
- Two or three anonymized architectural DXFs and their parser-produced goldens are still needed. Architectural extraction accuracy remains unmeasured.
- Representative hardware performance, dense architectural plans, long-running storage retention, the worker process-loss drill and independent signal-driven graceful worker shutdown remain open. The 60-wall component checks and scoped cleanup smoke cover their narrower scenarios.

## Final integration handoff

Use branch `feat/app-shell`. The final implementation commit is `cf27ca2daab55a7349418037059ec77d2c029d54`. The subsequent handoff commit contains this report and startup documentation.

| Commit | Scope |
| --- | --- |
| `fd82648687666ac6411db11aacdb3b520cf080b5` | Aligned node-move correction and regression. |
| `d4c855c80ccb8d9898df9eca49a923c2fefab618` | Stable tracing viewport and browser regression. |
| `cf27ca2daab55a7349418037059ec77d2c029d54` | Product shell, integration and production-service browser suite. |

The starting commit was `d19e939a509cca5d46352c27c9fd1a12ff3f3345`. The supplied `AGENT_PROMPTS.md`, `REVIEW_REPORT.md` and `VERIFICATION_REPORT.md` are preserved as worktree reference changes. Rerun the startup, production browser and Lighthouse commands from the final integration checkout. Track architectural fixtures and the operational gates before declaring Phase 3A fully accepted.
