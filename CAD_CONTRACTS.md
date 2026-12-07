# CAD V2 contracts

Protocol version **1** is the internal Python bridge and the planned CAD artifact response. The canonical floorplan keeps its existing schema version, types, IDs and storage semantics. Treat changes to either boundary as coordinated contract changes. [Zod engine contracts](shared/src/contracts/cad-engine.ts) · [Canonical schema](shared/src/contracts/floorplan.ts) · [Python types and request parser](cad-engine/src/cad_engine/contracts/wire.py) · [Cross-language fixtures](cad-engine/tests/fixtures/contract-v1.json)

## CLI and publication

```text
python -m cad_engine inspect INPUT.dxf --request REQUEST.json --output INSPECTION.json
python -m cad_engine extract INPUT.dxf --request REQUEST.json --output EXTRACTION.json
```

The worker supplies absolute paths to three distinct files in a per-invocation directory, with a fresh output path. Input is verified ASCII DXF even when the upload was DWG. The CLI checks size and SHA-256 against the request before decoding. Agent 10 verifies input format, original header revision and entity/expansion/geometry bounds at decoding. ezdxf may adjust the in-memory legacy document version. Use the revision of the actual input bytes for provenance. Never load references, fonts, images or linked sources from untrusted paths or URLs in the worker.

Supply one UTF-8 JSON object with `schemaVersion: 1`, `operation` identical to argv, and `context: {projectId, sourceId, jobId, attempt, baseVersion, artifact}`. `attempt` is the positive attempt returned by the existing repository claim. `baseVersion` is null for first publication and otherwise the pinned positive canonical version. The request artifact contains `sourceKind`, verified DXF `sha256`, `sizeBytes`, and `dxfRevision`. A DWG additionally requires `conversion: {provider, providerVersion, originalSha256, originalRevision}`. For native DXF the supplied digest is the original digest. For DWG the top-level digest identifies the verified derivative and differs from the original. Inspection takes no overrides. Extraction requires `overrides` (empty for automatic processing) and accepts optional `unit`, `wallMode`, positive-area `regionWcs`, and partial `layerRoles`. Requests contain data only.

| Result | Exit | Fields and action |
| --- | ---: | --- |
| `ok`, inspect | 0 | Echo protocol, operation, context and engine version. Add `inspection` with model WCS bounds, unit candidates and evidence, nullable mode and region, and model/paper layer counts. Continue automatically only when material choices are resolved. |
| `ok`, extract | 0 | Echo identity and add `registration` and `document`. This is a candidate for server publication. The document has exactly one ground level, unknown ceiling, no underlay, canonical mm coordinates and resolvable IDs. |
| `review_required`, either | 0 | Echo identity and add `inspection` and one or more typed `reasons`. Retain source preview and ask for the relevant clarification. No canonical document is carried or published. |
| `error` | 2 | `INVALID_REQUEST` or `ARTIFACT_MISMATCH`. `context` is null when request validation did not complete. Argv/path errors can exit without a JSON file. |
| `error` | 1 | `DXF_PARSE_FAILED`, `UNSUPPORTED_FORMAT`, `LIMIT_EXCEEDED`, `ENGINE_FAILURE` or the scaffold's `NOT_IMPLEMENTED`. A crash or unwritable output can leave no result. |
| `error` | 130 | `CANCELLED` if cooperative interruption completed before reply. A hard kill can leave only a staging file or no output. |

Successful and review envelopes include bounded typed diagnostics (128 aggregate rows, 20 source refs per row). No raw text or paths in the production log or error envelope. stdout is empty. Results are written once via atomic rename. Caps are 128 KiB for request JSON, 100 MiB for verified DXF (the existing original upload limit still applies), and 8 MiB for reply JSON. The budgets are ceilings. Before release Agent 13 must configure and prove CPU, memory, disk, descendant termination and deadlines against the fixture suite. The scaffold validates the byte boundary and handles cooperative SIGTERM/SIGINT. It leaves OS isolation and forced cancellation to the worker.

The worker validates exit/result consistency, response size, schema, echoed context, digest and selected options. It cancels on stale attempts, source reset or shutdown, terminates the child process group after a bounded grace period and removes staged files. Timeout and externally enforced resource exhaustion are recorded by the worker even if a reply appears after cancellation. The worker checks the existing current-source/attempt/dispatch/version fence again at publish. Superseded work cannot make an old artifact current or change a saved floorplan. Transient I/O and timeout may retry through the existing queue policy. Parse/format errors and review decisions require an input or selection change. Keep exact exit-to-error mapping and retry semantics visible in the integration tests.

Use `cadEngineResponseSchema` for the wire result, then `parseFloorplanDocument` for canonical schema plus referential integrity. Reconcile derived geometry and preserve user decisions under the existing server rules before applying existing publication and validation gates. Canonical status changes and version-bound validation remain the application's responsibility.

## DWG converter handoff

Agent 12 implements `CadDwgConverter` in the backend with worker-generated input/output paths, verified DWG original digest, byte length and revision, and the worker's abort signal. Return the verified derived artifact identity on success. Return a typed conversion error for unavailable provider, unsupported revision, conversion failure, invalid derived DXF, limits, timeout or cancellation. The worker verifies that the returned conversion refers to its original and that the finalized bytes match the returned DXF identity before staging or publication. Provider details never enter the Python request as executable options. [Converter contract](shared/src/contracts/cad-engine.ts) · [Provider gate](DWG_ADAPTER_EVALUATION.md)

## Python internal records

The reader callable is `read_dxf(input_path, request) -> IngestedDrawing`. It returns `records` and ingestion diagnostics. The frozen inspection callable is `inspect_drawing(drawing, request)`, and the extraction callable is `extract_drawing(drawing, request)`. Each returns its operation result, including bounded diagnostics. The CLI adds envelope fields. Agent 11 can call extraction with the shared test vectors or additional programmatic internal records while Agent 10 builds the reader. Release equivalence requires the real reader. [Internal Python records](cad-engine/src/cad_engine/contracts/records.py) · [Reader interface](cad-engine/src/cad_engine/ingest/__init__.py) · [Extraction interface](cad-engine/src/cad_engine/extraction/__init__.py)

- `CadRecords` version 1 uses `wcs_drawing_units` with finite unrounded values, nullable normalized `$INSUNITS` code, model-space WCS bounds and records by entity kind. Path records carry ordered points and closure, with optional arc center for swing evidence. Hatch rings preserve topology (exterior followed by holes for each emitted footprint). Text records carry semantic text and an anchor. Dimension records carry span evidence in drawing units with optional displayed content. Ignored records preserve ref and exclusion category. Bounds and regions are in source XY before scale.
- Each record carries authored entity type and layer, effective layer, model/paper/unknown ownership and stable ID. Handles refer to the exact DXF artifact, especially after conversion. `insertPath` is ordered outermost to innermost and identifies the insert handle, referenced block name and zero-based row/column. Several parts of one record can share a ref. Derive unique IDs deterministically from artifact digest, handle, instance path and deterministic part ordinal. Unknown space and paper-space entities are forbidden inputs to topology. Curves and out-of-plane entities must pass explicit dimensional checks before flattening or receive a diagnostic. Keep cap checks during expansion, including max INSERT depth 32 and max expanded records 500,000.
- Bake OCS→WCS and nested insert transforms into record coordinates. Units per block are evidence. Use authored insert scales and do not reapply implicit units. `$INSUNITS` takes precedence when credible. Use measured dimension evidence to infer missing units. Resolve ties with explicit review before extraction. Apply one exact factor for canonical mm.

| Input unit | mm per drawing unit |
| --- | ---: |
| in | 25.4 |
| ft | 304.8 |
| mm | 1 |
| cm | 10 |
| m | 1,000 |

WCS `(0,0)` maps to canonical `(0,0)`. Keep positive Y up through conversion and use the existing display Y flip only at the canvas. Apply no implicit recenter, rotation or anisotropic scaling. The internal records are never a viewer payload, cache requirement or second canonical schema.

## Verified DXF access and registered review

Freeze an additive `GET /api/v1/scan-design/projects/:id/sources/:sourceId/cad-artifact` route. An available artifact returns HTTP 200 and `cadArtifactAccessSchema`: `{schemaVersion: 1, sourceId, artifact, download: {url, expiresAt}}`. Keep the configured signed-read TTL (120 s by default) and scope the signature to the verified object. Use the existing application error envelope. Missing project or source (including wrong ownership) returns HTTP 404 with `PROJECT_NOT_FOUND` or `SOURCE_NOT_FOUND` respectively. A valid CAD source without a verified artifact returns HTTP 409 `SOURCE_NOT_READY`. Report conversion progress or failure through existing job status. A non-CAD source returns HTTP 415 `UNSUPPORTED_FORMAT`. Extraction/inspection failure leaves a verified artifact accessible. Preserve owned historical artifacts according to existing retention. UI must discard responses for obsolete selections and renew expired signed reads through this route. Never follow document links or use a drawing-supplied URL as the artifact location.

The viewer loads the verified bytes independently of geometry. `cadRegistrationSchema` ties the plan's model view to source ID, DXF digest and chosen exact conversion factor. Persist it with the imported version or a version-keyed metadata record. Do not infer the factor from an unrelated newly selected source. A viewport with no matching model-space registration supports independent source inspection only. Paper layouts use their own viewer camera and do not synchronize with the plan.

The MLightCAD React wrapper exposes `CadSourceViewport` with get/set/subscribe to an orthographic center in model WCS XY and positive drawing units per **CSS** pixel. Agent 13 binds this to center in canonical mm and mm per CSS pixel using the shared conversions. A point displayed in Konva obeys `screenX = width / 2 + (xMm - centerMm.x) / mmPerCssPixel` and `screenY = height / 2 - (yMm - centerMm.y) / mmPerCssPixel`. Preserve the center on resize and use the relevant viewport dimensions on each side. The adapter absorbs source renderer local origins and device-pixel ratio. Guard against feedback loops from synchronized pan, zoom and fit. Only link matching source, digest and model space. Verify asymmetric negative/positive coordinates, inch scale, nonparallel reference landmarks, and round trips at multiple pans and zooms. Use synchronized side-by-side if the alpha/ordering or camera of a combined view cannot be controlled reliably.
