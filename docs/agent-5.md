# Agent 5 geometry and validation

## Integration

- **Agent 0** Add the `@scan-design/shared/geometry` package export targeting `./dist/src/geometry/index.js`. The implementation follows the frozen `DetectRooms`, `BuildWallFootprints`, `ValidateFloorplan`, and level-scoped `SuggestStructural` signatures. The library also exports `snapWallEndpoints`, `splitWallJunctions`, `mergeCollinearWalls`, and the validation tolerance defaults.
- **Agent 0** If the property suite should run in the standard shared test command, add exact `fast-check@4.11.0` as a dev dependency and add `node --test src/geometry/rooms.property.mjs` after the shared build. The package is used only by the property suite for generation, shrinking and reproducibility. [fast-check package and MIT license](https://www.npmjs.com/package/fast-check/v/4.11.0)
- **Agent 1** During edit publication, give `detectRooms` the previous trusted room polygons with the requested type and label edits applied by ID. The overlap matcher then carries those values forward through changed wall IDs. Pass previous trusted structural data with accepted decisions to `suggestStructural`. Save only the returned geometry derived from canonical walls.
- **Agent 2** Start `startValidationWorker` alongside the source workers, with the same Redis connection and queue prefix, the Agent 1 repository and `validateFloorplan`. Include the returned worker in readiness and shutdown. The worker uses the dispatcher’s `<jobId>-<attempt>` queue ID and passes the attempt to Agent 1’s claim operation. Source normalization can continue injecting the level-scoped room and structural functions. Pass the `structuralHints` array from the raw normalization output.
- **Agents 3 and 4** Wall footprints use butt ends in plan space. Use stable wall IDs to associate footprints with canonical walls. The scene implementation owns visual junction unions and opening cuts.
- **Agents 0 and 1** A frozen validate job carries `baseVersion` and `stage`. A worker host can opt into room-version publication through `DetectedRoomPublication`. Enable this for queued/API requests only after the contract defines an explicit request and the repository implements the conditional atomic write. That write must compare source, exact base version, job and attempt, attach the report to its base version, and append and activate the derived version when the document changes. The derived version requires its own validation before readiness. The standard worker publishes through the existing `publishJob` port.

## Assumptions

- Wall graph analysis runs on temporary pieces. Snapping moves endpoints within 10 mm by default, and junction subdivision retains the original wall IDs. Collinear merge joins equal-thickness straight runs through degree-two nodes. Openings remain attached to their original directed walls, so callers should keep canonical wall IDs and opening offsets when using the graph utilities.
- Room boundaries use half the incident wall thickness and mitered corners with a bevel fallback. Interior outlines use counterclockwise winding, and disconnected wall components can form clockwise holes. A collapsed or self-intersecting inward offset is reported as a blocked enclosure. Complex concave offsets that would require splitting one centerline face into several usable outlines need a later polygon offset implementation.
- Room reconciliation uses one-to-one polygon intersection over union with a minimum score of 0.25. A split or a merge can preserve one prior identity. Unmatched rooms start untyped. The matcher accounts for holes and avoids assigning a prior identity to a nonmatching new room.
- When a plan already encloses usable space, gap detection flags nearby facing endpoints or an endpoint facing a junction in its own connected component. The default gap search is 600 mm and can be configured. A standalone spur gets a dangling-wall advisory. An incomplete plan with no enclosed room blocks review even without a clear endpoint pair.
- Near-square column outlines use a 150–900 mm size range. Thick-wall candidates need at least 300 mm thickness, twice the median thickness of their neighbors and at least 150 mm difference. Hints take priority over similar geometry-only columns. Beam suggestions require a layer hint. Suggested elevations are level-relative and use 2700 mm as a provisional ceiling when the ceiling is unset. Structural suggestions are for user review and carry no certification.
- Review and final both use `OPENING_ABOVE_WALL` for sill plus opening height above the wall. `OPENING_TOO_LARGE` advises on width. Untyped rooms and unresolved suggestions block final validation.

## Verification

Run these commands from `shared` with the repository's supported Node version.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run typecheck
npm.cmd run lint
npm.cmd test
npm.cmd run format:check -- --end-of-line auto
.\node_modules\.bin\prettier.cmd --check src/geometry ../backend/src/worker/validate.ts
```

The Windows checkout uses CRLF for some tracked foundation files. The repository-wide format check used automatic line-ending detection, and the Agent 5 paths also passed the default line-ending check.

Until the dev dependency is added to the shared manifest, the property suite can be run with an ignored npm install.

```powershell
$s2dProperty = Join-Path (Get-Location) 'node_modules/.agent-5-property'
npm.cmd install --prefix $s2dProperty --no-save --package-lock=false fast-check@4.11.0
$env:NODE_PATH = Join-Path $s2dProperty 'node_modules'
node --test src/geometry/rooms.property.mjs
```

After building the integrated backend, run `node --test src/geometry/worker.check.mjs` from `shared`. The worker checks also accept `SD_VALIDATION_WORKER` for an isolated compiled copy of the processor. Set `SD_VALIDATION_TEST_REDIS_PORT` and supply the local test credential via `SD_VALIDATION_TEST_REDIS_PASSWORD` to include the BullMQ transport check. It connects to loopback and uses a unique queue prefix.

- Shared build, typecheck and lint passed. Vitest passed 39 tests, including 18 Agent 5 cases. Each of the two fast-check properties passed 250 generated cases. The 100-wall fixture validated in 14.33 ms in the focused run.
- The worker passed strict TypeScript compilation in an isolated harness and seven worker checks. One check dispatched jobs through local BullMQ/Redis with an isolated prefix and verified that an old queue generation could not claim a newer attempt.
- A local smoke test against Agent 1’s built repository used a new MongoDB database and Redis prefix. It verified that review persisted against the exact version without changing the stored document. Resetting the source immediately before final publication rejected the stale job and left no final report for the reset version. The test removed its own database and queue.
- The backend bootstrap and complete API and Playwright flows still depend on branch integration.
