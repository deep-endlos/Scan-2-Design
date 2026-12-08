# Final integration report

**7 December 2026 · Phase 3A local baseline**

The dedicated final branch includes the reviewed backend, source processing, geometry, editor, 3D viewer and Agent 6 application shell. The Docker deployment passed cold startup and a controlled restart. Chrome completed the 6000 × 4000 mm DXF workflow and assisted PNG and multi-page PDF workflows with the real production processes. The original independent regressions passed. Complex architectural extraction remains a separate acceptance gate.

## Git integration

| Ref or milestone | Exact commit |
| --- | --- |
| `main` | `4f4f92a9afe8e4a321f9cab5a273d648d189fbf7` |
| `feat/foundation` | `66b167558f2f89508b1879fd7fcdef3f034d5304` |
| `feat/backend` | `eb7ba8d7701c437761efc9f929b1631c088f1fd7` |
| `feat/processing` | `6862f31c75c9cda31ec04db2cecdc70849999e9e` |
| `feat/editor2d` | `019995f38d4af43fddcfd67d0bcd6990516e89dd` |
| `feat/geometry` | `aa194ad832429d20873a5bf742bda59b51f22457` |
| `feat/viewer3d` | `4bb2a903854a7be1da0a4347d1dc4e783dc5112f` |
| `integration/post-review` | `d19e939a509cca5d46352c27c9fd1a12ff3f3345` |
| Agent 6 shell implementation | `cf27ca2daab55a7349418037059ec77d2c029d54` |
| `feat/app-shell` handoff | `00dc94d7c4141f6c48bdae02e1ba8c9f5c533951` |
| **Final integration implementation** | **`92aebe5d36086f94e0106bfe5ca16888e07bb75c`** |

Both `main` and `integration/post-review` were ancestors of the Agent 6 tip. The final branch `integration/final-phase-3a` starts from that tip and includes the implementation commit above followed by this evidence commit. No merge or conflict resolution was necessary. The independent npm manifests, exact lockfiles and `file:../shared` dependency were verified on Windows and in the Linux build stages. The original branches, uncommitted changes and review evidence remain in their existing worktrees. [Previous integration report](INTEGRATION_REPORT.md) · [Correction report](CORRECTION_REPORT.md) · [Agent 6 handoff](AGENT_6_REPORT.md)

## Deployment architecture

| Compose service | Deployment role |
| --- | --- |
| `frontend` | Nginx 1.28.3 Alpine serves the React/Vite build and proxies REST, SSE and signed object requests. Default host publication `127.0.0.1:8080`. |
| `api` | Compiled Express on Node 24.22.3 Bookworm Slim with guarded transitions, immutable floorplan versions, signed object URLs and project events. |
| `worker` | Compiled Node 24.22.3 process consuming BullMQ source and validation jobs with persisted delivery generations. |
| `mongo` | MongoDB 8.0.32 Noble with an authenticated `sd-rs` replica set, transaction support and persistent data and configuration volumes. |
| `redis` | Redis 8.4.6 Alpine with AOF, authenticated ping and persistent queue storage. |
| `rustfs` | RustFS 1.0.7 with immutable verified sources and derived assets in a named volume. |
| `storage-init` | One-shot compiled Node process that verifies or creates the configured bucket before the worker starts. |

The frontend gateway is the only published service. Compose uses internal networking for storage, queues and API traffic. The applications run with no user authentication and are suitable for trusted local access. The existing infrastructure-only configuration remains available for host development. [Docker configuration](../../../compose.yaml) · [Environment and service details](../../deployment/INFRASTRUCTURE.md)

After configuring `.env` using `.env.compose.example`, start and check the stack from the final worktree.

```powershell
docker compose up -d --build --wait
docker compose ps --all
curl.exe -f http://127.0.0.1:8080/health/ready
```

Open [Scan To Design](http://127.0.0.1:8080/scan-design). Use `docker compose stop` for a controlled stop and `docker compose up -d --wait` to resume. `docker compose down` removes the project containers and networks and retains named volumes. [Startup and verification commands](../../../README.md)

## Verification executed

| Check | Observed result |
| --- | --- |
| Reproducible installs and builds | `npm ci` for all three projects passed on Node 24.22.3. Shared, backend and frontend production builds passed. Linux Compose builds resolved the locked dependencies and compiled the same packages. Both Vite component harness builds passed. Vite emitted its large-chunk advisory for the editor and Babylon bundles. |
| Types, lint and format | All three strict TypeScript checks and ESLint runs passed. Shared Prettier passed. |
| Shared and frontend unit tests | 54 shared unit cases, two shared geometry properties, and nine editor unit tests passed. |
| Backend and independent regressions | 28 standard backend tests and all seven independent review tests passed. The independent regression file still matched blob `8a3f8341bee6f25a071db2bdf9f6b44e5067bc53`. |
| Live backend integration | Seven fixture-processor API tests passed with real MongoDB, Redis/BullMQ and RustFS. The separate compiled process smoke completed DXF, PNG and multi-page PDF using the production workers. It checked version conflicts, room identity, stale dispatch generations and scoped RustFS reclamation. |
| Validation worker checks | Seven passed, including the BullMQ transport case against actual Redis with an isolated queue prefix. |
| Browser components | Five editor and seven Babylon Chrome tests passed, including the three checked-in Windows screenshot comparisons, stable picking and disposal. |
| Host product Chrome | Six passed with compiled processes, isolated database and queue namespaces, and a dedicated RustFS test bucket. This included intentional worker-read failure and retry, SSE reconnect, upload cancellation and resume, source reset, dashboard resume, autosave undo/redo and concurrent-save recovery. The existing host app on port 5173 stayed running. The suite used port 5174 and a separate RustFS test service for its CORS policy. |
| Deployed Chrome and restart | Five passed across four tests before restart and one after restart. [Smoke runner](../../../scripts/compose-smoke.mjs) · [Browser assertions](../../../frontend/e2e/product.spec.ts) |

### Deployed browser and connectivity evidence

- The isolated run used Docker Desktop 4.76.0, Engine 29.5.2 and Compose 5.1.4, project `sd-smoke-fb134a7b2739`, and loopback port `30575`. The smoke verified all six long-running services were healthy, the initializer exited with code 0, and the gateway was the only published listener. Gateway readiness returned HTTP 200, and an unsigned object request returned HTTP 403.
- The generated rectangle exercised upload, layer preview, units confirmation, normalization, 2D review, 2700 mm ceiling confirmation, room assignment, 3D and final validation. It produced four walls, one enclosed room and the expected extents. The browser test observed the SSE connection and a real `job.done` event through the gateway. Refresh resumed source review and the Design Studio handoff at the correct points.
- The deployed multi-room DXF exercised structural confirmation, validation issue navigation and readiness invalidation after a later save. PNG exercised signed preview renewal and calibrated manual tracing. The PDF run selected and rasterized a second page before tracing and validating its layout. Chrome checked for unexpected errors on these paths.
- Compose delivered termination signals and the application logs recorded `api.stopped` and `worker.stopped`. The same containers restarted from the same volumes. The bucket initializer exited successfully again. A fresh browser reopened the existing `ready_for_design` project, found the original passing final-report version `337ebad4-5066-4972-a74a-b52d6bddd4f6`, and fetched the original DXF bytes through a new signed URL. Redis returned the value written before the restart.
- The local evidence is under `frontend/test-results/compose/sd-smoke-fb134a7b2739/`. The directory contains `before.json`, `after.json`, `checkpoint.json` and `compose.log`. The isolated smoke and host-browser test containers were removed after verification. Their volumes and unrelated services were preserved.

## Known limits and remaining checks

- **Documented CAD limitations.** Architectural wall-face pairing can leave disconnected endpoints and incomplete or misattached openings. Line-based windows, CAD annotations, semantic room labels, near-white preview contrast, mixed-role layers and model-space floor separation need dedicated cases. DWG remains unsupported and raster import is assisted. Manual editing and the validation gates remain in use. [CAD improvement backlog](../../architecture/cad-v2/CAD_IMPROVEMENT_BACKLOG.md)
- **Fixtures unavailable.** The two-bedroom manual CAD source and anonymized architectural DXFs were unavailable in the project worktrees and review artifacts. Existing synthetic DXF and geometry fixtures remain. No architectural accuracy results or expected geometries were inferred from those fixtures.
- **Checks not run.** Abrupt worker loss or draining a deliberately active job during shutdown, long-running retention, representative-hardware benchmarks, and a fresh Lighthouse audit were outside this run. The existing Agent 6 report records its prior accessibility audit. The deployed smoke covered a controlled idle restart and immediate persistence. The process smoke covered reclamation with an advanced clock. [Agent 6 evidence](AGENT_6_REPORT.md)
- **Assumptions.** The Compose deployment is for a single trusted local machine running Linux containers, with the default same-origin IPv4 loopback gateway. Existing external MongoDB deployments must provide transaction support. The published browser URL and `CORS_ORIGIN` must match the active configuration. [Implementation assumptions](../../sd/ASSUMPTIONS.md)

## Files changed

| Area | Paths |
| --- | --- |
| Compose and image builds | `compose.yaml`, `docker-compose.infra.yml`, `.dockerignore`, `.env.compose.example`, `deploy/backend.Dockerfile`, `deploy/frontend.Dockerfile`, `deploy/nginx.conf.template` |
| API and worker operations | `backend/src/api/app.ts`, `backend/src/config.ts`, `backend/src/index.ts`, `backend/src/storage/s3.ts`, `backend/src/worker/index.ts`, `backend/src/worker/main.ts` |
| Verification | `scripts/compose-smoke.mjs`, `frontend/e2e/playwright.config.ts`, `frontend/e2e/product.spec.ts`, `.gitignore` |
| Documentation | `README.md`, `frontend/README.md`, `docs/deployment/INFRASTRUCTURE.md`, `docs/sd/ENV.md`, `docs/sd/ASSUMPTIONS.md`, `docs/architecture/CAD_PROCESSING.md`, `docs/architecture/cad-v2/CAD_IMPROVEMENT_BACKLOG.md`, `docs/reports/phase-3a/FINAL_INTEGRATION_REPORT.md` |

## Recommended next steps

1. Obtain the manually repaired house drawing and at least two de-identified architectural samples. Record independent expected wall, opening and room geometry and run the backlog reproductions against this baseline.
2. Start the CAD phase with double-line wall continuity, door candidate matching and line-based windows. Keep annotation and multiple-floor work behind source-level contracts and user review.
3. Exercise an in-flight worker loss/recovery drill and measure dense-plan performance before claiming broader operational readiness.
