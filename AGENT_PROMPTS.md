# Parallel agent prompts — Scan To Design

Place AGENTS.md, INSTRUCTIONS.md and this file at the project root. Follow INSTRUCTIONS.md for worktree setup and integration. Run Agent 0 first; then launch Agents 1–6 in separate branches/worktrees using the complete individual prompts below. Agents may use frozen mocks while dependencies are being implemented. Merge 0, then 5/1, then 2/3/4, then 6; resolve integration conflicts explicitly.

### Agent 0 — Contracts and fixtures

Read AGENTS.md in full, especially Section 12 which overrides earlier conflicts. Build the standalone Phase 3A prototype only. Do not inspect or integrate the existing NestLIKE app. No authentication or Python. Use strict TypeScript, frozen shared contracts, and your assigned paths only. Write tests, record assumptions in your own docs/agent-0.md, and report files changed, commands, test results and blockers. Do not change another agent’s contracts or files; request changes from Agent 0.

**Owns:** `shared/src/contracts/**, shared/fixtures/**, shared package configuration`, `docs/contracts/**`

**Goal:** Turn the contracts in AGENTS.md into the shared, versioned package.

**Deliverables**
1. TypeScript types from Section 6.2 and the API request/response types from Section 7 (including `ProjectStatus`, `ValidationReport`, `IssueCode`, error codes).
2. Matching zod schemas, exported with inferred types; a `parseFloorplanDocument()` that returns typed errors.
3. Referential-integrity checker: `assertFloorplanIntegrity(doc)` (all node/wall/opening IDs resolve, no duplicate IDs, units are mm).
4. Fixtures (valid JSON) — `simple-1bhk`, `l-shaped-2bhk`, `with-columns`, `broken-gaps` (intentionally invalid) — each with a short README line describing what it tests.
5. A mock API (MSW handlers or a lightweight Express stub) implementing Section 7 using the fixtures so frontend agents can work without the backend.

**Acceptance:** all fixtures pass/fail validation as documented; `tsc` strict clean; package builds and is importable from web and server.

---

**Additional mandatory instructions:** Freeze source_review state, retry/page selection/reset/job status endpoints, version-bound validation, queue payloads, repository ports, layer preview, scene descriptors and mock API. Own shared package exports and build configuration. Provide frontend mock handlers as fixtures without importing frontend code.

**Mandatory worktree instructions**

You are working inside a dedicated Git worktree on a feature branch.

- Read AGENTS.md and INSTRUCTIONS.md completely before implementation.
- Verify your current working directory and assigned branch before editing.
- Only modify files within your assigned ownership boundaries, including your own assumptions report.
- Do not switch branches, merge branches, rebase, or modify other worktrees.
- Do not modify shared contracts without explicit approval (Agent 0 establishes the initial contracts; subsequent changes require approval).
- Do not overwrite another agent's implementation.
- Use mocks and fixtures when another agent's implementation is not yet available.
- Use isolated test databases, Redis queue prefixes, and object storage prefixes.
- Do not stop, remove, or reset shared Docker infrastructure.
- Run all relevant tests before completing your task; report any tests blocked by missing dependencies.
- Commit your changes to your assigned feature branch. Do not commit secrets, local environment files or generated dependencies.
- Report changed files, commit hash, test results, integration requirements, assumptions, and unresolved dependencies.

The main repository will be integrated separately by the orchestrator.

---

### Agent 1 — Backend API, data and jobs plumbing

Read AGENTS.md in full, especially Section 12 which overrides earlier conflicts. Build the standalone Phase 3A prototype only. Do not inspect or integrate the existing NestLIKE app. No authentication or Python. Use strict TypeScript, frozen shared contracts, and your assigned paths only. Write tests, record assumptions in your own docs/agent-1.md, and report files changed, commands, test results and blockers. Do not change another agent’s contracts or files; request changes from Agent 0.

**Owns:** `backend/src/api/**, backend/src/repositories/**, backend/src/queues/**, backend/src/storage/**` (or the repo's equivalent), Mongoose models `sd_*`, BullMQ queue definitions, SSE endpoint.

**Goal:** Implement the Section 7 API, Section 6.3 collections and Section 6.4 state machine inside the standalone Express app.

**Deliverables**
1. Router mounted at `/api/v1/scan-design` with project/resource consistency checks; no auth.
2. Models and indexes for `sd_projects`, `sd_sources`, `sd_floorplan_versions`, `sd_jobs`.
3. Presigned upload flow with short TTL and post-upload size/type verification; `complete` endpoint verifying the object, sniffing magic bytes, computing sha256, then enqueueing jobs.
4. Floorplan versioning with optimistic concurrency (409 on stale `baseVersion`), zod validation on input using shared contracts.
5. `transitions` endpoint backed by one pure `canTransition(project, floorplan, report)` function with unit tests for every row of the state-machine table.
6. SSE endpoint that streams job/status events (Redis pub/sub or in-process emitter behind an interface).
7. Queue definitions and job payload types (consumed by Agent 2 and Agent 5 workers). Define queue names: `sd:inspect`, `sd:rasterize`, `sd:normalize`, `sd:validate`.
8. Env/config additions documented in `docs/sd/ENV.md`; rate limiting on upload endpoints.

**Acceptance:** route tests (supertest) cover project/resource consistency, validation errors, 409 concurrency, every transition guard; nested resources cannot be accessed under the wrong project ID; works against the mock worker (stub processors that return fixtures).

**Do not:** parse DXF/PDF here; implement geometry; modify other agents’ files.

---

**Additional mandatory instructions:** Own backend package configuration and API entrypoint; configure AWS SDK v3 for existing RustFS (forcePathStyle, endpoint, bucket, browser-reachable URL, CORS). Provide repository ports and idempotent job publication. Implement Section 12 guards and local-only bind. Coordinate worker dependencies with Agent 2.

**Mandatory worktree instructions**

You are working inside a dedicated Git worktree on a feature branch.

- Read AGENTS.md and INSTRUCTIONS.md completely before implementation.
- Verify your current working directory and assigned branch before editing.
- Only modify files within your assigned ownership boundaries, including your own assumptions report.
- Do not switch branches, merge branches, rebase, or modify other worktrees.
- Do not modify shared contracts without explicit approval (Agent 0 establishes the initial contracts; subsequent changes require approval).
- Do not overwrite another agent's implementation.
- Use mocks and fixtures when another agent's implementation is not yet available.
- Use isolated test databases, Redis queue prefixes, and object storage prefixes.
- Do not stop, remove, or reset shared Docker infrastructure.
- Run all relevant tests before completing your task; report any tests blocked by missing dependencies.
- Commit your changes to your assigned feature branch. Do not commit secrets, local environment files or generated dependencies.
- Report changed files, commit hash, test results, integration requirements, assumptions, and unresolved dependencies.

The main repository will be integrated separately by the orchestrator.

---

### Agent 2 — Source processing worker (DXF + PDF/raster prep)

Read AGENTS.md in full, especially Section 12 which overrides earlier conflicts. Build the standalone Phase 3A prototype only. Do not inspect or integrate the existing NestLIKE app. No authentication or Python. Use strict TypeScript, frozen shared contracts, and your assigned paths only. Write tests, record assumptions in your own docs/agent-2.md, and report files changed, commands, test results and blockers. Do not change another agent’s contracts or files; request changes from Agent 0.

**Owns:** `backend/src/worker/source/**` (processors for `sd:inspect`, `sd:rasterize`, `sd:normalize`), `backend/src/dxf/**` if you want the DXF logic as a package.

**Goal:** Turn uploaded files into inspectable sources and, for DXF, into a normalized `FloorplanDocument`, following Section 8.

**Deliverables**
1. `inspect` processor: for DXF → units, layers with entity counts, suggested roles, bbox, error codes (`DXF_BINARY_NOT_SUPPORTED`, `DXF_PARSE_FAILED`); for PNG/JPG → dimensions, sanity checks (`IMAGE_TOO_SMALL`); writes results to `sd_sources` through a small repository interface provided by Agent 1.
2. `rasterize` processor: PDF page → PNG (default page 1, selectable), DPI chosen so the longest side is ≈ 4,000 px, handles `PDF_ENCRYPTED` and `PDF_TOO_MANY_PAGES`; stores the raster in object storage.
3. `normalize` processor implementing Section 8: layer map → walls (centerline and double-line modes), openings (blocks and gaps), column candidates (circles/solids/hatches on column layers), unit conversion, snapping, T-junction splitting, duplicate removal; outputs a `FloorplanDocument` (schema-valid, integrity-valid) and a `normalizationReport`.
4. `RasterExtractor` interface plus a stub that throws `NOT_IMPLEMENTED` (documented, tested).
5. Timeouts, memory/entity caps, structured logging, job progress updates (0–100).

**Acceptance:** golden-file tests — each DXF fixture in `fixtures/dxf/` produces the expected normalized JSON; double-line walls of mixed thickness merge correctly; blocks with rotation/scale attach to the right wall; unitless DXF gets `unitSource: 'guess'`; giant/malformed files fail cleanly with the right error code; no unhandled promise rejections.

**Do not:** do room detection or validation (Agent 5); touch the API (Agent 1); import Babylon.

---

**Additional mandatory instructions:** Own worker entrypoint and source processors. Use PDF.js with Node canvas adapter; test real PDF rendering. Consume shared geometry utilities instead of duplicating them. Include layer preview and stale-result handling. No Python.

**Mandatory worktree instructions**

You are working inside a dedicated Git worktree on a feature branch.

- Read AGENTS.md and INSTRUCTIONS.md completely before implementation.
- Verify your current working directory and assigned branch before editing.
- Only modify files within your assigned ownership boundaries, including your own assumptions report.
- Do not switch branches, merge branches, rebase, or modify other worktrees.
- Do not modify shared contracts without explicit approval (Agent 0 establishes the initial contracts; subsequent changes require approval).
- Do not overwrite another agent's implementation.
- Use mocks and fixtures when another agent's implementation is not yet available.
- Use isolated test databases, Redis queue prefixes, and object storage prefixes.
- Do not stop, remove, or reset shared Docker infrastructure.
- Run all relevant tests before completing your task; report any tests blocked by missing dependencies.
- Commit your changes to your assigned feature branch. Do not commit secrets, local environment files or generated dependencies.
- Report changed files, commit hash, test results, integration requirements, assumptions, and unresolved dependencies.

The main repository will be integrated separately by the orchestrator.

---

### Agent 3 — 2D viewer and minimal editor

Read AGENTS.md in full, especially Section 12 which overrides earlier conflicts. Build the standalone Phase 3A prototype only. Do not inspect or integrate the existing NestLIKE app. No authentication or Python. Use strict TypeScript, frozen shared contracts, and your assigned paths only. Write tests, record assumptions in your own docs/agent-3.md, and report files changed, commands, test results and blockers. Do not change another agent’s contracts or files; request changes from Agent 0.

**Owns:** `frontend/src/editor2d/**`

**Goal:** A fast 2D plan viewer with the minimal correction tools needed in 3A, usable by the raster-trace path and for review of the DXF path.

**Deliverables**
1. `<PlanCanvas>`: renders a `Level` (walls with thickness, openings, rooms with labels, structural elements, underlay image) with pan/zoom, fit-to-view, grid and mm/m dimension labels. Flip y per Section 6.1.
2. Interactions: select; move node (walls follow); add wall (click-click with snapping to nodes, orthogonal-constraint toggle, numeric length entry); delete; change thickness; add/move/delete opening along a wall with live width/offset fields; room click → assign `RoomType`; undo/redo (command stack); keyboard shortcuts.
3. **Raster calibration tool:** pick two points on the underlay, enter real distance, compute `mmPerPx`, show a preview of scale.
4. **Layer picker UI (DXF):** thumbnail preview of the DXF by layer with colors, toggles and role dropdowns (wall/door/window/column/beam/ignore), unit confirmation, "double-line walls" option; submits to `/normalize`.
5. **Ceiling height input** (required before 3D) with a sensible default suggestion and unit toggle (mm/m/ft-in display only; storage stays mm).
6. **Structural alerts panel:** list of `suggested` elements with reason, highlight on canvas, confirm / dismiss / edit size.
7. Editor emits whole-document changes through a callback `onChange(document)`; it does not call the API itself. Autosave is handled by Agent 6.

**Acceptance:** component tests plus Storybook (or equivalent) stories using shared contracts fixtures; geometry operations preserve referential integrity (run `assertFloorplanIntegrity` after every command in tests); 60-wall plan pans/zooms smoothly; keyboard and screen-reader basics for toolbar controls.

**Do not:** call APIs, import Babylon, or edit room-detection logic (use Agent 5's library for room recomputation after edits).

---

**Additional mandatory instructions:** Use React-Konva. Consume frozen geometry interfaces; keep API calls in shell, pass callbacks for layer selection and calibration. Test y-axis flip and calibrated pixel-to-mm mapping.

**Mandatory worktree instructions**

You are working inside a dedicated Git worktree on a feature branch.

- Read AGENTS.md and INSTRUCTIONS.md completely before implementation.
- Verify your current working directory and assigned branch before editing.
- Only modify files within your assigned ownership boundaries, including your own assumptions report.
- Do not switch branches, merge branches, rebase, or modify other worktrees.
- Do not modify shared contracts without explicit approval (Agent 0 establishes the initial contracts; subsequent changes require approval).
- Do not overwrite another agent's implementation.
- Use mocks and fixtures when another agent's implementation is not yet available.
- Use isolated test databases, Redis queue prefixes, and object storage prefixes.
- Do not stop, remove, or reset shared Docker infrastructure.
- Run all relevant tests before completing your task; report any tests blocked by missing dependencies.
- Commit your changes to your assigned feature branch. Do not commit secrets, local environment files or generated dependencies.
- Report changed files, commit hash, test results, integration requirements, assumptions, and unresolved dependencies.

The main repository will be integrated separately by the orchestrator.

---

### Agent 4 — 3D scene generation and Babylon viewer

Read AGENTS.md in full, especially Section 12 which overrides earlier conflicts. Build the standalone Phase 3A prototype only. Do not inspect or integrate the existing NestLIKE app. No authentication or Python. Use strict TypeScript, frozen shared contracts, and your assigned paths only. Write tests, record assumptions in your own docs/agent-4.md, and report files changed, commands, test results and blockers. Do not change another agent’s contracts or files; request changes from Agent 0.

**Owns:** `shared/src/scene/**`, `frontend/src/viewer3d/**`

**Goal:** Deterministic floorplan → 3D, rendered with Babylon.js following Section 9.

**Deliverables**
1. `buildSceneModel(doc, options)` in shared scene module — pure, with unit tests: wall prisms with openings cut as holes, clean L/T/X junctions, floors and ceilings from room polygons, columns/beams as boxes, per-surface IDs (`wall:{id}:A|B|top|end`, etc.) and material roles (`wall`, `floor`, `ceiling`, `column`, `beam`, `door`, `window`).
2. `<Viewer3D scene selection sectionMode onPick onReady>` — an imperative `@babylonjs/core` wrapper (StrictMode-safe, full disposal, resize handling, tree-shaken subpath imports).
3. Camera controls: ArcRotate orbit, fit-to-model, top-down preset, ceiling toggle; hover and selection highlight; picking returns `{ kind, id, side?, levelId }` from `mesh.metadata`.
4. Basic lighting and neutral materials (PBR) with a swappable material-by-role map (the Design Studio will replace it later).
5. Diffing API: `applySceneModel(scene, model)` that updates by ID; a full rebuild fallback is acceptable if fast.
6. A test asserting plan-to-world mapping is not mirrored (Section 6.1) and a visual regression/snapshot of the three main fixtures.

**Acceptance:** all fixtures render without gaps or z-fighting at junctions; picking works on both wall sides; mount/unmount 20 times with no leaked engines/listeners (test with Babylon's engine instance count or a spy); ~60-wall plan stays smooth on a mid-range laptop; bundle impact reported in the PR.

**Do not:** use react-babylonjs or Reactylon; put business logic in the viewer; fetch data in the viewer.

---

**Additional mandatory instructions:** Use engine units in metres (divide canonical mm by 1000 consistently), preserve metadata and verify asymmetric orientation. Coordinate descriptor contract with Agent 0 and wall polygons with Agent 5.

**Mandatory worktree instructions**

You are working inside a dedicated Git worktree on a feature branch.

- Read AGENTS.md and INSTRUCTIONS.md completely before implementation.
- Verify your current working directory and assigned branch before editing.
- Only modify files within your assigned ownership boundaries, including your own assumptions report.
- Do not switch branches, merge branches, rebase, or modify other worktrees.
- Do not modify shared contracts without explicit approval (Agent 0 establishes the initial contracts; subsequent changes require approval).
- Do not overwrite another agent's implementation.
- Use mocks and fixtures when another agent's implementation is not yet available.
- Use isolated test databases, Redis queue prefixes, and object storage prefixes.
- Do not stop, remove, or reset shared Docker infrastructure.
- Run all relevant tests before completing your task; report any tests blocked by missing dependencies.
- Commit your changes to your assigned feature branch. Do not commit secrets, local environment files or generated dependencies.
- Report changed files, commit hash, test results, integration requirements, assumptions, and unresolved dependencies.

The main repository will be integrated separately by the orchestrator.

---

### Agent 5 — Geometry, room detection and validation

Read AGENTS.md in full, especially Section 12 which overrides earlier conflicts. Build the standalone Phase 3A prototype only. Do not inspect or integrate the existing NestLIKE app. No authentication or Python. Use strict TypeScript, frozen shared contracts, and your assigned paths only. Write tests, record assumptions in your own docs/agent-5.md, and report files changed, commands, test results and blockers. Do not change another agent’s contracts or files; request changes from Agent 0.

**Owns:** `shared/src/geometry/**`, `backend/src/worker/validate.ts`

**Goal:** The pure library that detects rooms, finds structural suggestions and validates plans (Section 6.5), plus the `sd:validate` processor.

**Deliverables**
1. Wall-graph utilities: snapping, T-junction splitting, collinear merge, wall polygon construction with thickness.
2. **Room detection:** build a planar half-edge structure from the wall graph, enumerate bounded faces, discard the outer face, produce interior-face polygons (offset by half wall thickness) with area and boundary wall IDs; stable room IDs across edits where possible (match by polygon overlap) so assigned room types survive edits.
3. **Validation engine:** all rules in Section 6.5, each a small pure function, with configurable tolerances and a combined `validateFloorplan(doc, { stage })` where `stage = 'review' | 'final'` controls which rules are errors (for example `ROOM_UNTYPED`, `STRUCTURAL_UNRESOLVED` are errors only at `final`).
4. **Structural suggestions:** `suggestStructural(doc, hints)` — small near-square closed shapes, wall segments much thicker than neighbors, and anything from column/beam layers (hints come from Agent 2's normalization report). Each suggestion has a `reason` and `confidence`. Beams are only suggested when hinted by layer data; never invent them from geometry alone.
5. `sd:validate` processor: loads the exact requested version, recomputes rooms, runs validation, writes the report and (if requested) a new system-created version with detected rooms.

**Acceptance:** property-based tests (fast-check) ensuring room detection is invariant to wall order and orientation; fixtures produce exactly the expected rooms and issues (`broken-gaps` yields `OPEN_ROOM_LOOP` with a point at the gap); validation of a 100-wall plan runs in well under 200 ms; no mutation of inputs.

**Do not:** import React, Babylon, or Mongoose in the library; the processor may use the repository interface from Agent 1.

---

**Additional mandatory instructions:** Own shared geometry algorithms; expose stable functions to Agents 2–4. Version-bound validation and stale-result protection; do not mutate saved floorplan documents. Treat structural suggestions as non-certified.

**Mandatory worktree instructions**

You are working inside a dedicated Git worktree on a feature branch.

- Read AGENTS.md and INSTRUCTIONS.md completely before implementation.
- Verify your current working directory and assigned branch before editing.
- Only modify files within your assigned ownership boundaries, including your own assumptions report.
- Do not switch branches, merge branches, rebase, or modify other worktrees.
- Do not modify shared contracts without explicit approval (Agent 0 establishes the initial contracts; subsequent changes require approval).
- Do not overwrite another agent's implementation.
- Use mocks and fixtures when another agent's implementation is not yet available.
- Use isolated test databases, Redis queue prefixes, and object storage prefixes.
- Do not stop, remove, or reset shared Docker infrastructure.
- Run all relevant tests before completing your task; report any tests blocked by missing dependencies.
- Commit your changes to your assigned feature branch. Do not commit secrets, local environment files or generated dependencies.
- Report changed files, commit hash, test results, integration requirements, assumptions, and unresolved dependencies.

The main repository will be integrated separately by the orchestrator.

---

### Agent 6 — App shell: dashboard, wizard flow, API client, autosave

Read AGENTS.md in full, especially Section 12 which overrides earlier conflicts. Build the standalone Phase 3A prototype only. Do not inspect or integrate the existing NestLIKE app. No authentication or Python. Use strict TypeScript, frozen shared contracts, and your assigned paths only. Write tests, record assumptions in your own docs/agent-6.md, and report files changed, commands, test results and blockers. Do not change another agent’s contracts or files; request changes from Agent 0.

**Owns:** `frontend/src/{pages,flow,api,state}/**`, standalone router and frontend entrypoint.

**Goal:** Wire everything into the standalone React/Vite app: dashboard, project creation, the 3A wizard, autosave and resume.

**Deliverables**
1. Standalone routes under `/scan-design`, with a dashboard entry page; no login or existing website dependencies.
2. **Dashboard:** list projects (status chip, thumbnail, updated time), "New project" (name + property type: Apartment / Villa / Bungalow / Office), open/resume, rename.
3. **3A wizard with stepper:** Upload → Process → Layout review (2D) → Model review (3D) → Validation → Design Studio placeholder. Steps are driven by `project.status`; deep-linking and browser refresh resume the correct step. "Upload again" returns to the first step after confirmation.
4. **Upload step:** drag-drop, client-side pre-checks (type/size), presigned upload with progress, clear errors mapped from API error codes, retry, cancel.
5. **API client** generated from shared contracts types, with the typed error envelope, 409 conflict handling (reload latest, show a reload or explicit reapply prompt; never silently overwrite), and an SSE hook (`useProjectEvents`) with reconnect.
6. **Autosave:** debounce editor `onChange`, save as new floorplan versions with `baseVersion`, show "Saving… / Saved / Offline" state, protect against data loss on navigation.
7. Compose Agent 3's `<PlanCanvas>`/tools and Agent 4's `<Viewer3D>` (use the mock API from Agent 0 until the backend lands). 2D ↔ 3D sync: selecting a wall/room in one highlights it in the other.
8. Validation screen: show the report, click an issue to jump to and highlight the location, "Fix in 2D" shortcut, re-validate button; "Continue" only when passed.
9. Design Studio placeholder page (Section 11, item 7).

**Acceptance:** Playwright e2e for both paths (DXF and raster-trace) against the mock API and, once available, the real one; refresh at every step resumes correctly; no console errors; Lighthouse accessibility ≥ 90 on dashboard and upload; all local routes work without authentication.

**Do not:** reimplement editor or viewer internals; write backend code; implement existing-site integration.

---

**Additional mandatory instructions:** Own frontend package configuration, Vite setup, shell and integration tests. Coordinate dependencies with Agents 3/4. Implement source_review, retry, PDF page selection, job status fallback and final version gating. No auth.

**Mandatory worktree instructions**

You are working inside a dedicated Git worktree on a feature branch.

- Read AGENTS.md and INSTRUCTIONS.md completely before implementation.
- Verify your current working directory and assigned branch before editing.
- Only modify files within your assigned ownership boundaries, including your own assumptions report.
- Do not switch branches, merge branches, rebase, or modify other worktrees.
- Do not modify shared contracts without explicit approval (Agent 0 establishes the initial contracts; subsequent changes require approval).
- Do not overwrite another agent's implementation.
- Use mocks and fixtures when another agent's implementation is not yet available.
- Use isolated test databases, Redis queue prefixes, and object storage prefixes.
- Do not stop, remove, or reset shared Docker infrastructure.
- Run all relevant tests before completing your task; report any tests blocked by missing dependencies.
- Commit your changes to your assigned feature branch. Do not commit secrets, local environment files or generated dependencies.
- Report changed files, commit hash, test results, integration requirements, assumptions, and unresolved dependencies.

The main repository will be integrated separately by the orchestrator.

---

## Final integration gate

Build shared, backend and frontend from clean installs; run unit, API and real end-to-end DXF and raster tests. Verify RustFS uploads, job recovery, version conflicts, source reset, final validation and resume. Document actual test results and any unimplemented features. Do not claim public deployment readiness without auth.
