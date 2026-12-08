# CAD V2 implementation agent prompts

Start from the same reviewed Agent 8 foundation commit. Read [AGENTS.md](AGENTS.md), [worktree instructions](INSTRUCTIONS.md), [technology decision](docs/architecture/decisions/CAD_TECHNOLOGY_DECISION.md), [contracts](docs/architecture/cad-v2/CAD_CONTRACTS.md), [architecture](docs/architecture/cad-v2/CAD_ARCHITECTURE.md), [implementation plan](docs/architecture/cad-v2/CAD_IMPLEMENTATION_PLAN.md), [audit](docs/reports/cad-v2/CAD_EXTRACTION_AUDIT.md), [benchmarks](docs/benchmarks/CAD_BENCHMARK_REPORT.md) and [dataset guide](docs/testing/CAD_DATASET_GUIDE.md). Verify branch and assigned write paths. Keep source drawings and local captures private. Preserve the baseline and version/validation gates. Report exact commit, dependency pins, tests, fixture evidence, limitations and integration handoff.

## Agent 9 — React MLightCAD source viewer

Implement a thin React wrapper around the MIT MLightCAD core. Load verified ASCII DXF bytes through the artifact identity and loader contract. Expose the orthographic `CadSourceViewport` and document disposal, layer controls, fit/zoom/pan, fonts and legible source contrast. Keep source read-only and extraction independent. Use offline assets and review their redistribution terms. Do not install the Vue editor or any DWG converter/plugin/worker/WASM in the browser bundle.

Verify independent viewing when extraction is pending and failed, actual office annotation fidelity at working zoom, 1/2 and stacked fractions, R14 legacy encodings, SHX fallback, rotations and nested mirrored geometry. Check camera updates/redraw on resize and source changes, listener/lifecycle disposal and dense drawing performance. Own frontend manifests and the viewer-specific paths. Hand the component and camera tests to 13.

## Agent 10 — Python ingestion and inspection

Own the standalone Python runtime, dependency pins and reproducible Linux lock, CLI dispatch, ezdxf reader and shared geometric helpers in the assigned paths. Implement `read_dxf` and `inspect_drawing` under the frozen callable and output contracts. Read original provenance, model and paper ownership, layers, nested insert paths, transformations, hatch contours, text anchors and dimension evidence into bounded internal WCS records. Keep immutable verified bytes and preserve old inputs. Use Shapely for applicable planar utilities. Explicitly diagnose unsupported coordinates, unresolved external references and incomplete curves.

Prove unit precedence, ambiguity requiring review, dimensional evidence for office inches, R14 original revision despite any internal upgrade, block arrays and OCS/WCS transformations. Verify stable refs, malformed inputs, cancellation/timeout cooperation, caps and bounded output. Agent 11 consumes the provided mocks during your work. Hand off real inspection, typed records and Linux package instructions. Keep canonical architectural inference and its fixtures with 11.

## Agent 11 — Python architectural extraction

Use the frozen mock records immediately, then test through 10's production reader. Implement classification, topology and semantic labels in the extraction package. Admit only relevant model-space entities in one region. Apply confirmed scale once. Handle mixed-role layers and optional overrides, balanced face pairing, centerline and double-line input, L/T/X connectivity, logical gaps for real doors/windows, intended hosting, structure context/deduplication, and stable room labels. Report targeted ambiguities and unavailable dimensions honestly. Return a canonical v1 result plus registration and diagnostics.

Use independent rectangle and house references and prove the office false-pair controls without hardcoding fixture handles as a rule. Keep columns/beam and room metadata compatible with current confirmation, room ID and validation semantics. Use official benchmark tolerances. Do not edit ingestion, CLI dispatch, manifests, external reference scores or the TypeScript canonical schema.

## Agent 12 — Local DWG conversion

Implement the native GNU LibreDWG path from the [provider decision](docs/architecture/decisions/DWG_ADAPTER_EVALUATION.md). Accept verified DWG originals, isolate one conversion, validate derived ASCII DXF separately and emit the frozen identity/provider provenance. Implement limits, cancellation, cleanup, and typed missing-provider, unsupported, incomplete-output and failure cases. Compare independent equivalent DWG/DXF sources by revision on Linux. Preserve notices and exact source/build provenance, and keep all converter assets backend-only.

Report the actual supported revision set and uncovered loss. Consider a backend libredwg-web adapter or ACadSharp only if the primary provider fails a gate and the coordinator approves the switch. Keep converter files separate from Express, public contracts and common worker dispatch.

## Agent 13 — Integration and independent acceptance

Prepare independent office references and acceptance thresholds before evaluating candidate scores. Integrate in the prescribed order and own application wiring. Bind signed CAD artifact access to the project/source and independently provide it to the viewer. Invoke the isolated CLI and converter from existing BullMQ jobs. Enforce byte and time/process limits, freshness fencing, artifact digest and canonical result validation, retries and immutable publication. Keep the current source and canonical version aligned across resets and reloads. Join source and Konva cameras only with matching registration, and ship synchronized comparison if overlay compositing is unreliable.

Verify no regression to assisted raster and existing edit/save/undo/redo/resume and 3D gates. Exercise DXF/DWG, UI independent preview, exact accepted review decisions, cancellation and resource failures, conflict and stale-result handling, and licensed asset inventory. Run your isolated deployment and published benchmark checks. Produce the four integration/acceptance reports named in the plan. Preserve the existing live deployment and defer release and merge to the coordinator.
