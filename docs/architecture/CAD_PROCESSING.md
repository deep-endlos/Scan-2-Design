# CAD processing in Phase 3A

For the Linux CAD V2 opt-in path, see [CAD integration](../reports/cad-v2/CAD_INTEGRATION_REPORT.md). This page describes the retained Phase 3A compatibility implementation and assisted raster flow.

The same versioned floorplan drives the 2D editor, 3D renderer and validation. A source file belongs to one project and produces one ground-floor level. Coordinates are stored in millimetres with plan Y up. [Floorplan contract](../../shared/src/contracts/floorplan.ts)

```mermaid
flowchart LR
    A[Signed source upload] --> B[Worker inspection]
    B --> C[Units and layer roles confirmed]
    C --> D[Worker normalization]
    D --> E[Immutable floorplan version]
    E --> F[Konva editor]
    F -->|Save with base version| E
    E --> G[Shared scene model]
    G --> H[Babylon viewer]
    E --> I[Version-bound validation]
    I --> J[Design Studio handoff]
```

| Stage | Implementation and extension point |
| --- | --- |
| Intake and jobs | The API reserves a project-scoped signed PUT, verifies the uploaded bytes and keeps the verified source immutable. The source processor runs parsers in a resource-limited worker thread and publishes against the current source and retry generation. [API](../../backend/src/api/app.ts) · [Upload verification](../../backend/src/storage/upload.ts) · [Job processor](../../backend/src/worker/source/processor.ts) · [Worker isolation](../../backend/src/worker/source/isolation.ts) |
| ASCII parsing and entity representation | `readAscii` checks DXF groups, structural validity and entity limits. `parseDrawing` combines that scan with `dxf-parser`, filters paper space, resolves nested `INSERT` transforms, and emits `Shape` records with entity type, layer, source reference, points, curve metadata and insert ancestry. Arc and bulge geometry is sampled. Extend the representation here when a semantic consumer needs source details. [ASCII reader](../../backend/src/dxf/ascii.ts) · [Drawing and entity model](../../backend/src/dxf/drawing.ts) |
| Inspection and layer roles | `inspectDrawing` computes layer counts, bounding box, unit provenance, role suggestions and a bounded line/polyline/circle preview. The Konva layer picker submits a confirmed role for every inspected layer, drawing units and the wall mode. [Inspection](../../backend/src/dxf/drawing.ts) · [Source contract](../../shared/src/contracts/source.ts) · [Layer picker](../../frontend/src/editor2d/DxfLayerPicker.tsx) |
| Wall normalization | `normalizeDrawing` converts confirmed units to millimetres, filters by role, removes duplicates and selects centerline thickness or `pairWallFaces` for measured thickness. `wallTopology` extends qualifying face junctions, snaps edges and splits intersections. It reports unpaired or dropped segments. [Normalization](../../backend/src/dxf/normalize.ts) · [Wall pairing and topology](../../backend/src/dxf/walls.ts) |
| Opening recognition and attachment | The normalizer aggregates door and window `INSERT` geometry and collects door swing arcs. `bridgeDoorGaps` evaluates candidate collinear runs, and `attachOpenings` fits hints to a wall in along/across coordinates. The output carries the wall ID, offset, width, height and sill. Incompatible hints produce warnings. New recognition strategies can produce `OpeningHint` records and reuse the attachment checks. [Hint creation](../../backend/src/dxf/normalize.ts) · [Bridging and attachment](../../backend/src/dxf/openings.ts) |
| Structural suggestions | DXF shapes on assigned structural layers produce source hints. The worker and the shared structural module combine those hints with layout heuristics. The editor lets the user confirm or dismiss suggestions, and server derivation preserves those decisions during edits. [Normalizer](../../backend/src/dxf/normalize.ts) · [Heuristics](../../shared/src/geometry/structural.ts) · [Edit derivation](../../backend/src/api/derive.ts) |
| Canonical version and room topology | The worker validates the normalized document, derives room geometry and structural suggestions, and publishes the first immutable floorplan version. Room detection aligns and nodes the wall graph, walks half-edges and offsets faces to room interiors. On edits, the API rederives geometry and uses overlap matching to retain room identity and metadata where possible. [Source publication](../../backend/src/worker/source/processor.ts) · [Wall graph](../../shared/src/geometry/wall-graph.ts) · [Rooms](../../shared/src/geometry/rooms.ts) · [Room overlap](../../shared/src/geometry/room-overlap.ts) · [Edit derivation](../../backend/src/api/derive.ts) |
| Konva 2D | The source picker displays bounded preview primitives. The editor draws canonical walls, openings, room polygons and structural elements with the shared wall alignment and a viewport Y flip. Edits go through commands and versioned saves. Raster calibration converts picked pixels to millimetres before wall tracing. [Canvas](../../frontend/src/editor2d/PlanCanvas.tsx) · [Drawing](../../frontend/src/editor2d/PlanDrawing.tsx) · [Coordinates](../../frontend/src/editor2d/coordinates.ts) · [Commands](../../frontend/src/editor2d/commands.ts) |
| Babylon.js 3D | `buildSceneModel` derives aligned wall surfaces and openings, room floors and ceilings, and confirmed structural geometry. The viewer applies the descriptors and picks by stable entity metadata. [Pure scene builder](../../shared/src/scene/index.ts) · [Wall geometry](../../shared/src/scene/walls.ts) · [Mesh application](../../frontend/src/viewer3d/applySceneModel.ts) |
| Validation and handoff | The shared validator checks topology, scale, walls and openings. Final validation also requires room types and resolved structural suggestions. The worker pins the report to the submitted version. The server checks the current version, its report and the transition guard before the UI opens Design Studio. [Validation rules](../../shared/src/geometry/validation.ts) · [Worker](../../backend/src/worker/validate.ts) · [Repository](../../backend/src/repositories/scan-repository.ts) · [Project flow](../../frontend/src/pages/ProjectPage.tsx) |

## Extension boundaries

- **DWG ingestion.** Add a worker-side adapter behind source sniffing and inspection. Evaluate parser or converter licensing, runtime isolation and supported versions before selecting an implementation. Keep original bytes immutable and preserve provenance for a derived representation. The adapter should emit reviewed units, source entities and geometry candidates that can go through the existing version and validation path.
- **CAD annotations.** Extend the drawing representation and bounded preview contract for selected diagnostic annotations such as `TEXT`, `MTEXT` and dimensions. Keep authoring coordinates and transient annotations with the source. A separate room-label matching step can use canonical room polygons and require review before changing saved metadata.
- **Multiple floors.** Add source review of model-space regions, explicit user assignment to floor names and elevations, and per-region normalization. The floorplan contract is level-aware. Review the worker publication, 2D editor selection and validation of each level before enabling multiple floors. Preserve level and entity IDs across repeat normalization.
- **Raster extraction.** The existing `RasterExtractor` adapter currently returns an unsupported result. A future implementation can propose geometry from the calibrated source and include confidence and provenance for review. Pixel coordinates stay at the source/underlay boundary. [Raster extractor](../../backend/src/worker/source/raster-extractor.ts)

The [CAD improvement backlog](cad-v2/CAD_IMPROVEMENT_BACKLOG.md) records the fixtures and behavior needed to evaluate these changes.
