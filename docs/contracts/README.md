# Scan To Design Phase 3A contracts

The public TypeScript and Zod interfaces are in [`shared/src/contracts`](../../shared/src/contracts/index.ts). The package is `@scan-design/shared@0.1.0`. Apps install it as `"@scan-design/shared": "file:../shared"` after running `npm ci` and `npm run build` in `shared`. Refresh the app’s local dependency after shared builds if the app installs a packaged copy.

| Import                                                   | Purpose                                                                                                   |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `@scan-design/shared` or `@scan-design/shared/contracts` | Wire schemas, inferred types, integrity checks, queue and repository ports, geometry and scene interfaces |
| `@scan-design/shared/fixtures`                           | Four canonical floorplan documents                                                                        |
| `@scan-design/shared/fixtures/mock-api`                  | `createMockApiHandlers` for frontend and Node tests                                                       |

The contracts use strict JSON shapes. Parse external floorplan documents with `parseFloorplanDocument(input)`. It returns a success or a typed schema or referential-integrity failure with issue paths. `floorplanDocumentSchema` checks shape. `assertFloorplanIntegrity(doc)` checks global ID uniqueness and level-local node and wall references on a typed document. Geometry validation accepts structurally intact documents such as `broken-gaps` so an editor can display and correct errors.

## HTTP and events

`apiRoutes` supplies methods, relative paths, request schemas and status-specific response schemas. The base is `/api/v1/scan-design`. IDs are project-scoped on nested routes. A resource under the wrong project returns 404. Responses use an `{ error: { code, message, details? } }` envelope on failure. Serialize dates as UTC ISO timestamps. Convert numeric query strings before applying the list query schema. Changes of editor state go through domain actions and the server transition guard. PATCH accepts the project name and property type during pre-design.

| Method and path under `/projects/:id`  | Contract                                                                                                                                                                                                                                |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /sources/presign`                | 201 with `{ sourceId, uploadUrl, headers, expiresAt }`. The browser sends a PUT with the supplied headers.                                                                                                                              |
| `POST /sources/:sourceId/complete`     | 202 with `{ jobId }` after verifying size and content and committing the immutable raw input. Repeating completion for the active upload returns the same job.                                                                          |
| `GET /sources/:sourceId`               | 200 with source metadata and short-lived signed `download` and `underlay` links where available.                                                                                                                                        |
| `GET /sources/:sourceId/layer-preview` | 200 with source ID, bounds, and at most 2,000 layer-keyed segments, polylines, and circles. `truncated` tells the UI when some geometry was omitted. DXF bounds and preview coordinates use raw drawing units and y-up.                 |
| `POST /sources/:sourceId/page`         | `{ page }` → 202 with `{ jobId }`. Page 1 is the initial raster. Select another page during PDF source review before scaling.                                                                                                           |
| `POST /sources/:sourceId/scale`        | `{ pointA, pointB, realDistanceMm }` → 201 with the first immutable version for this source and an empty calibrated level. Points use top-left raster pixels. With rotation 0, the plan position is `origin + (x * scale, -y * scale)`. |
| `POST /sources/:sourceId/normalize`    | `{ layerMap, units, options }` → 202 with `{ jobId }`. Map each inspected layer explicitly and select a wall layer. Preview suggestions only seed the picker.                                                                           |
| `POST /sources/reset`                  | 200 with the draft project and cleared current source/version/job pointers. Existing history remains available. Pending reservations and jobs lose publication eligibility.                                                             |
| `GET /jobs/:jobId`                     | 200 with job progress, attempts and the typed result or failure. This endpoint is also the SSE fallback.                                                                                                                                |
| `POST /jobs/:jobId/retry`              | `{ failedAttempt }` → 202 with the same `jobId`. Use the failed job’s `attempts`. Deduplicate by job ID and failed attempt, including delayed duplicate requests while that job remains current.                                        |
| `GET /floorplan`                       | 200 with the current immutable version and its saved review/final reports, if present.                                                                                                                                                  |
| `GET /floorplan/versions`              | 200 with `{ items }`, newest first, containing version metadata only.                                                                                                                                                                   |
| `POST /floorplan/versions`             | `{ baseVersion, document, changeNote? }` → 201 with the new immutable version or 409 `VERSION_CONFLICT` with `details.currentVersion` (a number or null).                                                                               |
| `POST /floorplan/validate`             | `{ baseVersion, stage }` → 202 with `{ jobId }`, or 200 with the previously stored `VersionValidation` for that version/stage. A completed validate job carries the same `VersionValidation`. A stale request returns 409.              |
| `POST /transitions`                    | `{ to: "model_review" \| "ready_for_design" }` → 200 if the current version has the matching passing report.                                                                                                                            |
| `GET /events`                          | `text/event-stream`. Event names are `job.progress`, `job.done`, `job.failed`, and `status.changed`. `data` is the JSON `ProjectEvent`, including its type and project ID. Reconnect by fetching current project and job state.         |

The project endpoints create (201), list (200 with `{ items, page, pageSize, total }`), get (200 with current source and job information), and patch (200). Listing uses a one-based page, defaults to 20 items, and caps page size at 100.

## Publication and validation

Verified upload goes through `source_uploaded` to `processing`. Successful inspection/rasterization lands in `source_review`. Normalization of DXF or calibration of a raster publishes a version and enters `layout_review`. Initial worker failure returns to `source_uploaded` with a current failed job. Failure in re-rasterization or normalization returns to `source_review`; the failed job supplies the error and retryability.

Generate 3D from `layout_review` only after a passing review for the current version. Review enforces blocking geometry errors and explicit ceiling height. Final validation adds typed rooms and resolved structural suggestions. A final failure enters `validation_failed`. A new version goes to model review if the project already reached it and stays in layout review otherwise. Any save clears current validation and invalidates readiness. A final pass permits the server transition from `model_review` to `ready_for_design`. Use the same validated version to build the final scene.

Project, source, floorplan and job types describe the API. The ports in [`repositories.ts`](../../shared/src/contracts/repositories.ts) define the data and side effects shared by server and worker. Sources use a staging upload key and a distinct immutable verified key so a PUT replay cannot replace the input. Use the existing queue and storage adapters with an isolated `SD_QUEUE_PREFIX`, database and object namespace in tests.

Every `JobPayload` carries job, project, and source IDs. `baseVersion: null` means no current version should exist. The validate payload carries an exact numeric base version and stage. Queue identities are `sd:inspect`, `sd:rasterize`, `sd:normalize`, and `sd:validate`. `getJobQueue(kind, prefix)` supplies the separate BullMQ name and Redis prefix. [BullMQ queue naming](https://github.com/taskforcesh/bullmq/blob/master/src/classes/queue-base.ts)

Claim and publication compare the active source, current version and active job. Publication also checks the claimed attempt, so a worker from an older attempt cannot publish. Atomically compare and write the job result, status, current pointer and related version/validation record. Persist the enqueued job identity before dispatch and make dispatch recoverable and idempotent. A stale job may record its stale failure without changing the current source, version, or project status. Keep validation reports append-only or in a separate version-bound store. Geometry/room recalculation belongs before publication of edits, and autosave returns the server’s resulting room geometry. A report is bound to the immutable version that was validated.

## Geometry and scene

Geometry contract types and defaults are in [`geometry.ts`](../../shared/src/contracts/geometry.ts). Coordinate with Agent 0 on adding public exports when the geometry and scene implementations land in their owned paths. Review and final validation use `OPENING_ABOVE_WALL` when sill plus height exceeds wall height. `OPENING_TOO_LARGE` is available for the width advisory. Structural hints carry geometry, confidence and provenance for the geometry agent to map to stable elements.

Use the plain `SceneModel` in [`scene.ts`](../../shared/src/contracts/scene.ts). It contains level IDs/indices, fit bounds, and stable per-mesh IDs for diffing. Each mesh has a prescribed display name, a pick identity and a material role. Multiple meshes can share an entity ID and display name, such as both ends of a wall, while each has a unique `meshId`. A surface’s triangles index its outer ring followed by its hole rings. Supply triangles consistently wound from the visible side and let the engine adapter handle front-face winding for its coordinate system. Boxes describe structure with centre, size and rotation about world y. The shared layer maps a plan point to `(x, elevationMm, y)` in millimetres. The Babylon adapter divides geometry and bounds by 1,000 when mapping to metres. The viewer uses metadata for picking and level entries for section filtering.

## Mock API

In a browser app, install exact `msw@3.0.8` as a dev dependency and initialize its worker script in the app’s public directory with `npx msw init public --save`. Start the worker before mounting the mock frontend.

```ts
import { setupWorker } from "msw/browser";
import { createMockApiHandlers } from "@scan-design/shared/fixtures/mock-api";

const worker = setupWorker(
  ...createMockApiHandlers({
    origin: window.location.origin,
    storage: window.sessionStorage,
  }),
);
await worker.start({ onUnhandledFrame: "bypass" });
```

Use an explicit `origin` when the mock API base points to another origin. Without `storage`, each handler set starts fresh. Passing `sessionStorage` keeps the wizard state across reloads in the same tab and resumes queued jobs. Node tests can use `setupServer` from `msw/node` and supply a test origin.

The mock uses the selected DXF fixture, defaulting to `with-columns`. It uses a fixed 640 × 480 PNG for raster underlays and a two-page PDF simulation. Its geometry subset supports tracing one four-wall rectangular room and preserves the authored room outlines for DXF fixtures. It exercises version conflicts, guards, status/events, and retry with optional `failOnce` and `jobDelayMs` settings. Actual CAD and PDF parsing, object storage, and production geometry validation belong to the worker and geometry implementations. [Fixture expectations](../../shared/fixtures/README.md)
