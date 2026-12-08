# CAD V3 frozen interfaces and benchmark protocol

Status: Agent 14 foundation freeze, 2026-12-08. This document freezes the additive CAD V3 evidence and benchmark interfaces needed before tuning. Existing V1 floorplan and CAD worker wire contracts remain authoritative unless a downstream change is approved and versioned.

## Compatibility baseline

The current worker protocol is `CAD_ENGINE_SCHEMA_VERSION = 1`. Requests carry artifact identity and optional unit, wall mode, WCS region and layer-role choices. Responses are typed `ok`, `review_required` or `error`; diagnostics contain a stable code, stage, severity, count and bounded source examples. The worker validates the response and exact request context before accepting it.

Current V1 floorplans persist stable IDs and provenance for walls, but `Opening` has no source references. Structural elements require numeric bottom/top elevations. The existing `shared/src/geometry/structural.ts` assigns a 2700 mm default top when none is measured. These limits mean V1 cannot prove opening source lineage or encode unknown structural elevation. Do not silently widen or reinterpret the V1 document.

## Additive extraction trace

The CAD V3 worker response should add an optional, strict `trace` object to a successful extract response. It is optional so current V1 workers and stored V1 results remain readable. `trace.schemaVersion` versions this sidecar independently from the floorplan.

```ts
interface CadExtractionTraceV1 {
  schemaVersion: 1;
  sourceSha256: string;
  selected: {
    unit: "mm" | "cm" | "m" | "in" | "ft";
    unitEvidence: "header" | "dimension" | "geometry" | "user";
    wallMode: "centerline" | "double_line";
    regionWcs: { min: Point; max: Point };
  };
  stages: Array<{
    name:
      | "read"
      | "unit_inference"
      | "classification"
      | "region_selection"
      | "wall_reconstruction"
      | "opening_association"
      | "structure_detection"
      | "room_polygonization"
      | "validation";
    elapsedMs: number;
    inputCount: number;
    outputCount: number;
    rejectedCount: number;
    candidateCount?: number;
  }>;
  elements: Array<{
    kind: "wall" | "opening" | "structural" | "room";
    id: string;
    sourceRefs: CadEntityRef[];
    relation: "direct" | "derived_from" | "supported_by";
  }>;
  unresolved: Array<{
    code: string;
    sourceRefs: CadEntityRef[];
    messageKey: string;
  }>;
}
```

Rules:

- `sourceSha256` must match the verified artifact identity. `CadEntityRef` must retain handle and INSERT path; never identify a source entity by display order.
- Each emitted wall, opening and structure has an entry, including all supporting refs where several source entities combine. A derived room points to boundary wall IDs in the document and may list source refs only when direct support exists.
- Rejected and ambiguous candidates stay represented in bounded diagnostics/`unresolved`; do not silently drop them or put full annotation/source contents in logs.
- Persist the trace on the immutable floorplan version or immutable job result referenced by that version, never by mutating the canonical document. The persistence owner verifies project, source, job, version and source hash together.
- `stages` is an observation contract, not a performance claim. Queue waiting and total job time are worker/API observations outside the Python stage array. Bounds: at most 16 stage rows, safe nonnegative integer milliseconds/counts, and the existing 8 MiB response ceiling.
- `review_required` remains a completed semantic decision. It must retain the selected choices and unresolved evidence so a user can resume; it is not converted to a generic failure.

### Structural vertical evidence blocker

Introduce a versioned sidecar entry for each structure:

```ts
type VerticalEvidenceV1 =
  | { status: "measured"; bottomMm: number; topMm: number; sourceRefs: CadEntityRef[] }
  | { status: "unknown"; reason: "source_is_planar" | "no_elevation_data"; sourceRefs: CadEntityRef[] };
```

The current V1 canonical `StructuralElement.elevation` is required numeric data. Therefore CAD V3 must not treat a default or heuristic elevation as source evidence, validation, or verified door clearance. A later implementation that needs unknown values inside the canonical document must version and migrate the floorplan/scene boundary before publishing such documents. Until that interface is approved, unknown-height structure cannot pass a 3D clearance acceptance gate. This is an explicit architecture blocker, not permission to invent Z values.

## Ground-truth manifest and record

Keep private drawings, truth files, source images, derived captures and identifying annotations outside Git. Commit only synthetic or explicitly redistributable fixtures. A local manifest row identifies a source by hash and contains no credentials or absolute user paths.

Required manifest fields:

```ts
interface CadBenchmarkManifestRowV1 {
  schemaVersion: 1;
  fixtureId: string;
  source: { sha256: string; sizeBytes: number; revision: string; kind: "dxf" | "dwg" };
  split: "development" | "held_out";
  access: "synthetic" | "redistributable" | "private_local";
  category: "rectangle" | "house" | "1bhk" | "2bhk" | "3bhk" | "4bhk" | "villa" | "irregular" | "office";
  truthSha256: string;
  review: { status: "independently_reviewed" | "pending"; method: string; reviewedAt?: string; reviewerKey?: string };
}
```

The separate truth record is in canonical millimetres and includes the verified source hash, source-space region, scale decision and evidence, source refs, wall centerline endpoints/thickness/connectivity, openings with kind/host-wall/source refs/endpoints/width, structural footprint and measured-or-unknown vertical extent, room polygons/holes and optional label/type, plus explicitly excluded/unsupported source refs and reason. The truth reviewer must not use the engine under evaluation to generate or repair expected geometry. A pending review blocks scoring and release acceptance.

## Scoring protocol frozen before tuning

- Score each supported drawing independently. One-to-one maximum-cardinality matching is performed first; among equal-cardinality assignments choose minimum summed geometric error, then stable ID order. Do not reuse one prediction for multiple truth elements. Unmatched predictions are false positives and unmatched truth is false negative. Zero denominators are `N/A`, never zero or 100%.
- Walls match by unoriented endpoints with maximum endpoint error at most **20 mm**. Report precision/recall, endpoint mean/p95/max, thickness absolute mean/p95/max (target **25 mm**), and connectivity separately. Thickness does not excuse a positional miss.
- Junctions match within **20 mm** with equal incident degree. Report adjacency/topology accuracy separately from wall counts.
- Door/window openings match by kind and both unoriented endpoints within **25 mm**. Report precision/recall, width absolute error, along-wall position error, and host-wall correctness independently. An opening on the wrong wall is an attachment failure even if its XY aperture is close.
- Structural footprints match by kind, center within **25 mm**, and each unoriented plan dimension within **25 mm**. Score vertical extents only where independently measured truth exists; unknown elevation must be reported as unknown, not compared to a guessed value.
- Rooms use one-to-one polygon IoU **>= 0.95**, including holes. Report each truth/prediction IoU, precision/recall, connectivity, unmatched rooms and exact optional label/type accuracy. Do not omit rooms without text.
- Unit inference is exact against reviewed source truth. A deliberate `review_required` outcome for ambiguous evidence is counted separately from a wrong automatic selection.
- Report every fixture, category macro-average (each fixture equal weight), all-fixture macro-average, minimum fixture score and failures. Also report micro counts for audit only. Never let aggregate averages hide a zero-recall drawing.
- Terminal-state success, worker timeout/crash/retry, runtime, memory, candidate counts, unsupported inputs, and rendering checks are separate metrics. An explicit review decision is terminal for job reliability but is not an extraction success.

Release thresholds remain proposals from the acceptance document until the supported categories and truth set are approved: terminal jobs 100%, successful supported extraction >=95%, wall/door/window precision and recall >=95%, room IoU >=0.95, position error target <=20 mm, zero known silent corruption, typical residential extraction target near 15 s. Missing independent truth blocks the corresponding accuracy claim.

## Benchmark run record

Every run records manifest/truth hashes, code commit and image digest, Python/ezdxf/Shapely/GEOS/Node versions, OS/CPU/RAM/cgroup limits, queue configuration, warm/cold state, exact command, request choices, terminal state/error, stage timing, total elapsed time, peak RSS, and candidate/input/output counts. Measure cold and warm runs separately with at least seven fresh isolated runs for stable p50/p95; retain per-run rows. A timeout is an explicit failed terminal outcome, not an excluded sample. Do not benchmark on the live queue while unrelated jobs are active.

## Existing contract compatibility tests

Do not change CAD V2 contract version 1 as part of V3 trace addition. Continue `shared/src/contracts/cad-engine.test.ts`, `cad-engine/tests/test_cli_ingestion.py`, and the existing V2 shared/backend contract suites. Test that a V1 response with no `trace` still parses; test that an optional valid V3 trace round-trips; reject hash mismatch, unbounded stage/entity lists, invalid source references and impossible counters. The current V1 tests were exercised as described in `CAD_V3_BASELINE.md`; new trace compatibility tests belong with the implementation that adds the schema.
