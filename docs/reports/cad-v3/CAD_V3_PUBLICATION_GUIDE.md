# CAD V3 publication integration guide

Agent 19 freezes the TypeScript and persistence boundary for a verified, single-floor ASCII DXF. Production wiring remains with Agents 20 and 21. Follow the [frozen evidence contract](CAD_V3_CONTRACTS.md) and [Agent 18 qualification report](CAD_V3_AGENT18_REPORT.md) for producer semantics.

## Agent 21 worker contract

1. Reuse the existing request, scratch paths, verified DXF reader, case-specific overrides, request budget, deadlines and process cancellation. Parse with `cadPublicationEngineResponseSchema` after applying the existing 8 MiB raw response ceiling. The union accepts the frozen V1 response and the V3 extract success and review shapes. Require the V3 variant when the V3 runner was explicitly selected. The V3 success has `draft` and `trace`. The V1 success has `document`.
2. Compare the response operation and full context against the original request. Verify the trace's effective configuration fingerprint against the runner configuration and retain the exact claim overrides. Use an explicit, versioned canonical configuration encoding on both sides when generating `configSha256`. Keep verified source rendering on its existing DXF path. After a final cancellation check, call `repository.publishJob(attempt, { kind: "cad-process", publication: parsedV3Result })`. The repository revalidates the shape, byte ceiling, source SHA-256, artifact revision and size, project, source, job, attempt, base version and requested overrides.
3. Construct an initial `draft` with a single index-zero level in absolute WCS millimetres. Its `elevationMm: 0` defines the level datum. The initial ceiling is `null`. Derive the planar fields from the producer's observed geometry. Map unknown opening or structural vertical values from the evidence sidecar and leave legacy placeholder heights out of the V3 payload. A polygonal structure can keep its original footprint and holes. Preserve an available producer confidence value if it is supported by the evidence.
4. Translate producer provenance into the origin trace. Each canonical wall, opening and structure needs its authored handle and full INSERT path supports, candidate IDs, and matching canonical ID. Keep wall thickness basis and each resolved opening hypothesis's canonical host, selected aperture axis in absolute WCS millimetres and producer wall candidate or gap ID. Unresolved associations keep their hypotheses, supporting refs and competing hosts. Emit a room lineage row for each room, using its draft boundary wall IDs as the derived evidence. Keep unresolved issues and defined warning codes in `trace.unresolved`. Use bounded diagnostic aggregation with honest counts when full detail would exceed a budget. An emitted canonical element still requires its complete supporting refs. Return a controlled failure if required detail exceeds the contract.
5. For unresolved scale, region, wall policy or an unusable plan, send `cadV3ExtractReviewSchema` with `inspection`, `reasons` and `reviewEvidence`. Use `selected` only for established individual choices. Include explicit choices from the request and mark them `user`. Partial choices and localized evidence remain available on the completed job. A draft with an open room loop or localized unhosted opening may publish when it has usable, referenced metric wall geometry. It can have zero rooms. The existing validation step still decides 3D readiness.

### Success payload

This synthetic example shows one supported wall, one opening and an unknown vertical range. Real responses must come from the producer.

```json
{
  "schemaVersion": 1,
  "operation": "extract",
  "status": "ok",
  "engineVersion": "example-v3",
  "context": {
    "projectId": "project_a",
    "sourceId": "source_a",
    "jobId": "job_a",
    "attempt": 1,
    "baseVersion": null,
    "artifact": {
      "sourceKind": "dxf",
      "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "sizeBytes": 800,
      "dxfRevision": "AC1027"
    }
  },
  "diagnostics": [],
  "registration": {
    "sourceId": "source_a",
    "dxfSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "space": "model",
    "measurement": { "unit": "mm", "mmPerDrawingUnit": 1 }
  },
  "draft": {
    "schemaVersion": 1,
    "units": "mm",
    "frame": "absolute_wcs_mm",
    "level": {
      "id": "level_a",
      "name": "Ground Floor",
      "index": 0,
      "elevationMm": 0,
      "ceilingHeightMm": null,
      "nodes": [{ "id": "node_a", "x": 0, "y": 0 }, { "id": "node_b", "x": 4000, "y": 0 }],
      "walls": [{
        "id": "wall_a", "startNodeId": "node_a", "endNodeId": "node_b",
        "thicknessMm": 150, "loadBearing": null, "source": { "kind": "dxf" }
      }],
      "openings": [{
        "id": "open_a", "wallId": "wall_a", "kind": "door", "offsetMm": 1000, "widthMm": 900,
        "vertical": { "status": "unknown", "reason": "source_is_planar", "sourceRefs": [] }
      }],
      "rooms": [],
      "structural": []
    }
  },
  "trace": {
    "schemaVersion": 1,
    "sourceSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "configSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "overrides": {},
    "selected": {
      "unit": "mm", "unitEvidence": "dimension",
      "wallMode": "double_line", "wallModeDecision": "automatic", "regionDecision": "automatic",
      "regionWcs": { "min": { "x": -500, "y": -500 }, "max": { "x": 4500, "y": 500 } }
    },
    "stages": [{ "name": "read", "elapsedMs": 2, "inputCount": 4, "outputCount": 4, "rejectedCount": 0 }],
    "elements": [
      {
        "kind": "wall", "id": "wall_a", "relation": "supported_by", "thicknessBasis": "paired_faces",
        "candidateIds": ["candidate_a"], "sourceRefs": [{ "handle": "10", "insertPath": [] }]
      },
      {
        "kind": "opening", "id": "open_a", "relation": "supported_by",
        "candidateIds": ["hypothesis_a"], "sourceRefs": [{ "handle": "20", "insertPath": [] }]
      }
    ],
    "openingAssociations": [{
      "state": "attached", "hypothesisId": "hypothesis_a", "openingId": "open_a",
      "wallId": "wall_a", "wallCandidateId": "candidate_a",
      "selectedAxisMm": { "a": { "x": 1000, "y": 0 }, "b": { "x": 1900, "y": 0 } },
      "sourceRefs": [{ "handle": "20", "insertPath": [] }]
    }],
    "unresolved": []
  }
}
```

## Agent 20 reader and editor contract

Read `FloorplanVersion.cadV3.draft` for the editor, `registration` for source alignment and `traceRef` for provenance. The compatibility `document` contains the same nodes, walls and rooms plus features representable in the frozen V1 schema. Inspect `cadDraftDependencies(draft)` for the current opening and structure IDs that block the V1 3D path. An unknown elevation has an explicit reason and may carry source support. A measured range has an authored datum, a bottom and top above the bottom, and at least one source reference. A user-confirmed range has a datum and an opaque confirmation ID. Use the `level_floor` datum only when the physical reference is known. Opening elevation, structure elevation and ceiling height are independent inputs.

```ts
const saved = await repository.saveCadDraft({
  projectId,
  sourceId,
  baseVersion: current.version,
  draft: proposedCadV3Draft,
  changeNote: "Confirmed opening dimensions",
});

const origin = await repository.getCadExtractionTrace({
  projectId,
  sourceId,
  floorplanVersionId: savedVersion.id,
});
```

The edit port advances the version and keeps the origin trace reference. Keep IDs for retained items and assign new IDs for new items. Show lookup results as extraction history and compare against the current draft by ID. Dropped elements remain in origin evidence. Recomputed rooms retain IDs where the existing room matcher can reconcile them. Retries on the same successful claim return the saved result. Re-extraction can use different IDs and requires an explicit mapping to relate versions from different extraction origins.

The edit port checks the original level, source and base version. It accepts room label and type edits and recomputes geometry when nodes or walls change. Remove stale room references in a submitted draft after deleting a wall. Measured elevation can carry forward with the same feature geometry. Use a fresh confirmation ID when a user confirms changed values or geometry. A draft edit cannot add measured source evidence or invent a confidence score. After an edit, use the existing review validation and transition for the new version.

## Persistence and error handling

The repository inserts a new immutable floorplan version in `sd_floorplan_versions` and an insert-only row in `sd_cad_extraction_evidence`, keyed by the origin floorplan version ID. The existing Mongo replica-set transaction also updates job completion and current project pointers. Scoped trace resolution checks the exact origin reference even from edited descendants. The verified RustFS object and its source DB row remain the source of bytes and source SHA-256. Publication creates no object-store writes, so a failed trace write has no staged artifact to clean up. Legacy rows omit `cadV3` and need no backfill. Review outcomes keep evidence on the completed job and have no floorplan row.

| Result | Adapter behavior |
|---|---|
| `published` | Use the committed job result and version pointer. The existing repository emits completion after commit. |
| `already_published` | Use the prior result from the same completed attempt. |
| `stale` | Stop. The claim or its target is no longer active. |
| `CAD_V3_INVALID_PUBLICATION` (422) | Treat malformed, inconsistent or over-budget wire evidence as a terminal output failure for the attempt. |
| `CAD_V3_LINEAGE_MISMATCH` (422 on publish, 500 on trace read) | Treat mismatched claim or verified artifact as a terminal output failure. Investigate an unreadable stored reference. |
| `CAD_V3_INVALID_DRAFT` (422) | Surface the invalid edit or stale geometry reference. Keep the prior version active. |
| `VERSION_CONFLICT` (409) | Reload the current version before modifying it. |
| `CAD_V3_3D_DEPENDENCIES` (409) | Resolve applicable vertical values or scene representation. The draft remains available for 2D editing. |
| Driver/storage exception | Preserve existing retry and ambiguous-commit handling. A definite transaction abort leaves the claim running with no new version or evidence. Reconcile on the same fenced attempt before recording a terminal failure. |

Byte and shape limits include the existing 8 MiB engine response ceiling, a 2 MiB serialized draft, a 256 KiB review sidecar, and a 12 MiB BSON ceiling for the evidence row. Draft geometry uses finite coordinates bounded by ±1 billion mm, with a 10 million mm limit on the selected region per axis and on wall spans and individual dimensions. Trace stages are bounded to 16 records, support arrays to 512 refs or IDs per record and INSERT paths to 32 placements. A valid handle is a nonzero hexadecimal DXF handle. Verify authored handle existence and selected aperture evidence in the producer. The repository validates shape and provenance bindings using the verified artifact identity.

## Handoff decisions

- **Agent 21** owns the Python wire encoder, startup/selection of the V3 runner, the effective configuration hash algorithm, and mapping producer state and diagnostics into review decisions and bounded trace. Confirm how mixed producer wall evidence maps to the required frozen wall policy. If the policy remains unresolved, use the review branch. Map actual attempt cancellation and terminal/retry errors in the existing worker host.
- **Agent 20** owns the HTTP route/request schema for V3 edits and authorized trace reads, Konva 2D mapping, and how to represent polygonal structure or structure without a producer confidence score in the 3D path. Until that representation is qualified, a non-dismissed structure with resolved elevations but no compatible shape or confidence has an explicit `structuralProjectionIds` dependency. Unknown opening or structural elevation is retained in 2D. Dismissed structure has no dependent scene geometry.
- **Coordinator** owns the activation gate. Verify upload → BullMQ → engine → Mongo/RustFS → editor → validation → Babylon on the intended runtime. The current evidence-storage path admits verified original ASCII DXF. Derived handle assignment and DWG require a separately qualified source-artifact owner and authored-reference lineage policy.

Reproduce the Linux contract suite using the [Agent 19 report](CAD_V3_AGENT19_REPORT.md). The synthetic test fixtures exercise the adapter and persistence interfaces independently of extraction accuracy.
