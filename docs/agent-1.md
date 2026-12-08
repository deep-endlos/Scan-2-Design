# Agent 1 backend handoff

## Implementation

- The Express entrypoint mounts the frozen API at `/api/v1/scan-design`. The API layer validates input, scopes nested resources to their project, serves project SSE, and invokes a single transition function. `ScanRepository` is the project service boundary for future authorization.
- Mongoose models persist projects, sources, floorplan versions, jobs and version-bound validation reports in the `sd_` collections. A per-project write lock and MongoDB transaction serialize competing writes and atomically commit immutable versions, job publication and status. Project version numbers continue increasing after reset so history keeps the unique `{ projectId, version }` index.
- The upload flow reserves a staging key, checks actual size and a bounded signature, computes SHA-256, and writes verified bytes to an immutable content-addressed key. The API removes verified and rejected staging objects when it handles completion. Staging keys replayed or abandoned before completion can be covered by an expiry rule on the dedicated `<prefix>/staging/` storage namespace.
- The MongoDB job row is a persisted outbox. The API periodically reconciles active jobs with BullMQ. Queue jobs use the frozen names and a transport ID of `<jobId>-<generation>` so a dispatch replay is safe and an explicit retry keeps its API job ID. Redis pub/sub carries project events after transaction commit. SSE reconnects use the current status and job endpoints.
- Raster calibration accepts top-left pixel coordinates and creates an empty millimetre level. The stored underlay origin is `(0, 0)`, with zero rotation and opacity 0.5. Edits preserve the calibration and rebuild room geometry on the server. Review and final reports apply to an exact immutable version.

## Worker integration

Agent 2 and Agent 5 can construct `ScanRepository` with `createMongoDatabase` and `createRedisEvents`, and use `createS3Storage` for the shared object storage port. Pass the same MongoDB URI, Redis prefix and object prefix to the API and the worker. Use `getJobQueue(kind, prefix)` from the frozen package to construct each BullMQ worker. Worker Redis connections use `maxRetriesPerRequest: null`. Parse the queue payload with `jobPayloadSchema`. Pass the numeric final component of the BullMQ job ID as the expected attempt to `claimJob(payload, expectedAttempt)`. A null claim means the job is stale or already claimed.

Publish progress and typed results through the claimed attempt. The repository checks project, source, base version, current job and execution attempt before committing. The API completes lightweight upload verification before queueing `dxf-inspect`, `image-inspect`, or `pdf-rasterize` for the first page. Worker-derived objects should use attempt-specific keys within the shared object namespace so a late worker cannot replace a raster published by another attempt.

The production edit adapter expects `detectRooms` and `suggestStructural` from a public `@scan-design/shared/geometry` export. Agent 0 owns that export. The API returns `NOT_IMPLEMENTED` on edits that require geometry until the export lands. The fixture integration suite injects the corresponding adapter functions. Real DXF/PDF processing, image decoding, and geometry validation can be exercised after the worker and geometry branches are integrated.

## Package choices

- Express 5, Mongoose 9, BullMQ 6, ioredis 6, Zod 4 and the AWS SDK v3 implement the HTTP, data, queue, contract and storage requirements. Both SDK packages use Apache-2.0. The other runtime plumbing packages use MIT.
- The backend manifest pre-pins `dxf-parser@1.1.2` (MIT), `pdfjs-dist@6.5.438` (Apache-2.0) and `@napi-rs/canvas@1.2.1` (MIT) for Agent 2. PDF.js supports the backend's Node range and depends optionally on the native canvas package. Confirm the processor imports and native adapter on the integration branch.
- Vitest and Supertest cover transitions and the HTTP contract. TypeScript, ESLint and Prettier use independent backend configuration.

## Verification commands

Run the shared package build before installing the backend. Use the infrastructure guide to create the bucket and run the integration suite.

```powershell
npm --prefix backend run typecheck
npm --prefix backend run lint
npm --prefix backend test
npm --prefix backend run test:infra
npm --prefix backend run build
```

The backend passed TypeScript, ESLint, the production build, 7 transition tests and 7 integration tests. The frozen shared package passed 21 contract and fixture tests. The built API returned HTTP 200 on a temporary loopback port. The integration suite verified the named Compose services through actual MongoDB transactions, BullMQ, Redis SSE delivery, RustFS signed PUT/GET and object deletion. Its processors return fixture results. [Infrastructure and test namespaces](deployment/INFRASTRUCTURE.md)
