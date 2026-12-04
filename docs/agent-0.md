# Agent 0 foundation

## Integration assumptions

- The shared package is the private ESM package `@scan-design/shared@0.1.0`. Build it before installing the local file dependency in either app. Node 24 LTS is the verified runtime. The package also accepts Node 22.13 and newer Node 22 releases under its engine range.
- Project and resource IDs are strings on the wire. MongoDB adapters can map their own `_id` values to those strings. Floorplan entity IDs are unique across a document and their references are local to a level. ID prefixes are a generation convention.
- Project listing uses one-based `page` and `pageSize`. Source metadata reports PDF pages one-based. Raster calibration uses top-left pixel coordinates and produces a floorplan underlay whose origin is the plan location of the top-left pixel.
- Version numbers increase per project across source resets. A replacement source starts a new lineage with a fresh version and no parent. The first version on a new project is version 1. Review and final reports are separate, version-bound records.
- Upload, retry and publication semantics, the exact HTTP payloads and project states, and worker/editor/viewer handoffs are frozen in the [contract reference](contracts/README.md).
- TypeScript 7.0.2 was the latest stable release at verification. TypeScript 6.0.3 was pinned because the current stable TypeScript ESLint peer range ends before 6.1. Zod is the sole runtime dependency and supplies matching schema validation and TypeScript inference. MSW is an optional peer for consumers of the mock subpath. Vitest and Vite provide contract testing and build verification. ESLint, TypeScript ESLint, Prettier, Zod, MSW, Vitest, and Vite use MIT licenses. TypeScript uses Apache-2.0. See the package manifest and lockfile for the exact versions.

## Integration work remaining

- The geometry, Babylon, backend, worker, and app implementations and their production-path tests belong to the later agent worktrees. The fixture validation here runs through the browser mock’s geometry subset.
- Agent 2 still needs realistic anonymized DXF samples and parser-owned golden outputs. This checkout includes a reproducible synthetic centerline DXF and the four canonical JSON fixtures. No plans suitable for anonymization were supplied in this worktree.

## Verification

- On Node 24.22.3, `npm ci`, `npm run build`, `npm run typecheck`, `npm test`, `npm run lint`, and `npm run format:check` passed in `shared`. The 21 Vitest cases include both upload workflows against MSW, project isolation, retry, SSE, source reset, immutable versions, and stale job publication after edits.
- Separate temporary projects installed the compiled package using `file:../shared`. The Node consumer passed strict typechecking and imported and parsed a fixture at runtime without MSW installed. The browser consumer passed strict Bundler-mode typechecking and produced a Vite build with fixtures and the optional MSW handlers.
- Regenerating the synthetic ASCII DXF produced identical bytes.
