# CAD V3 normalized evidence interface

Agents 16 and 17 can consume verified CAD primitives from `cad_engine.ingest.normalization`. Each primitive links to its original V1 ingestion record, artifact hash, DXF handle and INSERT ownership path. Wall faces, opening strokes and structural footprints are input evidence for downstream extraction.

## Entry points

```python
from cad_engine.ingest.normalization import NormalizedEvidence, normalize_drawing, normalize_dxf

evidence: NormalizedEvidence = normalize_dxf(input_path, request, observe=stage_observations.append)
wall_inputs = [
    row for row in evidence.records
    if row.disposition == "accepted" and row.semantic.role == "wall" and row.paths_mm
]
```

- `normalize_dxf(path: Path, request: Request, *, observe: StageObserver | None = None) -> NormalizedEvidence` uses the existing verified ASCII DXF reader with the given V1 artifact and overrides. The optional callback receives a `StageObservation` after each stage. A controlled ingestion failure emits a failed `read` observation, then raises the existing `EngineError`.
- `normalize_drawing(drawing: IngestedDrawing, overrides: Overrides | None = None, *, observe: StageObserver | None = None) -> NormalizedEvidence` reuses a drawing returned by `cad_engine.ingest.reader.read_dxf` or `cad_engine.ingest.read_dxf`. It requires the reader's verified internal artifact metadata. Plain V1 dictionaries remain valid for existing V1 entrypoints.
- `cad_engine.ingest.units.resolve_units` provides unit decisions and the existing V1 inspection projection. `cad_engine.extraction.classification.classify_evidence` provides role evidence. The normalization entry points run those functions and share their geometric observations.

## Records and coordinates

| Python field or type | Meaning |
|---|---|
| `NormalizedEvidence.source: SourceIdentity` | SHA-256, size and revision for the verified DXF bytes. For a DWG-derived DXF, `source_kind` and `original_sha256` carry the upstream conversion lineage from the request. This read verifies the derivative bytes. |
| `unit: UnitDecision` | Selected `unit` or `None`, confidence, stable reason, evidence by family, five ranked alternatives, and whether the spatial search reached its limit. `UnitSample` reports measured drawing-unit lengths, candidate units supported by each sample, source refs and, for dimensions, the displayed magnitude converted to mm. |
| `transform: CoordinateTransform | None` | If scale is selected, `origin_wcs` is the ingested model-bounds minimum, or `(0, 0)` for an empty model. Local coordinates are `(WCS - origin_wcs) * mm_per_drawing_unit`. `to_mm(Point) -> XY` and `to_wcs(XY) -> Point` use X right and Y up. The inverse is subject to floating-point precision. |
| `region: RegionDecision` | `selected` with supplied WCS bounds or `unresolved` with no bounds. When a region is selected, entirely outside bounds are excluded and uncertain edge intersections are retained as `region_boundary` for review. Complete paths keep their original extent. |
| `records: tuple[EvidenceRecord, ...]` | One row for each emitted V1 ingestion record. `source` is the original `CadEntity` union with WCS paths, hatch rings, text anchor or dimension information as applicable. `id` is the V1 SHA-256-derived entity identifier. `source_refs` exposes the row's own source ref followed by exact duplicate refs, where present. |
| `details: EntityDetails | None` on each row | Reader provenance, including owner handle, style, dimension details and `authored_arc` for supported ARC entities. The authored arc preserves OCS center/extrusion, radius in authored units and angles in degrees. Use the authored arc and INSERT chain to interpret curves under nonuniform scaling. |
| `paths_mm: tuple[MetricPath, ...]` | With a selected unit, metric points mirror the source path/ring count and vertex order. For hatches the first ring is the exterior and following rings are holes, as emitted by the reader. `closed` is explicit. `anchor_mm` covers applicable annotation/dimension points. `arc_center_mm` is supplied for circular WCS arcs. Unresolved scale leaves metric fields empty. |
| `insert_chain(EntityRef)` | One cumulative block-to-WCS affine matrix per INSERT step, outermost first, encoded as 16 floats in ezdxf `Matrix44` order. The key consists of each step's handle, MINSERT row and column. Missing transform entries are `None`. Attached ATTRIB anchors use the containing INSERT coordinate convention and are already evaluated in the WCS record. |
| `semantic: RoleDecision` | Optional role, confidence, reason and typed signals. A signal identifies its origin and may link to other evidence IDs. Lexical and geometric signals remain available when roles conflict. `supporting_ids` are bounded examples of corroborating geometry. |
| `disposition` and `reason` | `accepted` admits a hypothesis, `unresolved` preserves uncertain evidence, `excluded` covers out-of-scope geometry, decorations, metadata or exact duplicates, and `rejected` retains references and parser reasons for invalid/unsupported geometry. |

Evidence is read-only by convention, including nested V1 dictionaries. Rows are sorted by stable entity ID. IDs are stable for the same verified bytes, handle, INSERT instance path and record ordinal. They can change after saving or converting a drawing. `duplicate_of` points to the lowest-ID representative for exact, equivalent geometry on the same effective layer and with the same decision, entity type and arc center. Open paths match in either direction. Closed paths also match across a cyclic start change when the minimum vertex is unique. Source rows remain accessible through their IDs. The interface preserves vertex positions, gaps, short strokes and separate paths.

Use `source_refs` from every contributing row when combining primitives. Use the original V1 refs for the frozen `direct`, `derived_from` and `supported_by` trace relations. Filter on disposition and role, check `transform` before metric work, and apply the downstream region decision as appropriate. An accepted primitive is a candidate for reconstruction. Text, dimensions and staircase evidence remain accessible without entering the wall or opening inputs.

## Unit resolution

1. An explicit choice wins. A supported `$INSUNITS` value is preserved unless direct dimension evidence disagrees or the two strong geometric families independently converge on a contradictory scale. Explicitly suffixed dimensions must agree with their model-space measured geometry, within half a displayed increment capped at 5%. Non-unit dimension style length multipliers, paper space and dimensions inside INSERTs are excluded from the scale decision. Confirmed inch dimensions continue to work on 704.
2. Matched door swing and leaf measure a single door-width family. A plausible named swing without a matched leaf provides weaker support. The swing spans about 60–110 degrees and a matching leaf endpoint and pivot must be within 4% of the radius. Wall-thickness evidence comes from aligned, near-parallel strokes in a wall context. The face pair must overlap at least 65% of the longer stroke and be at most about 2° apart. Candidate intervals are 600–1,200 mm for door width and 75–450 mm for wall thickness.
3. Measurements within 2% of a representative size use one pattern. Each geometry family contributes once per candidate. A unit must fit at least two-thirds of the distinct patterns to gain that family's support. Repeated separate wall-layer rectangles use their short side, in the 2,400–15,000 mm interval. Extents prefer named-wall bounds and otherwise use ingested model bounds. Extents use a minimum span of 1,800 mm and a maximum span of 200,000 mm.
4. A geometry-only automatic choice requires a unique common unit from strong door and named wall evidence, plausible extents, a completed search, and either a repeated-layout match or at least two distinct supporting wall-thickness groups. An unsupported nonzero header, conflicting sources, or weaker evidence remain review outcomes. Both strong geometric families must have supporting alternatives to produce a geometric contradiction.
5. Ranking is explanatory. User evidence contributes 200 points, the header and each consistent dimension group contribute 100 each, strong geometric families contribute 4 each, and weak families contribute 1 each. A strong observation with alternatives deducts its weight from unsupported candidates. Ties use mm, cm, m, in, ft order. Scores express heuristic support and have no probability interpretation. The wire projection keeps the V1 candidate structure. Imperial formatting by itself keeps the V1 inch hint and requires review.

## Role resolution

The lexer uses Unicode word tokens and accent folding. It reads effective layer, authored layer and nested block names and recognizes architectural terms used in English, Spanish, Portuguese, French, German and Italian, plus selected Cyrillic wall, window and door terms. User role overrides are case-insensitive on the effective layer. Ignored layers are excluded, and typed text/dimensions retain their annotation class.

Wall, door, window, column and beam names must fit a supported entity shape. Furniture, plumbing and other decorative context cannot seed geometric hypotheses. Conflicting architectural and decorative signals keep the entity unresolved. A named wall arc or a shape carrying two distinct architectural roles is subject to review.

The fallback for unlabelled strokes uses a swing with a matching leaf and two near-parallel faces near its hinge. With scale selected, the fallback uses a 500–1,500 mm swing radius, 50–650 mm face spacing and at least 1,000 mm overlap. Standalone arcs, parallel pairs and closed footprints on arbitrary layers stay unresolved. Window, structural and stair hypotheses on arbitrary layers require additional evidence from their downstream modules or a user decision where the V1 override supports the role.

## Diagnostics and wire compatibility

`stages` has up to four completed observations. Read counts one input artifact and the number of emitted records. Unit inference counts input records, selected scale and five scale alternatives. It includes time spent gathering shared geometric observations. Classification reports accepted/excluded/unresolved semantic counts and the shared spatial candidate count. Normalization reports the final disposition partition, including exact duplicates and rejected geometry. A 50,000 spatial-query-candidate limit bounds this evidence pass. Reaching it disables geometry-only unit selection and automatic fallback roles.

`review_reasons` carries unresolved unit, region and role states and the search-limit condition. `diagnostics` gives counts and up to 20 example refs per disposition reason. Unit observations bound samples and refs, and role signals bound supporting IDs. Source records, raw measurement samples, layer/block names and annotation text stay within the private process. Diagnostic consumers can log aggregate stage counts and reason codes.

Agent 18 can map the `read`, `unit_inference`, and `classification` rows to the frozen trace stage names in [CAD_V3_CONTRACTS.md](CAD_V3_CONTRACTS.md). `normalization`, exclusion/unresolved counts, error codes and unresolved decisions are local evidence. A shared trace projection must follow the frozen schema, size ceiling and publication rules. The current V1 worker request/response shape, canonical floorplan and extraction entrypoint use their existing interfaces. The V3 classification and record-stream consumer wiring belongs to downstream integration.

## Synthetic fixtures

The input fixture declares authored straight lines, arcs and closed paths with a nominal mm geometry. `add_fixture` in `cad-engine/tests/test_v3_units_classification.py` writes those as DXF entities and maps fixture keys to real handles. Release-independent assertions use the paired output JSON for unit decision, provisional region, disposition and role by key, and short-stroke duplicate provenance. The test also loads equivalent drawings in all five units and verifies nested INSERT transforms on a separate generated drawing.

- [Synthetic input](../../../cad-engine/tests/fixtures/normalization/evidence-input.json)
- [Expected downstream output](../../../cad-engine/tests/fixtures/normalization/evidence-output.json)
- [Executable fixture tests](../../../cad-engine/tests/test_v3_units_classification.py)
