# Agent 3 — 2D viewer and editor

## Components

Import from `frontend/src/editor2d`. `PlanEditor` composes the React-Konva `PlanCanvas`, edit toolbar, property controls, ceiling height, and structural alerts. `PlanCanvas` also works as a standalone viewer with optional selection, an issue marker, and an underlay URL. Its coordinates are millimetres and positive plan Y draws upward.

- Bind `PlanEditor.document` to the shell's current draft and update the draft synchronously from `onChange(document)`. The shell owns autosave, conflict resolution, and transitions. Use a project/source-specific React key when changing projects or replacing the source. A changed document received from the shell starts a new local history, and an equivalent echo of the current draft retains it.
- For synchronized 2D/3D selection, pass `selection` and `onSelect`. Selections use the contract's validation-reference shape, with `type` and `id`. Supply `issuePoint` to draw a marker.
- Provide Agent 5's `DetectRooms` in `geometry.detectRooms`. If available, also provide `SuggestStructural` and the inspection or normalization hints in `geometry.structuralHints`. The editor invokes these interfaces on geometry changes and retains resolved structural decisions by stable ID. The real geometry implementation is pending integration in this worktree. Fixture stories use a room-detector stand-in that retains rooms whose boundary references survive.
- `DxfLayerPicker` takes `DxfInfo` and the optional bounded `LayerPreview`. Wire `onNormalize(NormalizeSourceRequest)` to the shell's normalization action.
- `RasterCalibration` takes image dimensions and the shell-provided underlay URL. Wire `onCalibrate(CalibrateSourceRequest)` to the shell's scale action. Mount the editor with the resulting calibrated document and underlay URL. Use a separate React key for each raster page and each DXF source to reset selection, calibration points, and form controls.
- The source forms take shell-managed `busy` and `error` props. The shell handles signed URL refresh and retries. The server re-derives room geometry, validates the saved document version, and guards the transition to 3D.

## Assumptions

- Raster pixels are relative to the image's top-left. The calibrated underlay origin identifies that corner in plan millimetres. Positive rotation is counterclockwise in plan coordinates.
- Orthogonal tracing is initially enabled. The typed wall length applies along the second click's direction and takes precedence over snapping to a nearby node that would change the length. New wall source kind defaults to `trace` with an underlay and `draw` otherwise. The toolbar supports 100 undo steps per local draft.
- Opening offset and width edits preview on the canvas when valid. Apply commits one command. Doors start at a zero sill height; new openings start in the largest available interval on the selected wall. Node or wall deletion removes dependent openings and unused endpoints. The room detector updates affected room data.
- DXF preview visibility is independent of role assignment. Double-line mode starts enabled. The user must confirm the drawing units and assign at least one wall layer before normalization.
- Ceiling height starts with a 2,700 mm suggestion and requires explicit confirmation. Feet/inches, metres, and millimetres are display controls; the stored number is in millimetres.
- Structural suggestion review preserves the existing confirmed or dismissed result when the geometry library returns another suggestion with the same ID.

## Setup and verification

Agent 6 owns the frontend manifest and lockfile. Runtime versions verified here are React and React DOM `19.3.0`, React-Konva `19.3.2`, and Konva `10.12.0`. React-Konva and Konva are MIT-licensed, implement the required canvas renderer, and are maintained in the [React-Konva](https://github.com/konvajs/react-konva) and [Konva](https://github.com/konvajs/konva) projects. The editor loads Konva Core and registers the required shapes. Local test tooling used TypeScript `6.0.3`, Vite `8.4.1`, Vitest `5.1.2`, Playwright `1.59.1`, Prettier `3.10.2`, and the shared ESLint configuration. The local React and React DOM type versions were `19.3.3` and `19.3.0`; Node types were `26.6.11`.

From the repository root, build the shared package and run the shared tests:

```powershell
npm.cmd ci --prefix shared
npm.cmd run build --prefix shared
npm.cmd test --prefix shared
node shared/node_modules/eslint/bin/eslint.js --config shared/eslint.config.js 'frontend/src/editor2d/**/*.{ts,tsx,mts}'
```

With the frontend dependencies installed, run these from `frontend/src/editor2d`:

```powershell
npm.cmd exec -- tsc -p tsconfig.editor.json
npm.cmd exec -- vitest run --config vitest.editor.config.mts
npm.cmd exec -- playwright test --config playwright.editor.config.mts --workers=1
npm.cmd exec -- vite build --config stories/vite.config.mts --outDir ../node_modules/.cache/editor-story-build
npm.cmd exec -- prettier --config ../../../shared/.prettierrc --check '*.ts' '*.tsx' '*.mts' '*.json' '*.css' 'stories/*.{ts,tsx,mts,html}' '../../../docs/agent-3.md'
npm.cmd exec -- vite --config stories/vite.config.mts --host 127.0.0.1 --port 4183 --strictPort
```

The last command serves the interactive stories at `http://127.0.0.1:4183`. Use the navigation links for each frozen fixture, layer selection, raster calibration/tracing, or the 60-wall plan. For Playwright, set `SD_EDITOR_BROWSER_EXECUTABLE` to a local Chromium executable if needed. Set `SD_EDITOR_STORIES_URL` to run against an already started story server.

Shared tests and standalone unit/browser tests cover contract integrity, command immutability, keyboard undo/redo, structural review, node dragging, the plan Y-axis flip, calibration, numeric wall length, DXF payloads, and 60-wall pan/zoom. Live source processing, server-derived rooms, and autosave require the orchestrator's combined build.

Verification on the editor worktree passed strict TypeScript, ESLint, the story production build, 21 shared tests, six editor unit tests, and four Chromium component tests. The 60-wall test recorded a 16.7 ms 95th-percentile animation frame interval while panning in headless Chromium. The standalone story bundle was 196.21 kB gzipped. Vite reported its default 500 kB warning for the 644.51 kB minified JavaScript chunk.
