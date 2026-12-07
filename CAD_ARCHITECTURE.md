# CAD ingest and extraction architecture

Keep a single editable floorplan in millimetres. Source CAD and provenance belong to an immutable, separately versioned derivative tied to the source digest. The shared foundation schemas are additive. Current upload kinds, API payloads, queue payloads, Mongo documents and validation behavior retain their existing shape. [CAD contracts](shared/src/contracts/cad.ts) · [Canonical floorplan](shared/src/contracts/floorplan.ts)

```mermaid
flowchart LR
  DXF[Verified ASCII DXF] --> Decode[CAD decoding and diagnostics]
  DWG[Verified DWG] --> Convert[Isolated local DWG adapter]
  Convert --> Decode
  Decode --> CAD[Common source representation]
  CAD --> Source[Source viewer]
  CAD --> Infer[Classify model entities and select one working region]
  Infer --> Extract[Reconstruct walls and attach apertures]
  Extract --> Plan[Immutable floorplan version]
  Source --> Review[Konva source and plan review]
  Plan --> Review
  Plan --> Validate[Version-bound validation]
  Plan --> Scene[Babylon scene]
```

## Source representation and rendering

Retain `dxf-parser` 1.1.2 initially for supported entity decoding. It decoded TEXT, DIMENSION, ELLIPSE, SPLINE and nested block records present in the audit. Extend the ASCII pass for fields and entities the library omits, backed by reference cases. Compare a replacement against the same inventory, rendered primitives, units, provenance, dependency license and memory limits before adopting it. [Audit](CAD_EXTRACTION_AUDIT.md)

| Entity | Source rendering target | Evidence admissible for extraction |
| --- | --- | --- |
| LINE, LWPOLYLINE, POLYLINE/VERTEX | Finite paths, closed flags, bulge spans and line styles. Inspect 3D/mesh flags before projection. | Supported 2D model geometry after role and region checks. |
| ARC, CIRCLE, ELLIPSE, SPLINE | Bounded adaptive tessellation at drawing-error tolerance. Preserve a diagnostic where unsupported knots, weights or transforms change the result. | Arcs as swing evidence and circles as possible column footprints. Other curves require specific reviewed evidence. |
| INSERT and BLOCK | Expand authored base point, position, scale, rotation, mirror, arrays and nested OCS→WCS transforms. Track authored and inherited layer and resolve BYLAYER/BYBLOCK from parent context. | Use block names and instance footprints with layer and spatial evidence. Child geometry alone cannot authorize an architectural role. |
| HATCH and SOLID | Reconstruct closed boundary, holes and solid fill. Render a bounded pattern or an explicit boundary-only fallback with diagnostics. | Footprint support for wall/structural candidates, with outline/hatch collapse and corroboration. |
| TEXT and MTEXT | Resolve anchor, horizontal/vertical alignment, direction, font/style, height and transformed basis. Preserve safe Unicode and line breaks. Document fallback for unavailable SHX fonts, fields and inline formats. | Reviewed text inside exactly one detected room, with mapping evidence. |
| DIMENSION and LEADER | Use authored graphics block where present, retaining separately grouped annotation paths and text. Support explicitly tested primitives for missing graphics and report remaining variants. | Dimension measurements may corroborate units. Extension lines, leaders and arrows remain decoration. |
| VIEWPORT and layout ownership | Retain metadata and outline or clip model projection only when the viewport is supported. Lay out paper and model separately. | Excluded from topology. |
| Proxy objects, unsupported 3D and unresolved xrefs | Emit typed counted diagnostics and show retained safe metadata. Keep circular, oversized and unresolved expansions bounded. Never load arbitrary external references or execute drawing content. | Excluded. |

Agent 9 produces stable IDs per leaf instance, a source handle and ordered insert path, WCS geometry in drawing units and bounded diagnostic examples. Scale to canonical mm exactly once using the confirmed conversion. Use one origin for source and extracted geometry and the existing Y-up-to-screen projection. If tiles need local origins for precision, carry their WCS origin in the page metadata or coordinates and test round trips. Unit inference uses explicit units first, then measured dimension evidence and realistic candidate sizes. An unresolved or conflicting scale blocks automatic publication and asks for one real measurement.

Store paginated or spatially indexed derived vectors as project-scoped objects. Keep the manifest small and paginate by source digest, selected space and stable cursor. The page schema caps entity count at 2,000. Enforce byte, vertex, text and expansion budgets in the producer because one long path can exceed a page byte budget. Apply appropriate curve tolerances and screen culling, batch noninteractive strokes by resolved style, and load annotations as zoom permits. Report omissions per stage and type. Process source text as data. Cache by source digest, parser version and provider provenance, with project/source ownership checks and stale-job handling before exposing the result. [Manifest and page schemas](shared/src/contracts/cad.ts)

## Architectural interpretation

- **Classification.** Filter to model space and the reviewed single working region. Seed candidates from known layer synonyms, block names and entity types. Enforce type admissibility before applying role overrides. Use local topology, footprint evidence and nearby aperture/structure context to disambiguate mixed layers, model-space sheet borders and unrelated details. Expose prefilled high-confidence defaults and ask targeted questions for unit, mode, region or entity conflicts. Overrides take precedence among admissible candidates and are auditable.
- **Walls.** Score same-direction face intervals by consistent mm spacing, overlap, gap boundaries and adjacent junction evidence. Enforce 75–450 mm as the default double-line pairing band and require bidirectional face consistency, especially where multiple pairs compete. Support centerline input, continuous and interrupted double-lines, closed material outlines and hatch corroboration. Merge collinear agreeing intervals, preserve mixed thickness, bridge only verified aperture gaps, and node L/T/X junctions with the shared geometry tolerance. A plausible thickness alone is insufficient. Retain both faces and reason codes and do not emit unmatched decoration as centerlines.
- **Openings.** Group parallel window lines and closed window polylines by common spans, combine door leaf and swing arcs, and group translated/mirrored block instances. Compare candidates to actual two-sided gaps or host wall axes using along/across residuals, opening orientation and matching widths. Resolve bridge and attachment together, then split topology at junctions without placing the opening across incompatible host walls. Deduplicate coincident hints, and report competing near-junction attachments.
- **Structural footprints.** Use oriented footprint or beam-segment evidence, range checks, proximity to the reviewed building and matching insert provenance. Merge outline, hatch and equivalent block hints with footprint intersection/proximity, preserving all contributing refs. Test same-sized adjacent columns and off-region details separately. Retain confirmed/dismissed decisions across edits.
- **Rooms.** Detect room interior polygons only after topology. Match filtered text by interior anchor and polygon membership with type dictionaries and explicit ambiguity. Preserve space numbers and unambiguous labels, present uncertain candidates for review, and have server derivation preserve prior room IDs/types by existing overlap behavior. Do not set a room type from dimension text or a label outside its polygon.

## Review and publication

Source view provides layer visibility, legible theme-aware strokes, zoom about pointer, pan and fit to drawing or the selected region. In review, expose Original CAD, Extracted plan and Combined modes with one metric camera and a shared fit target. The source layer is noninteractive for edit hit testing and carries no geometry into snapping, undo history, autosave or the validator. Ensure source digest and unit choice match the version being reviewed after a source reset. [Editor coordinates](frontend/src/editor2d/coordinates.ts) · [Autosave](frontend/src/state/useAutosave.ts)

Use existing room detection, schema/integrity validation, compare-and-set publication, version-bound reports and deterministic scene generation. Test walls and aperture meshes against the same expected coordinates as the Konva plan, including an asymmetric orientation reference. Gate the new path on scored rectangle, house and human-reviewed office references. Preserve assisted raster paths and resume behavior. [Benchmark report](CAD_BENCHMARK_REPORT.md)
