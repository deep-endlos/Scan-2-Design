# Agent 4 scene generation and Babylon viewer

## Handoff

- **Agent 0** — Add `earcut@3.2.4` and `clipper2-ts@3.0.0` as exact runtime dependencies in `shared`, refresh its lockfile, and export `@scan-design/shared/scene` from `./dist/src/scene/index.js`. Earcut supplies triangulation under the ISC license. Clipper2 supplies fixed-precision polygon booleans under the Boost Software License 1.0. Both ship TypeScript declarations. The scene schemas and interfaces already cover the implementation. [Earcut](https://github.com/mapbox/earcut), [Clipper2 TypeScript port](https://github.com/countertype/clipper2-ts)
- **Agent 5** — The scene builder uses the canonical wall stations and level-local node graph. Agent 5's butt-ended, counterclockwise footprints use the same offset convention. Keep the published nodes and room polygons aligned after snapping or splitting. The scene builder cuts openings and unites wall solids at their actual heights. It reads the published room polygons for floor and ceiling surfaces.
- **Agent 6** — Add `@babylonjs/core@9.38.1` and refresh the frontend lockfile. This Apache-2.0 package provides the imperative engine, camera, PBR lighting, picking and edges rendering through subpath imports. Once Agent 0 publishes the scene subpath, build validated models with `buildSceneModel` and import `Viewer3D` from `frontend/src/viewer3d/index.ts`. The integration PR can use the bundle measurements below. [Babylon.js](https://www.npmjs.com/package/%40babylonjs/core/v/9.38.1)

## Changed paths

- `shared/src/scene/` contains the builder in `index.ts`, wall and aperture geometry in `walls.ts`, fixed-precision clipping in `clipping.ts`, Earcut surface generation in `surfaces.ts`, and fixture and junction tests in `index.test.ts`.
- `frontend/src/viewer3d/` contains `Viewer3D.tsx`, `runtime.ts`, `applySceneModel.ts`, `viewer3d.css`, and the public entry in `index.ts`. Its `test/` directory holds the browser harness, strict TypeScript and Playwright configurations, bundle measurement script, and three screenshot baselines.

## Scene and viewer assumptions

- The shared descriptor is in millimetres and uses `(x, elevation, planY)`. The Babylon adapter converts positions, box dimensions and generated texture coordinates to metres. Fit uses the visible meshes' world bounds, including rotated boxes. Top-down is north up and east right.
- A wall's A side is left looking from its start node to its end node. The shared builder takes the union of solid wall strips and bounded bevels at shared nodes in each height band. It emits only exposed vertical faces and assigns overlapping cap regions to one wall. Apertures reach through the wall. Interior windows produce polygon holes, floor-level doors produce notches, and the exposed reveals carry the opening ID and material role. Additional planes and disconnected surfaces have unique mesh IDs and carry the same canonical pick identity.
- Structural elevations are level-relative. A segment box follows its endpoints, with `widthMm` across the segment and its height from the elevation interval. Suggested and confirmed elements render. Dismissed elements are omitted. Default column and beam materials use a depth bias where their boxes meet flush wall caps.
- The viewer starts with ceilings hidden, supports external `sectionMode.maxLevelIndex`, and can use controlled ceiling visibility through `onSectionModeChange`. It emits the first completed render through `onReady`. Material overrides should belong to the Babylon scene receiving them. Geometry is treated as immutable and unchanged meshes are retained by ID.
- The caller supplies the applicable floorplan version and enforces the review and final-validation gates. Walls use their explicit height or the level ceiling height. Walls with explicit heights and room floors can still appear in a partial scene. Inputs with a broken wall graph preserve their gaps for review.

## Verification and bundle impact

- Node 24.22.3, Vite 8.4.1, TypeScript 6.0.3, React/React DOM 19.3.1, and Playwright 1.65.2. The browser harness uses Windows Chrome 158.0.8127.91 and SwiftShader and serves fixture data on loopback.
- Shared build, strict typecheck, lint, and 32 Vitest tests passed. The tests cover deterministic fixture output, the frozen descriptor schema, asymmetric orientation, floor polygon holes, window holes and door notches, different wall heights, and continuous single exteriors at L/T/X junctions. All owned text files passed Prettier. The default shared format check flags the Windows CRLF checkout of 30 pre-existing files. It passes with `--end-of-line auto`.
- Viewer strict typecheck and all 7 Playwright cases passed, including comparison against the three saved screenshots. They cover picking both wall sides, hover and selection, mesh diffing and material overrides, resize, fit, orbit, north-up projection, and 20 mount/unmount cycles under StrictMode.
- Vite's production build measured 217,954 bytes of JavaScript for the React baseline and 2,286,774 bytes with the viewer and shared scene builder. The increment was **2,068,820 bytes minified and 502,262 bytes gzip for JavaScript**, plus **881 bytes minified and 457 bytes gzip for CSS**. The entries use the same React bootstrap and exclude app-shell code and fixture payloads.
- The 60-wall plan with 15 windows measured **33.5 ms median and 51.5 ms p95** over 55 sampled orbit frames under SwiftShader. Hardware performance on a representative mid-range laptop is still unverified.
- The merged app, package exports, and clean installs with the updated manifests still require verification after the owner changes above.

## Reproduction commands

Until the owners update their manifests, these commands install local test dependencies without changing either manifest or lockfile. Chrome must be available through the Playwright `chrome` channel.

```powershell
Push-Location shared
npm ci
npm install --no-save --package-lock=false earcut@3.2.4 clipper2-ts@3.0.0
npm run build
npm run typecheck
npm test
npm run lint
npm run format:check -- --end-of-line auto
Pop-Location

npm --prefix frontend install --no-save --package-lock=false @babylonjs/core@9.38.1 react@19.3.1 react-dom@19.3.1 @types/react@19.3.3 @types/react-dom@19.3.0 vite@8.4.1 typescript@6.0.3 @playwright/test@1.65.2
node frontend/node_modules/typescript/bin/tsc -p frontend/src/viewer3d/test/tsconfig.json --noEmit
node frontend/node_modules/@playwright/test/cli.js test --config frontend/src/viewer3d/test/playwright.config.ts
node frontend/src/viewer3d/test/bundle-size.mjs
```
