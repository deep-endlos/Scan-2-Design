# AGENTS.md — NestLIKE "Scan To Design"

> Read this whole file before writing code. It is the source of truth for scope, contracts and conventions.
> Companion file AGENT_PROMPTS.md contains standalone prompts. All agents must follow this file.

## 0. CAD V2 override

The existing Phase 3A workflow and Sections 1–12 document the deployed baseline. For CAD V2, the coordinator-approved [technology decision](docs/architecture/decisions/CAD_TECHNOLOGY_DECISION.md), [frozen contracts](docs/architecture/cad-v2/CAD_CONTRACTS.md) and [implementation plan](docs/architecture/cad-v2/CAD_IMPLEMENTATION_PLAN.md) supersede conflicting CAD-specific choices in Sections 3, 4, 5, 7, 8, 11 and 12. Use [CAD agent prompts](CAD_AGENT_PROMPTS.md) for Agents 8–13.

- Use the MIT MLightCAD core in React for verified original or derived DXF viewing. Keep Konva for editable architectural geometry and Babylon.js for 3D. Source viewing is independent of extraction. V2 requires neither vector preview artifacts nor the full Vue editor.
- Run ezdxf and Shapely-based Python inspection/extraction through an isolated CLI invoked by the existing BullMQ worker. Use NumPy directly only where measured and justified. No separate Python service. Convert DWG locally using the backend-only native GNU LibreDWG provider, with release and fallback gates in the [DWG decision](docs/architecture/decisions/DWG_ADAPTER_EVALUATION.md). The existing binary DXF rejection remains.
- Keep the versioned TypeScript floorplan contract and server validation authoritative. Preserve original bytes, prove derivative provenance, fence stale jobs, and keep the single-floor scope and assisted JPG/PNG/PDF flow. Retain the Phase 3A parser and preview path for baseline or explicit compatibility until migration acceptance.
- Use the published fixture references and tolerances. Keep private office files, derived artifacts and identifying render captures outside version control and external services. Do not modify the running deployment or merge to main without approval.

---

## 1. Product overview

**Scan To Design** is a standalone Phase 3A prototype intended for later integration into the existing, live **NestLIKE** e-commerce platform (MERN stack). Users create a digital version of their home, design it with NestLIKE's materials, colors and products, and request a quotation from the NestLIKE team. AI-driven automation is planned later, so everything we build must be structured and automation-friendly (typed data, stable IDs, immutable versions, audit trail).

End-to-end journey (reference: `NestLIKE_Scan_To_Design_User_Flow_MVP.docx`):

1. Discovery and access (website → landing page → sign in / sign up → open app page)
2. Project dashboard (create or open a project)
3. **Layout creation, three paths** → validated 3D house
   - **3A** Upload a layout (pdf / jpg / png / dxf)  **← CURRENT SCOPE**
   - **3B** Scan rooms with LiDAR (iOS utility app, App Store only)
   - **3C** Draw a layout in a 2D editor (blank or template)
4. Design Studio (AI predefined themes; custom design for architects)
5. Estimated quote (screen + email / WhatsApp)
6. Sales / design consultation (admin panel inquiry, representative assigned)
7. Design revision and approval → final design freeze
8. BOM generation and review (by representative)
9. Final quote (+ revision loop)
10. Agreement and advance payment → project confirmed
11. Customer project tracking, then procurement / production (**process TBD, do not design yet**)

## 2. Scope map

| Phase | Name | Status | Notes |
|---|---|---|---|
| 1 | Discovery and access | Later integration | Deferred; no auth or user accounts in this standalone prototype. |
| 2 | Project dashboard | **Build in 3A** | Create project (name, property type), list/open projects. |
| **3A** | **Upload layout** | **CURRENT** | Detailed in Section 3. |
| 3B | LiDAR scan | Later | Native iOS app (Swift, RoomPlan). Output must map into the same floorplan schema. |
| 3C | Draw layout | Later | Full 2D editor, multi-floor. Reuses the 3A viewer and schema. |
| 4 | Design Studio | Later (placeholder in 3A) | 4A predefined AI themes; 4B custom design for architects (TBD). Elements to modify (paint/furniture/accessories) TBD. |
| 5–10 | Quote, consultation, revision, BOM, final quote, agreement, payment | Later | Design for forward compatibility only (Section 6.3). |
| 11 | Procurement / production | **Unknown** | Do not model. |

Anything marked "Later" or "TBD" is out of scope. Do not build it, but do not make decisions that block it.

## 3. Current scope — Phase 3A: Upload Room Layout

### 3.1 Flow

```
Create project (name, property type)
  → Upload file (pdf | jpg | png | dxf)
  → Validate format  ── fail → Upload again
  → Process source
       DXF    → parse → layer picker → normalize → floorplan JSON
       raster → rasterize (if pdf) → underlay + scale calibration → trace walls (minimal tools)
  → Display 2D layout  (ask: ceiling height)
  → Generate 3D model  (alerts: possible columns / beams / thick walls)
  → Define room types
  → Model review       (2D ↔ 3D, small corrections)
  → Generate final 3D house
  → Validation  ── failed → Redefine layout / Upload again
                └─ passed → Design Studio (placeholder route; sets status ready_for_design)
```

### 3.2 In scope for 3A

- Project create / list / open / resume (property type: Apartment, Villa, Bungalow, Office).
- File upload with validation, storage, progress.
- **DXF end-to-end (primary path):** ASCII DXF parse, unit detection, layer picker, wall / opening extraction, floorplan JSON.
- **Raster / PDF path (assisted):** store, rasterize PDF page to image, show as underlay, scale calibration (two points + real distance), minimal manual wall tracing. **No automatic raster extraction in 3A.** Provide a `RasterExtractor` interface with a "not implemented" stub so it can be added later.
- 2D viewer plus minimal corrections: select / move node, add / delete wall, change thickness, add / move / delete opening, set ceiling height, define room types, confirm or dismiss structural alerts.
- Deterministic 3D generation from floorplan JSON, rendered in Babylon.js (orbit, toggle ceiling, pick surfaces).
- Validation engine with a report and gating of the next step.
- Immutable floorplan versions, autosave, resume.

### 3.3 Explicitly out of scope for 3A

3B scanning, 3C full editor, curved walls (flatten to segments with a warning), multi-building sites, furniture placement, materials/themes, quote/BOM/payment, notifications, any AI/ML extraction, DWG files, binary DXF.

### 3.4 Definition of done for 3A

A local prototype user can: create a project → upload a DXF of a typical apartment plan → pick layers → see a correct 2D plan → set ceiling height → see and confirm structural alerts → label rooms → see an accurate 3D model → pass validation → land on a Design Studio placeholder. The same user can upload a PNG/PDF plan, calibrate scale, trace walls, and reach the same state. Closing the browser mid-flow and returning resumes at the right step.

## 4. Tech stack and constraints

- **Standalone MERN:** React + Vite frontend, Express + Node backend, strict TypeScript. Do not inspect or modify the existing NestLIKE application. No monorepo tooling. Use independent frontend and backend npm projects.
- **Authentication:** deferred. Local trusted development only; do not expose this prototype publicly. No user model, login, tokens or ownership middleware. Keep a future authorization seam at the project service boundary.
- **Database:** MongoDB (Mongoose). New collections are prefixed `sd_`.
- **Storage:** Existing RustFS Docker container via AWS SDK v3, configurable endpoint, region, bucket, credentials and forcePathStyle. Browser-accessible presigned endpoint and CORS must be configured; never expose credentials.
- **Jobs:** BullMQ on Redis. Heavy work (parsing, rasterizing, validation of large files) runs in a worker process, never in the request path.
- **Realtime:** Server-Sent Events for job/project progress (WebSocket only if the app already has it).
- **2D rendering:** React-Konva, behind a small component API.
- **3D rendering:** Babylon.js (Section 9).
- **Geometry:** `earcut` for triangulation; a small in-repo half-edge structure for room detection (evaluate `jsts` / `@turf/polygonize` but do not let a dependency dictate the data model).
- **DXF:** `dxf-parser` (ASCII DXF only). For test fixtures, generate DXFs programmatically (for example with `dxf-writer`).
- **Testing:** Vitest (unit), Playwright (e2e).
- **PDF:** PDF.js with a compatible Node canvas adapter in the worker; test actual raster output.
- **Python:** not used in 3A. Reserved for a future raster-extraction service behind the `RasterExtractor` interface; evaluate OCR/segmentation quality, licensing and operational cost before adding it.
- **Versions:** pin exact versions; check current stable versions and licenses before adding any dependency. **Raster-extraction models/datasets (e.g. CubiCasa5k) must have their licenses reviewed for commercial use before adoption. As far as we know the dataset is non-commercial.**

## 5. Architecture

```
Standalone React/Vite frontend
  ├─ Dashboard & project wizard
  ├─ 2D Viewer/Editor (React-Konva)
  ├─ 3D Viewer (Babylon, imperative wrapper)
  └─ API client + SSE hook
        │ REST + SSE
Standalone Express API (/api/v1/scan-design)
  ├─ projects, uploads, floorplan versions, validation, transitions
  ├─ project service (future authorization seam)
  └─ enqueues jobs ──► Redis (BullMQ)
                          │
                    Worker process (Node/TS)
                      ├─ source-validate   (magic bytes, size, structure)
                      ├─ pdf-rasterize
                      ├─ dxf-inspect       (layers, units, entity stats)
                      ├─ dxf-normalize     (layers + options → floorplan JSON)
                      └─ validate          (rules + room detection)
MongoDB (sd_* collections)        RustFS (uploads, rasters, thumbnails)
```

Repository layout (no workspace/monorepo tooling):

```text
scan-to-design/
  frontend/                 # independent npm project
  backend/                  # independent npm project; API and worker entrypoints
  shared/                   # independent local npm package, built before both apps
    src/contracts/          # types, Zod schemas, API/job contracts
    src/geometry/           # pure geometry and validation
    src/scene/              # pure scene descriptors
    fixtures/
  docs/
  AGENTS.md
  AGENT_PROMPTS.md
```

Both apps install the shared package using `file:../shared`; build it before installing/building the apps and refresh local installs after changes. No cross-app source imports. If repositories are split later, publish the same versioned package privately. Babylon imports belong only in `frontend/src/viewer3d`.

**Golden rules**

1. **One canonical floorplan JSON.** Every source (DXF, raster tracing, later LiDAR and the 3C editor) produces it. 2D view, 3D model, validation and later the design studio are all functions of it.
2. **3D is generated deterministically** from the JSON. No AI, no hand-edited meshes.
3. **Floorplan versions are immutable.** Edits create a new version. Designs and quotes (later) pin a version.
4. **Stable IDs everywhere** (`wall_…`, `open_…`, `room_…`). Meshes carry the same IDs so a click maps to data. This is what the Design Studio and the BOM will rely on.
5. **Pure core, thin shell.** Geometry, validation and scene generation are pure and unit-tested; I/O and engines are thin wrappers.

## 6. Data

### 6.1 Coordinate system and units

- All geometry in **millimetres**, stored as numbers. Plan coordinates: `x` right, `y` up (math convention).
- SVG/Canvas y points down, so the 2D view **must flip y** when drawing.
- Babylon: map plan `(x, y)` → world `(x, 0, y)`; elevation → world `y`. With a top-down camera this shows the plan unmirrored. Add a unit test that a known asymmetric plan is not mirrored in 3D.
- Never store pixels in the floorplan document (raster tracing converts pixels to mm via the calibrated scale).

### 6.2 Canonical floorplan document (contract)

```ts
type Mm = number;
interface Point { x: Mm; y: Mm }

interface FloorplanDocument {
  schemaVersion: 1;
  units: 'mm';
  levels: Level[];                       // 3A: normally one; 3C will use several
}

interface Level {
  id: string;                            // 'level_…'
  name: string;                          // 'Ground Floor'
  index: number;                         // 0 = ground
  elevationMm: Mm;
  ceilingHeightMm: Mm | null;            // null until the user sets it (required before 3D)
  nodes: WallNode[];
  walls: Wall[];
  openings: Opening[];
  rooms: Room[];
  structural: StructuralElement[];
  underlay?: { assetKey: string; scale: number /* mm per pixel */; origin: Point; rotationDeg: number; opacity: number };
}

interface WallNode { id: string; x: Mm; y: Mm }

interface Wall {
  id: string;
  startNodeId: string;
  endNodeId: string;
  thicknessMm: Mm;
  heightMm?: Mm;                         // defaults to level ceiling height
  loadBearing: boolean | null;           // null = unknown
  source: { kind: 'dxf' | 'trace' | 'scan' | 'draw'; ref?: string };
}

interface Opening {
  id: string;
  wallId: string;
  kind: 'door' | 'window' | 'arch' | 'opening';
  offsetMm: Mm;                          // from wall start node, along wall, to opening's near edge
  widthMm: Mm;
  heightMm: Mm;
  sillHeightMm: Mm;                      // 0 for doors
  swing?: 'left' | 'right' | 'double' | 'sliding';
}

type RoomType =
  | 'living' | 'bedroom' | 'master_bedroom' | 'kitchen' | 'dining' | 'bathroom' | 'toilet'
  | 'balcony' | 'utility' | 'study' | 'pooja' | 'store' | 'passage' | 'staircase'
  | 'reception' | 'cabin' | 'conference' | 'workstation' | 'pantry' | 'other';

interface Room {
  id: string;
  type: RoomType | null;                 // null until user defines it
  label: string;
  polygon: Point[];                      // interior face, CCW
  holes?: Point[][];
  areaSqMm: number;
  boundaryWallIds: string[];
}

interface StructuralElement {
  id: string;
  kind: 'column' | 'beam';
  geometry:
    | { shape: 'rect'; center: Point; widthMm: Mm; depthMm: Mm; rotationDeg: number }
    | { shape: 'segment'; a: Point; b: Point; widthMm: Mm; depthMm: Mm };
  elevation: { bottomMm: Mm; topMm: Mm };
  status: 'suggested' | 'confirmed' | 'dismissed';
  detectedBy: 'heuristic' | 'user' | 'scan';
  confidence: number;                    // 0..1
  reason?: string;                       // shown in the alert, e.g. 'Square 450×450 on layer S-COLS'
}
```

The shared contracts module contains these types, matching zod schemas, and fixtures (`simple-1bhk`, `l-shaped-2bhk`, `with-columns`, `broken-gaps`).

### 6.3 Collections (Mongoose)

`sd_projects`
```ts
{
  _id,                                   // no user reference in prototype
  name, propertyType: 'apartment'|'villa'|'bungalow'|'office',
  source: 'upload'|'scan'|'draw',
  status: ProjectStatus,
  currentFloorplanVersionId?, currentSourceId?,
  frozenAt?,                             // reserved for Phase 7 "design freeze"
  thumbnailKey?, createdAt, updatedAt
}
```

`ProjectStatus` (3A uses the first group; the rest are reserved, do not implement):
```
draft | source_uploaded | processing | layout_review | model_review | validation_failed | ready_for_design
reserved: designing | design_finalized | quote_requested | consultation | revision | design_frozen | bom | quoted | accepted | confirmed
```

`sd_sources` (raw inputs, immutable)
```ts
{
  _id, projectId,
  kind: 'pdf'|'png'|'jpg'|'dxf',
  storageKey, originalName, mimeType, sizeBytes, sha256,
  validation: { ok: boolean, errors: string[] },
  dxfInfo?: { units, unitSource: 'insunits'|'user'|'guess', layers: [{ name, entityCounts, color }], bbox },
  raster?: { widthPx, heightPx, derivedFromPdfPage?: number, rasterKey },
  scale?: { mmPerPx: number, method: 'user_two_point' },
  createdAt
}
```

`sd_floorplan_versions` (immutable)
```ts
{
  _id, projectId, version: number, parentVersionId?,
  createdBy: 'system'|'user', changeNote?,
  document: FloorplanDocument,
  validation?: ValidationReport,
  createdAt
}
// unique index { projectId, version }
```

`sd_jobs`
```ts
{ _id, projectId, sourceId?, kind, status: 'queued'|'running'|'done'|'failed',
  progress: number, result?, error?: { code, message }, attempts, createdAt, startedAt?, finishedAt? }
```

Forward-compatibility rules (for Phases 4–10): a design will reference `floorplanVersionId` and surface IDs; BOM line items will reference surface/item IDs; add `createdBy`, `updatedBy`, timestamps and an audit-log pattern from day one. Do not add design/quote tables now.

### 6.4 State machine

| From | Event | To | Guard |
|---|---|---|---|
| draft | upload complete and valid | source_uploaded | source.validation.ok |
| source_uploaded | job enqueued | processing | — |
| processing | job done | layout_review | floorplan version exists |
| layout_review | "generate 3D" | model_review | ceilingHeightMm set; no blocking validation errors |
| model_review | validation fails | validation_failed | report has errors |
| validation_failed | user edits | model_review | new version saved |
| model_review | validation passes | ready_for_design | report has zero errors; all structural alerts resolved; all rooms typed |
| any pre-design | "upload again" | draft | clears current source, keeps history |

Transitions go through a single server-side function that enforces the guards. The client never sets `status` directly.

### 6.5 Validation report

```ts
interface ValidationReport {
  passed: boolean;
  issues: { code: IssueCode; severity: 'error'|'warning'|'info'; message: string; ref?: { type: 'wall'|'node'|'room'|'opening'|'structural'; id: string }; point?: Point }[];
}
```

Initial rule set:

| Code | Severity | Rule |
|---|---|---|
| `NO_CEILING_HEIGHT` | error | Level has no ceiling height |
| `OPEN_ROOM_LOOP` | error | Wall graph has a gap, so a space cannot be closed (point at the gap) |
| `DANGLING_WALL` | warning | Wall endpoint touches nothing |
| `OVERLAPPING_WALLS` | error | Collinear walls overlap beyond tolerance |
| `ZERO_LENGTH_WALL` | error | |
| `WALL_TOO_THIN` / `WALL_TOO_THICK` | warning | Outside 50–600 mm |
| `ROOM_TOO_SMALL` | warning | Area < 1.0 m² or any side < 600 mm |
| `ROOM_UNTYPED` | error (at final validation) | |
| `OPENING_OUT_OF_WALL` | error | Opening extends beyond wall length |
| `OPENINGS_OVERLAP` | error | Two openings overlap on one wall |
| `OPENING_TOO_LARGE` | warning | Opening taller than wall or wider than 4 m |
| `STRUCTURAL_UNRESOLVED` | error (at final validation) | Any `suggested` element remains |
| `SCALE_SUSPICIOUS` | warning | Overall bounding box outside 2–200 m |

Tolerance defaults are configurable constants in shared geometry module (snap tolerance default 10 mm; merge tolerance for parallel-line walls described in Section 8).

## 7. API contract (3A)

Base: `/api/v1/scan-design`. Auth: none in local prototype. Every nested resource must belong to the specified project; this is integrity checking, not authorization. Errors use: `{ error: { code, message, details? } }`.

| Method | Path | Purpose |
|---|---|---|
| POST | `/projects` | `{ name, propertyType }` → project |
| GET | `/projects` | List caller's projects (paginated) |
| GET | `/projects/:id` | Project + current source summary + status |
| PATCH | `/projects/:id` | Rename, change property type (pre-design only) |
| POST | `/projects/:id/sources/presign` | `{ fileName, mimeType, sizeBytes }` → `{ sourceId, uploadUrl, headers }` (limits enforced here) |
| POST | `/projects/:id/sources/:sourceId/complete` | Server verifies the object, magic bytes and size, then enqueues inspect/rasterize → `{ jobId }` |
| GET | `/projects/:id/sources/:sourceId` | Source metadata (layers, units, raster info) + short-TTL signed URLs |
| POST | `/projects/:id/sources/:sourceId/scale` | Raster: `{ pointA, pointB, realDistanceMm }` |
| POST | `/projects/:id/sources/:sourceId/normalize` | DXF: `{ layerMap, units, options }` → `{ jobId }` (produces floorplan version 1) |
| GET | `/projects/:id/floorplan` | Latest version `{ version, document, validation? }` |
| GET | `/projects/:id/floorplan/versions` | Version list (metadata only) |
| POST | `/projects/:id/floorplan/versions` | `{ baseVersion, document, changeNote? }` → new version. **409** if `baseVersion` is not latest. Server re-validates the schema. |
| POST | `/projects/:id/floorplan/validate` | Runs validation on latest version → report (and saves it) |
| POST | `/projects/:id/transitions` | `{ to }` → performs a guarded transition (Section 6.4) |
| GET | `/projects/:id/events` | SSE: `job.progress`, `job.done`, `job.failed`, `status.changed` |

Upload limits (configurable via env): max 50 MB, allowed MIME `application/pdf`, `image/png`, `image/jpeg`, `application/dxf` / `image/vnd.dxf` / `application/octet-stream` with `.dxf` extension. Verify by **magic bytes / content sniffing**, not by extension alone.

Reject with clear error codes: `UNSUPPORTED_FORMAT`, `FILE_TOO_LARGE`, `DXF_BINARY_NOT_SUPPORTED`, `DXF_PARSE_FAILED`, `PDF_ENCRYPTED`, `PDF_TOO_MANY_PAGES`, `IMAGE_TOO_SMALL`.

## 8. DXF processing rules (for the parsing agent)

1. **Units:** read `$INSUNITS` (1 in, 2 ft, 4 mm, 5 cm, 6 m; 0 = unitless). If unitless or implausible, guess from bounding-box size and **ask the user to confirm** in the layer-picker step (`unitSource: 'guess'`).
2. **Layers:** `inspect` returns each layer with entity counts and a suggested role (`wall | door | window | column | beam | ignore`) from name heuristics (e.g. `WALL`, `A-WALL`, `DOOR`, `WIN`, `COL`, `BEAM`, `DIM`, `TEXT`, `FURN`). The user confirms or changes roles. Never silently guess.
3. **Entities handled:** `LINE`, `LWPOLYLINE` / `POLYLINE` (bulges flattened to segments with a warning), `ARC` (flattened; door swings are read as opening hints), `INSERT` (blocks resolved, with insert point, scale and rotation applied), `CIRCLE` (column candidates), `HATCH`/`SOLID` (column candidates). Ignore text, dimensions and everything else.
4. **Walls from lines:**
   - Centerline mode: each segment on a wall layer is a wall; thickness defaults to a user-set value (default 150 mm).
   - **Double-line mode (the common case):** pair near-parallel, overlapping segments whose spacing is within 75–450 mm; merge each pair into one centerline wall with measured thickness. Unpaired segments become warnings.
   - Snap endpoints within the snap tolerance; split walls at T-junctions; drop duplicates.
5. **Openings:** `INSERT` blocks on door/window layers (or gaps in double-line walls bridged by swing arcs) attach to the nearest wall within tolerance. Compute `offsetMm`, `widthMm` from block extents / gap. Unattached openings become warnings, not silent drops.
6. **Safety:** parse inside the worker with a timeout and memory cap; reject DXFs above an entity-count limit (default 500k entities) with a clear error.
7. **Output:** a `FloorplanDocument` plus a `normalizationReport` (counts, warnings, dropped entities) stored on the job result.

## 9. Babylon.js integration conventions

Decision: use **imperative `@babylonjs/core` inside a thin React wrapper**. Reasons: immediate access to the newest Babylon APIs (picking, `GizmoManager`, PBR), no dependency on a third-party reconciler, and the Design Studio will need fine control over the scene. `react-babylonjs` and Reactylon are **not** used. The official `babylonjs-hook` package may be used for boilerplate if the team prefers.

Rules:

1. **React owns UI state; Babylon only renders.** The viewer component takes `scene: SceneModel` (plain data) plus props (`selection`, `sectionMode`, `onPick`) and emits events (`onPick({ kind, id, side? })`, `onReady`). No React state inside the engine, no engine objects in React state.
2. **Two-layer design:**
   - shared scene module: `buildSceneModel(floorplan, options): SceneModel` — pure, unit-tested, no Babylon import. Output is plain geometry descriptors (polygons, extrusions, holes, materials by role).
   - `viewer3d`: `applySceneModel(babylonScene, model)` — the only Babylon-specific code. Swapping engines later should only touch this layer.
3. **Lifecycle:** create engine/scene in `useEffect`, dispose scene and engine in cleanup, remove resize listeners, and be safe under React `StrictMode` double-mount (idempotent init). Do not recreate the engine on prop changes; update the scene instead.
4. **Tree-shake imports:** import from `@babylonjs/core/...` subpaths; avoid the `babylonjs` UMD bundle.
5. **Mesh identity:** name meshes `wall:{id}:A|B|top|end`, `floor:{roomId}`, `ceiling:{roomId}`, `column:{id}`, `beam:{id}`, `opening:{id}`. Set `mesh.metadata = { kind, id, levelId, side? }`. Picking reads `metadata`, never parses names.
6. **Geometry:** wall faces are generated in the pure layer as polygons with holes (openings) and triangulated with `earcut`. Junctions (L, T, X) must render cleanly with no gaps or z-fighting (mitre or overlap strategy documented in the code). Floors/ceilings come from room polygons. Columns/beams render as boxes.
7. **Camera/UX:** `ArcRotateCamera`; "Fit to model"; toggle ceiling / hide upper levels; top-down 2D-like preset; hover/selection highlight via `HighlightLayer` or an edges rendering option.
8. **Performance:** merge meshes by material and level where picking is not needed; freeze static materials/meshes; target a smooth experience for a ~60-wall plan on a mid-range laptop; dispose geometry on rebuild.
9. **Regeneration:** a floorplan change recomputes the `SceneModel` and diffs against the current one by ID (add / update / remove). Full rebuild is acceptable for 3A if it is fast, but the API must not preclude diffing.

## 10. Conventions

- **Code:** TypeScript strict, ESLint and Prettier with standalone configuration. No `any` in contracts. Validate every external input with zod at the API boundary.
- **Pure functions** in shared geometry module and shared scene module have unit tests and no side effects.
- **Tests required:** unit tests for geometry, validation, DXF normalization (using fixtures), API route tests, one Playwright e2e per path (DXF, raster-trace).
- **Fixtures:** DXFs generated from code plus 2–3 realistic anonymized DXFs. Commit expected normalized JSON as golden files.
- **Security:** project/resource consistency checks; local-only deployment; presigned URLs with short TTL; verify actual size/type on completion (PUT does not guarantee a size range); content sniffing; worker timeouts and memory caps; no user-supplied paths; rate limiting on upload endpoints; optional virus-scan hook (feature-flagged, no-op by default). Never log file contents.
- **Observability:** structured logs with `requestId`, `projectId`, `jobId`. Job errors carry stable codes.
- **UX requirements:** every async step shows progress and a recoverable error; every wizard step is resumable; destructive actions (re-upload) confirm first; keyboard accessible controls; mobile-responsive dashboard (editor may be desktop-first).
- **Git:** small commits per agent; conventional commits; no unrelated formatting changes; no changes outside owned paths without a note in the PR.
- **Dependencies:** justify every new dependency in the PR (license, size, maintenance).
- **Do not guess business rules.** If a requirement is missing or contradicts this file, write the assumption in the PR description and `docs/sd/ASSUMPTIONS.md` and continue with the safest choice.

## 11. Assumptions and integration boundaries

- One file = one floor in 3A; multi-floor editing deferred. Schema remains level-aware.
- 50 MB upload cap, 20 PDF pages, first page default with page selection; configurable. Suggested ceiling height 2700 mm, explicit confirmation required.
- RustFS and Redis are external local dependencies; provide `.env.example` and setup instructions, do not replace existing containers. MongoDB URI configurable.
- Design Studio placeholder shows validated model; no materials, catalogue, quotations or AI implementation.
- No public deployment until authentication, authorization and tenant isolation are implemented.
- Future Python service consumes a versioned extraction request (source key, format, scale hints) and returns canonical floorplan candidates plus confidence, provenance and warnings. No Python runtime or service in 3A. CubiCasa5k is not a 3D converter; verify dataset and weights licenses separately before commercial use.

## 12. Contract clarifications for implementation

- Source inspection is not normalization. Add `source_review` status after successful inspection/rasterization; DXF normalization or raster calibration creates the first floorplan version and transitions to `layout_review`. Raster tracing starts with an empty calibrated level. Failed jobs retain a recoverable stage and error; retries are idempotent. Add explicit retry and PDF page selection endpoints and a layer-preview payload (bounded vector primitives) to the API contract.
- `POST /floorplan/validate` accepts `baseVersion` and `stage: review | final`; reports are bound to the exact immutable version, stored separately or as append-only validation records. Final readiness requires a passing report for the current version. Review does not require room labels or resolved structural suggestions. Any edit invalidates readiness. Geometry errors must not be bypassed by client status changes.
- Worker jobs carry projectId, sourceId where applicable, baseVersion where applicable, and jobId. Reject stale job results after re-upload or edits. Use atomic compare-and-set or MongoDB transactions (document replica-set requirement if used) for version publication. Do not silently overwrite on conflict.
- Add explicit source reset and job status endpoints; SSE reconnect fetches current state. Browser uploads use presigned PUT with actual size/type verification; enforce limits before processing, clean rejected objects. Use a local-only API bind and explicit CORS origins.
- Underlay calibration points are pixels; convert to millimetres before storing wall geometry. Room detection and structural suggestions run on normalization and geometry edits; preserve confirmed/dismissed decisions and room IDs where possible. Unknown structure is not a safety certification. Opening height exceeding wall height is a blocking geometry error.
- Store raw source bytes immutably; derived metadata may be updated. Geometry versions are immutable. Server recomputes derived room geometry rather than trusting client values. Final 3D is generated from the validated version, not an image or independently edited mesh.
- Resolve any conflict with earlier sections in favor of this section. Agent 0 freezes the exact schemas, API payloads, queue contracts, scene descriptor interfaces and fixtures before other agents implement against them.
