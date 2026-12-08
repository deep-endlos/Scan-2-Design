# Scan To Design Phase 3A integration

**Verdict** The corrected component integration is ready for Agent 6 to build on. Hold the Phase 3A product merge until the application shell, architectural DXF fixtures and end-to-end acceptance pass. All applicable critical and high-priority review assertions passed in the combined tree. The findings and individual evidence are in [CORRECTION_REPORT.md](CORRECTION_REPORT.md).

## Git integration

Branch `integration/post-review` starts from `main` at `4f4f92a9afe8e4a321f9cab5a273d648d189fbf7`, which already contains foundation `66b167558f2f89508b1879fd7fcdef3f034d5304`. Each reviewed tip matched the hash in `REVIEW_REPORT.md`. Git merged all five commits in order without conflicts or manual conflict resolutions.

| Order | Original branch | Reviewed commit | Integration merge |
| --- | --- | --- | --- |
| 1 | `feat/geometry` | `aa194ad832429d20873a5bf742bda59b51f22457` | `d9d2e3c5cee932b08e31eef64f398174b8a9695d` |
| 2 | `feat/backend` | `eb7ba8d7701c437761efc9f929b1631c088f1fd7` | `b6b232bd7615574841e5d2fc62f2c3576cc0f52f` |
| 3 | `feat/processing` | `6862f31c75c9cda31ec04db2cecdc70849999e9e` | `f43484f210122d9205cb624549e73c5a631eeb72` |
| 4 | `feat/editor2d` | `019995f38d4af43fddcfd67d0bcd6990516e89dd` | `72b5e0fa8b96961458cce2621359acc27e43b41d` |
| 5 | `feat/viewer3d` | `4bb2a903854a7be1da0a4347d1dc4e783dc5112f` | `493540f69ee8b2f720f055d163a04c319c37588a` |

The original worktrees, feature branches and `.review-audit/` were preserved. The checked-in adversarial test is a byte-for-byte copy of the corresponding independent test at the time it was copied. The original live harness records the historical failure, including the expected HTTP 501. The production smoke test reuses its positive controls and stale-replay assertions against compiled API and worker processes. The earlier fixture-based infrastructure suite runs separately.

## Dependency and build changes

- `@scan-design/shared` now exports `./geometry` and `./scene` alongside the existing contracts and fixtures. Runtime additions are `earcut@3.2.4` (ISC, triangulation) and `clipper2-ts@3.0.0` (BSL-1.0, fixed-precision polygon clipping). `fast-check@4.11.0` (MIT) runs the two property checks as part of the standard shared test command. [Earcut](https://github.com/mapbox/earcut/releases/tag/v3.2.4) · [Clipper2 TypeScript port](https://github.com/countertype/clipper2-ts) · [fast-check](https://www.npmjs.com/package/fast-check)
- The backend retains the reviewed runtime dependency versions and the NodeNext strict compiler settings. The DXF adapter uses the published CommonJS constructor from Node and checks parser data shapes before indexing.
- The frontend package and lockfile install the component harnesses. React and React DOM `19.3.1`, Konva `10.12.0` and React-Konva `19.3.2` use MIT licenses. Babylon.js `9.38.1` uses Apache-2.0. Vite, TypeScript, Vitest, Playwright and type packages are pinned in the manifest. The viewer and editor consume the installed shared package. [React](https://github.com/facebook/react) · [React-Konva](https://github.com/konvajs/react-konva) · [Babylon.js](https://github.com/BabylonJS/Babylon.js)

## Verification on Windows

| Area | Result |
| --- | --- |
| Dependencies | Clean `npm ci` for shared, backend and frontend with Node 24.22.3. The existing npm cache supplied the registry tarballs in the restricted environment. |
| Build, types and lint | Shared and backend builds, all three strict type checks, ESLint across shared/backend and frontend source, and shared Prettier passed. Vite's editor bundle was 199.78 kB gzip. The viewer harness was 570.62 kB gzip of JavaScript, including its React bootstrap. Vite emitted the editor's standard large-chunk notice. |
| Automated tests | 54 shared unit tests, two properties with 250 generated cases each, 28 standard backend tests, all seven original adversarial assertions, seven validation-worker checks and six editor unit tests passed. |
| MongoDB, Redis and RustFS | All seven infrastructure tests passed against the existing healthy Docker services. The production smoke independently booted the API and worker with server-generated namespaces. Synthetic DXF, PNG trace and PDF page change plus trace reached `ready_for_design`. The run covered version conflicts, overlap identity, persisted beam depth, both queue generations, exact-version validation and scoped reclamation. |
| Chromium | Five editor and seven viewer Playwright cases passed, including the save acknowledgement, the 60-wall controls and all three existing 3D snapshots. Vite servers were launched independently for the Windows harness run so Playwright did not have to terminate their process trees. |

## Run the local production processes

Populate the ignored root `.env` with the active local MongoDB replica set, Redis and RustFS settings. Use one database, queue prefix and object prefix per deployment. The API binds to `127.0.0.1`. Configure the RustFS browser endpoint and the CORS origins for direct PUT and GET requests. [Environment variables](../../sd/ENV.md) · [Infrastructure](../../deployment/INFRASTRUCTURE.md)

```powershell
npm --prefix shared ci
npm --prefix shared run build
npm --prefix backend ci
npm --prefix frontend ci
npm --prefix backend run build
npm --prefix backend run infra:init
```

Start `npm --prefix backend start` and `npm --prefix backend run start:worker` in separate terminals. Readiness is reported by `api.listening` and `worker.ready`. Use Ctrl+C in each terminal or send SIGTERM through the process supervisor. The worker stops its sweep timer, drains consumers and closes Redis, MongoDB and S3 clients. The Windows smoke uses forced child termination to tear down its isolated processes. A separate Node-process check invoked the worker's registered shutdown handler and verified a clean exit.

```powershell
npm --prefix backend test
npm --prefix backend run test:review
npm --prefix backend run test:infra
npm --prefix backend run test:production
npm --prefix frontend run test:editor
npm --prefix frontend run test:viewer
```

Set `SD_EDITOR_BROWSER_EXECUTABLE` to the Chrome executable on hosts without Playwright Chromium. `SD_EDITOR_STORIES_URL` and `SD_VIEWER_URL` let the harnesses use already running Vite servers. The production smoke generates isolated storage, database and queue namespaces and keeps evidence in those namespaces. Supply the environment through the root `.env` or through process variables.

## Agent 6 handoff

1. Extend the pinned frontend package with the Vite application entrypoint, dashboard and routes. Resume the wizard from the current project, source, job, floorplan version and validation records. Recover SSE after disconnect by refetching project, job and version state. Route an inspected file through `source_review` before layout editing. Surface real progress, cancellation, retry and guarded source reset through the frozen API.
2. Connect `DxfLayerPicker` to the inspection units, roles and preview and dispatch normalization. Connect `RasterCalibration` to the signed underlay, PDF page selection and pixel-to-millimetre calibration endpoint. Refresh expired signed URLs. Remount review forms when the source or raster page changes.
3. Use `PlanEditor` with the shared `detectRooms` and `suggestStructural` implementations. Keep the latest local draft visible and serialize autosaves using the last acknowledged `baseVersion`. When accepting the current draft's server response, pass the canonical `document` and its exact emitted draft object as `acknowledgedDraft` in the same render. A cloned local echo can retain history. For an older acknowledgement, update the save base and keep the newer local draft. On 409, fetch the current version and present conflict recovery. When accepting an external replacement, omit the acknowledgement. Key the editor by project and source so a source replacement resets history and selection. [Editor contract](../../../frontend/src/editor2d/PlanEditor.tsx)
4. Build the `SceneModel` from the exact saved, version-bound floorplan using `@scan-design/shared/scene`. Bridge 2D selection and validation issue references to the viewer's stable pick metadata. Run and refetch review and final reports for the intended version before requesting guarded transitions. Treat an edit as invalidating readiness. Display the saved validated model in the Design Studio placeholder.
5. Run the real browser paths for DXF and PNG/PDF, covering cancellation, retry, page change, conflicts, source reset, resume after refresh, issue navigation and final readiness. Run the dashboard and upload accessibility gate and inspect browser errors. Add two or three anonymized architectural DXFs and parser-produced goldens with mixed walls, openings and nested blocks. Measure the interactive 3D path on representative hardware and dense plans where geometry convergence and latency are uncertain.

## Scope decisions and remaining acceptance

- Optional validation-triggered room-version publication remains deferred. The production geometry publication paths are normalization and edits. Validation persists reports against the submitted immutable version.
- Actual architectural accuracy, product browser acceptance, long-running retention and a process-loss recovery drill remain open. The synthetic and component checks do not cover those gates.
- Final implementation commit `2e3705464e458d40ddbbe488d9e8fd35a60f2c56`. The subsequent documentation commit records these results without changing that code, and the final handoff supplies the branch tip.
