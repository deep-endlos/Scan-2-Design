# CAD implementation agent prompts

Assign each prompt with [AGENTS.md](AGENTS.md), [INSTRUCTIONS.md](INSTRUCTIONS.md), the branch and worktree authorized by the coordinator, and the scope and file ownership from the [implementation plan](CAD_IMPLEMENTATION_PLAN.md). Read the [architecture](CAD_ARCHITECTURE.md), [audit](CAD_EXTRACTION_AUDIT.md), [benchmark](CAD_BENCHMARK_REPORT.md) and [dataset guide](CAD_DATASET_GUIDE.md) before editing. Use the frozen v1 contracts. Keep the single-floor flow and current validation gates. Work in the assigned paths and report assumptions, checks, remaining losses, and your branch and commit. Keep the supplied office drawing and visual evidence out of Git and external services. No deployment or shared infrastructure changes, Design Studio, auth, raster extraction or multi-floor work.

## Agent 9 — CAD decoding and source rendering

Start from the actual ASCII reader, library decoding and expansion code. Publish small common representation mocks and prove the same decoded entities serve source rendering and future extraction. Retain handles, insert-instance paths, ownership, style/visibility and drawing units. Deliver expanded paths, hatch boundaries, TEXT/MTEXT, DIMENSION graphics, tested LEADER support and safe viewport metadata. Capture missing or partial types explicitly. Implement a reusable noninteractive Konva renderer in the assigned source subdirectory, with bounded tessellation, legible color resolution and dense drawing performance. Leave extraction and the editor camera/modes to their owners.

Prove mirrored/scaled/nested INSERTs, OCS, LWPOLYLINE bulges, 2D POLYLINE/VERTEX, unsupported 3D/proxies, annotation alignment and dimension block refs. Run the office source inventory and inspect zoomed screenshots locally with a reference reviewer. Provide contrast checks for near-white and fallback colors, and measure primitive and byte bounds. Handoff mock pages, diagnostic inventory and production renderer entry point to 10/11/13.

## Agent 10 — Architectural extraction

Use common model-space CAD records and optional explicit overrides. Implement evidence-based classification and one approved model region. Reject decoration from topology even on mixed layers. Handle centerlines, mixed wall-face thicknesses, closed footprints, hatches, interruption, duplicate intervals and clean L/T/X continuity. Bridge supported door and window gaps, attach deduplicated candidates in canonical wall station coordinates, and log bounded competing candidates with refs. Restrict structural hints to credible model geometry and deduplicate source footprints before handing off for review. Preserve shared validation and existing geometry edits.

Run the synthetic metrics and adversarial fixtures, then use 9’s real reader with the private office reference. Include tests for correct inch selection and rejection of the demonstrated false pair. Use office handles for negative reproduction tests locally. Runtime tests must bound candidate work. Provide canonical geometry and architectural diagnostics to 11/13. Do not maintain another parser, rendering path or room-label matcher.

## Agent 11 — Konva review and semantic labels

Build original, extracted and combined modes using 9’s renderer and the existing canonical components. Preserve source layer visibility, add zoom/pan/fit, and register both inputs with the confirmed scale and camera. Include a test for Y flip and an asymmetric landmark across modes. Source visuals do not receive snapping, edit hits or persistence changes. Keep editor undo, redo, autosave, conflict and resume semantics including on source replacement.

Implement a pure room-label matcher from decoded text and room interiors. Map clear labels to the existing room types and leave ambiguous candidates reviewable. Preserve deliberate room choices through the existing identity rule. Test source labels near walls, multiline/rotated notes, duplicates and decoration. Verify the house label reference against room polygon results. Handoff matcher and renderer integration to 13 and identify any additional API needs before editing shared schemas.

## Agent 12 — DWG conversion

Review the [provider evaluation](DWG_ADAPTER_EVALUATION.md). Start with the offline ACadSharp spike and compare LibreDWG when useful. Verify pinned-version Linux execution, redistribution terms, annotation and block fidelity with approved equivalent revision fixtures. Propose the selected runtime with reproducible measurements. Implement the frozen local adapter without a separate architectural normalization path. Preserve original bytes and return verified bounded ASCII and provenance. Use no network in the child process and never send drawing bytes to a remote conversion service.

Test supported signatures/revisions, unsupported and binary DXF controls, partial output and nonzero exit, resource caps, abort/retry, missing converter and cleanup. Provide approved config/runtime path and expected error mapping to 13. Keep the provider disabled until terms and equivalence are signed off. Record any blocker with a clear fallback evaluation.

## Agent 13 — Independent integration and acceptance

Establish private independent office reference evidence before evaluating candidate architecture. Verify the root-cause controls in the audit with normal and inch runs. Review each branch against its scope, integrate in order, and own backend orchestration and transport wiring with the coordinator. Confirm current-source/dispatch fencing and immutable publication on the integrated DXF and DWG paths. Validate source digest/version linkage and isolate all test storage, Redis and Mongo data.

Run the full plan gates including DXF, DWG, assisted raster regressions, normal edit/save/reload, benchmark precision and recall, visual evidence, and Babylon mesh checks. Use browser captures and offline reviewed landmarks with adequate zoom. Compare the old and new benchmarks without changing expected geometry to make a failed result pass. Record unresolved failures as release blockers and report which supported workflows are verified with exact code revisions.
