# CAD V2 architecture

Preserve one immutable, editable floorplan per version in millimetres. Source bytes, units evidence and conversion provenance are tied to the verified source identity. CAD rendering and architectural extraction consume the same DXF but run independently. [Technology decision](../decisions/CAD_TECHNOLOGY_DECISION.md) · [Frozen contracts](CAD_CONTRACTS.md)

```mermaid
flowchart LR
  DXF[Verified original ASCII DXF] --> Artifact[Immutable verified DXF]
  DWG[Verified original DWG] --> Convert[Isolated native LibreDWG]
  Convert --> Artifact
  Artifact -->|Private signed read| Viewer[MLightCAD in React]
  Artifact -->|Local immutable input| Worker[Existing BullMQ source worker]
  Worker --> Python[Isolated Python CLI]
  Python --> Decode[ezdxf inspection and internal records]
  Decode --> Extract[Architectural rules with Shapely]
  Extract --> Gates[TypeScript schema, freshness and validation]
  Gates --> Plan[Immutable canonical version]
  Viewer <-->|Metric camera registration| Editor[Konva review and editing]
  Plan --> Editor
  Plan --> Scene[Babylon scene]
```

## Source and extraction

- Express verifies and stores immutable source bytes in RustFS. For DWG, the source worker stages the verified original, converts locally and verifies the derived ASCII DXF before making it available. Each object retains its own digest. Native ASCII DXF goes directly to artifact access after verification. Source access checks project ownership and uses short-lived signed reads. There is no CAD rendering primitive artifact in V2.
- A thin React wrapper owns MLightCAD document lifecycle, geometry, fonts, annotation display, layers, zoom/pan/fit and contrast. Load original or verified derived DXF bytes when available, including when extraction fails. Keep browser assets and fonts local where possible. Xrefs and arbitrary network resources from a drawing remain unresolved. Konva draws only canonical editable geometry. Use synchronized orthographic comparison as the supported fallback when a combined overlay is visually unreliable.
- The existing BullMQ worker stages bytes and an explicit JSON request in a fresh private job directory, invokes Python `inspect` or `extract` with fixed arguments and enforces process and output limits. Python produces one JSON result per invocation. There is no Python service, second queue, shared CAD process or browser DWG decoder.
- ezdxf produces model/paper/unknown ownership, effective layer, raw handles and nested INSERT instance paths, WCS paths, hatch boundaries, text anchors, dimension evidence and categorized exclusions. Internal records are Python-owned and testable using neutral fixtures. They are not a rendered feature cache. Shapely supports spatial indexing and geometry. Scale WCS drawing units to millimetres once. Unknown ownership, unsupported projection and out-of-region details remain outside architectural inference.
- Inspection considers metadata and dimension evidence, identifies the intended working region and wall mode where clear, and asks for targeted review when evidence conflicts. Automatic extraction starts when inspection can proceed without clarification. Preserve optional unit, wall mode, region and layer overrides without weakening entity admissibility. Door/window gaps require verified host geometry and continuity. Deduplicate outlines and hatches, preserve intentional adjacent structures, and derive room semantics from admissible text anchors inside room interiors.
- TypeScript validates Python output against the canonical schema and checks its source digest, attempt, current source and base version before publication. Reconcile rooms and structural review using current server rules. Existing version, edit, validation and Babylon paths continue to operate on canonical data. Assisted PNG/JPG/PDF calibration and manual tracing keep their existing worker and UI paths.

## Release boundary

List original, extracted and synchronized comparison on a single model space and selected region. Confirm a common camera at multiple zoom levels, asymmetric coordinates and a nonparallel landmark set. Preserve layer visibility, read-only source semantics, undo/redo and autosave. Run the exact independent rectangle and house benchmarks, human-reviewed office acceptance, and approved DWG equivalence before enabling their V2 paths. Existing dxf-parser and layer-preview artifacts remain available for the identified Phase 3A baseline or explicitly labeled compatibility path until migration is accepted. [Baseline comparison](../../benchmarks/CAD_BENCHMARK_REPORT.md) · [Acceptance gates](CAD_IMPLEMENTATION_PLAN.md)
